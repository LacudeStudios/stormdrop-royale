import { Room, matchMaker, type Client } from '@colyseus/core';
import { MSG } from '@stormdrop/shared';
import type { Accounts } from '../accounts/Accounts.ts';
import { capacity, isMode, MODES, planTeams, type Mode, type QueuedGroup } from './teams.ts';

/** How long to look for real players before starting with bots. */
export const BOT_FALLBACK_MS = 15_000;
const TICK_MS = 250;

interface Member { client: Client; name: string; group: string; leader: boolean; accountId: string | null }

export interface QueueStatus {
  state: 'searching' | 'found' | 'cancelled' | 'error';
  mode: Mode;
  /** Seconds searching (for the group, from when its first member queued). */
  elapsed: number;
  /** Real players searching in this mode right now. */
  searching: number;
  /** Your group: joined / expected. */
  group: [joined: number, expected: number];
  reason?: string;
}

/**
 * Matchmaking queue, one room per mode. Groups (a solo player or a party) wait here;
 * the room puts every waiting group into a match as soon as there are enough real
 * players to fill one, or when the longest-waiting group reaches 15 s, in which case
 * whoever is queued goes in together and bots take the empty seats. Parties are never
 * split. Then each player gets a seat reservation for the new match room.
 */
export class QueueRoom extends Room {
  maxClients = 1000;
  autoDispose = true;
  mode: Mode = 'solo';
  private readonly members = new Map<string, Member>();
  /** Group id -> expected size and when its first member arrived. */
  private readonly groups = new Map<string, { expected: number; since: number; fill: boolean }>();
  private forming = false;
  private matchOptions: Record<string, unknown> = {};

  onCreate(options: { mode?: unknown; match?: Record<string, unknown>; accounts?: Accounts | null } = {}): void {
    this.accounts = options.accounts ?? null;
    this.mode = isMode(options.mode) ? options.mode : 'solo';
    this.matchOptions = options.match ?? {};
    this.clock.setInterval(() => void this.tick(), TICK_MS);
    this.onMessage(MSG.cancel, (client) => this.cancel(client));
  }

  private accounts: Accounts | null = null;

  async onAuth(_client: Client, options: { mode?: unknown; group?: unknown; groupSize?: unknown; token?: unknown }): Promise<{ accountId: string | null }> {
    if (!isMode(options.mode)) throw new Error('unknown mode');
    const size = Number(options.groupSize ?? 1);
    if (!Number.isInteger(size) || size < 1 || size > MODES[options.mode]) {
      throw new Error(`a party of ${size} can't queue for ${options.mode}`);
    }
    // Signed in: the match will credit this account (verified here, not claimed later).
    const accountId = this.accounts && options.token ? await this.accounts.byToken(options.token) : null;
    return { accountId };
  }

  async onJoin(client: Client, options: { name?: unknown; group?: unknown; groupSize?: unknown; fill?: unknown } = {}): Promise<void> {
    const groupId = typeof options.group === 'string' && options.group ? `g:${options.group.slice(0, 40)}` : `p:${client.sessionId}`;
    const expected = groupId.startsWith('p:') ? 1 : Number(options.groupSize ?? 1);
    const g = this.groups.get(groupId);
    if (!g) this.groups.set(groupId, { expected, since: Date.now(), fill: options.fill !== false });
    const accountId0 = (client.auth as { accountId?: string | null } | undefined)?.accountId ?? null;
    // Signed-in players play under their username.
    const profileName = accountId0 && this.accounts ? (await this.accounts.profile(accountId0).catch(() => null))?.username : undefined;
    const name = profileName ?? (typeof options.name === 'string' ? options.name.slice(0, 16) : 'Player');
    const accountId = (client.auth as { accountId?: string | null } | undefined)?.accountId ?? null;
    this.members.set(client.sessionId, { client, name, group: groupId, leader: !g, accountId });
    this.sendStatus();
  }

  onLeave(client: Client): void {
    // A disconnect while searching: the rest of the party keeps searching without them.
    const m = this.members.get(client.sessionId);
    this.members.delete(client.sessionId);
    if (!m) return;
    const g = this.groups.get(m.group);
    if (g) {
      g.expected = Math.max(0, g.expected - 1);
      if (g.expected === 0 || !this.groupMembers(m.group).length) this.groups.delete(m.group);
      else if (m.leader) {
        const next = this.groupMembers(m.group)[0];
        if (next) next.leader = true;
      }
    }
    this.sendStatus();
  }

  /** The party leader (or a solo player) stops searching: the whole group leaves the queue. */
  private cancel(client: Client): void {
    const m = this.members.get(client.sessionId);
    if (!m || !m.leader) return;
    for (const mm of this.groupMembers(m.group)) {
      mm.client.send(MSG.queue, this.status(mm, 'cancelled'));
      this.members.delete(mm.client.sessionId);
      mm.client.leave();
    }
    this.groups.delete(m.group);
  }

  private groupMembers(group: string): Member[] {
    return [...this.members.values()].filter((m) => m.group === group);
  }

  private async tick(): Promise<void> {
    if (this.forming) return;
    const now = Date.now();
    // Only groups whose members have all arrived can go into a match.
    const ready: QueuedGroup<Member>[] = [];
    for (const [id, g] of this.groups) {
      const members = this.groupMembers(id);
      if (members.length && members.length >= g.expected) ready.push({ id, members, since: g.since, fill: g.fill });
    }
    if (ready.length) {
      const players = ready.reduce((n, g) => n + g.members.length, 0);
      const oldest = Math.min(...ready.map((g) => g.since));
      if (players >= capacity(this.mode) || now - oldest >= BOT_FALLBACK_MS) {
        this.forming = true;
        try {
          await this.formMatch(ready);
        } catch (e) {
          console.error('[queue] could not start a match', e);
          for (const g of ready) for (const m of g.members) m.client.send(MSG.queue, this.status(m, 'error', 'Could not start a match, retrying…'));
        } finally {
          this.forming = false;
        }
      }
    }
    if (Math.floor(now / 1000) !== Math.floor((now - TICK_MS) / 1000)) this.sendStatus();
  }

  private async formMatch(ready: QueuedGroup<Member>[]): Promise<void> {
    const plan = planTeams(ready, this.mode);
    const room = await matchMaker.createRoom('island', {
      ...this.matchOptions,
      mode: this.mode,
      matchmade: true,
      bots: plan.bots,
      humans: plan.teams.reduce((n, t) => n + t.length, 0),
    });
    // Seats first, then tell everyone: a party only leaves the queue once all its seats exist.
    const seats = await Promise.all(plan.teams.flatMap((team, ti) => team.map(async (m) => ({
      m, seat: await matchMaker.reserveSeatFor(room, { name: m.name, team: ti, matchmade: true }, { accountId: m.accountId }),
    }))));
    for (const { m, seat } of seats) {
      if (!this.members.has(m.client.sessionId)) continue; // left meanwhile; their seat just expires
      m.client.send(MSG.queue, { ...this.status(m, 'found'), seat });
      this.members.delete(m.client.sessionId);
      this.groups.delete(m.group);
    }
    console.log(`[queue ${this.mode}] match ${room.roomId}: ${seats.length} players in ${plan.teams.length} teams, ${plan.bots.reduce((a, b) => a + b, 0)} bots`);
  }

  private status(m: Member, state: QueueStatus['state'], reason?: string): QueueStatus {
    const g = this.groups.get(m.group);
    return {
      state, mode: this.mode, reason,
      elapsed: g ? Math.floor((Date.now() - g.since) / 1000) : 0,
      searching: this.members.size,
      group: [this.groupMembers(m.group).length, g?.expected ?? 1],
    };
  }

  private sendStatus(): void {
    for (const m of this.members.values()) m.client.send(MSG.queue, this.status(m, 'searching'));
  }
}
