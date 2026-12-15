import crypto from 'node:crypto';
import { Room, matchMaker, type Client } from '@colyseus/core';
import {
  FRIENDLY_TEAMS, LOBBY, PARTY_MAX, PARTY_PRIVACY, QUEUE_PARTY_MAX,
  type PartyPrivacy, type PartySummary, type PartyView,
} from '@stormdrop/shared';
import type { Accounts } from '../accounts/Accounts.ts';
import { isMode, MODES, type Mode } from '../matchmaking/teams.ts';

/** How long a disconnected member keeps their place (lobby / while in a match). */
export const GRACE_IDLE_MS = 60_000;
export const GRACE_PLAYING_MS = 45 * 60_000;

interface Member {
  id: string;
  name: string;
  level: number;
  look: string;
  ready: boolean;
  team: number;
  client: Client | null;
  leftAt: number;
}

interface Party {
  id: string;
  code: string;
  leader: string;
  privacy: PartyPrivacy;
  mode: Mode;
  fill: boolean;
  friendly: boolean;
  teams: number;
  members: Map<string, Member>;
  status: PartyView['status'];
  searches: number;
}

/**
 * The lobby: every party, server-side. Everyone is always in a party (on their own,
 * a private party of one), so Play works the same alone or together. Parties live here
 * while their members are in a match, so the party is still together when they come
 * back. Leader-only actions, sizes, privacy and friendship are all checked here.
 */
export class LobbyRoom extends Room {
  maxClients = 5000;
  autoDispose = false;
  private accounts!: Accounts;
  private readonly parties = new Map<string, Party>();
  private readonly partyOf = new Map<string, string>();
  private readonly byCode = new Map<string, string>();

  onCreate(options: { accounts: Accounts }): void {
    this.accounts = options.accounts;
    this.clock.setInterval(() => this.sweep(), 5000);
    const on = <T>(type: string, fn: (c: Client, id: string, m: T) => void | Promise<void>) =>
      this.onMessage(type, (c, m: T) => {
        const id = (c.auth as { accountId?: string } | undefined)?.accountId;
        if (id) void Promise.resolve(fn(c, id, (m ?? {}) as T)).catch((e) => console.error('[lobby]', e));
      });
    on<{ privacy?: PartyPrivacy }>(LOBBY.create, async (c, id, m) => {
      await this.leaveParty(id, true);
      const p = await this.newParty(id, c);
      if (PARTY_PRIVACY.includes(m.privacy as PartyPrivacy)) p.privacy = m.privacy as PartyPrivacy;
      this.publish(p);
    });
    on<{ code?: string; id?: string }>(LOBBY.join, (c, id, m) => this.join(c, id, m));
    on(LOBBY.leave, async (c, id) => {
      await this.leaveParty(id, false);
      this.publish(await this.newParty(id, c));
    });
    on<{ id?: string }>(LOBBY.kick, (c, id, m) => this.kick(c, id, String(m.id ?? '')));
    on<{ privacy?: PartyPrivacy }>(LOBBY.privacy, (c, id, m) => {
      const p = this.leaderParty(c, id);
      if (p && PARTY_PRIVACY.includes(m.privacy as PartyPrivacy)) {
        p.privacy = m.privacy as PartyPrivacy;
        this.publish(p);
      }
    });
    on<{ mode?: string }>(LOBBY.mode, (c, id, m) => {
      const p = this.leaderParty(c, id);
      if (p && p.status === 'idle' && isMode(m.mode)) {
        p.mode = m.mode;
        this.publish(p);
      }
    });
    on<{ fill?: boolean }>(LOBBY.fill, (c, id, m) => {
      const p = this.leaderParty(c, id);
      if (p && p.status === 'idle') {
        p.fill = !!m.fill;
        this.publish(p);
      }
    });
    on<{ on?: boolean }>(LOBBY.friendly, (c, id, m) => {
      const p = this.leaderParty(c, id);
      if (p && p.status === 'idle') {
        if (!m.on && p.members.size > QUEUE_PARTY_MAX) {
          c.send(LOBBY.notice, { text: `Parties of more than ${QUEUE_PARTY_MAX} can only play friendly games.` });
          return;
        }
        p.friendly = !!m.on;
        // Default split: alternate teams, so two friends start as opponents.
        if (p.friendly) { p.teams = Math.max(2, p.teams); [...p.members.values()].forEach((mm, i) => { mm.team = i % 2; }); }
        this.publish(p);
      }
    });
    on<{ id?: string; team?: number }>(LOBBY.team, (c, id, m) => {
      const p = this.partyFor(id);
      const target = String(m.id ?? id);
      // Anyone can pick their own team; only the leader moves other people.
      if (!p || (target !== id && p.leader !== id)) {
        if (p) c.send(LOBBY.notice, { text: 'Only the party leader can move other players.' });
        return;
      }
      const who = p.members.get(target);
      const team = Number(m.team);
      if (who && p.friendly && p.status === 'idle' && Number.isInteger(team) && team >= 0 && team < p.teams) {
        who.team = team;
        this.publish(p);
      }
    });
    on<{ count?: number }>(LOBBY.teams, (c, id, m) => {
      const p = this.leaderParty(c, id);
      const n = Number(m.count);
      if (!p || !p.friendly || p.status !== 'idle' || !Number.isInteger(n) || n < 2 || n > FRIENDLY_TEAMS) return;
      p.teams = n;
      // Anyone on a team that no longer exists moves to the last one.
      for (const mm of p.members.values()) if (mm.team >= n) mm.team = n - 1;
      this.publish(p);
    });
    on<{ ready?: boolean }>(LOBBY.ready, (_c, id, m) => {
      const p = this.partyFor(id);
      const me = p?.members.get(id);
      if (p && me && p.status === 'idle') {
        me.ready = !!m.ready;
        this.publish(p);
      }
    });
    on(LOBBY.play, (c, id) => this.play(c, id));
    on(LOBBY.cancel, (c, id) => {
      const p = this.leaderParty(c, id);
      if (p && p.status === 'searching') this.stopSearch(p);
    });
    on<{ state?: string }>(LOBBY.searchState, (_c, id, m) => {
      const p = this.partyFor(id);
      if (!p || p.status !== 'searching') return;
      if (m.state === 'found') {
        p.status = 'playing';
        for (const mm of p.members.values()) mm.ready = false;
        this.publish(p);
      } else if (m.state === 'error' || m.state === 'cancelled') this.stopSearch(p);
    });
    on(LOBBY.browse, (c, id) => this.browse(c, id));
    on(LOBBY.refresh, async (_c, id) => {
      const p = this.partyFor(id);
      const me = p?.members.get(id);
      if (!p || !me) return;
      Object.assign(me, await this.memberInfo(id));
      this.publish(p);
    });
  }

  async onAuth(_client: Client, options: { token?: unknown }): Promise<{ accountId: string }> {
    const accountId = await this.accounts.byToken(options?.token);
    if (!accountId) throw new Error('sign in first');
    return { accountId };
  }

  async onJoin(client: Client, _o: unknown, auth: { accountId: string }): Promise<void> {
    const id = auth.accountId;
    const p = this.partyFor(id);
    const me = p?.members.get(id);
    if (p && me) {
      // Back (page reload, after a match, or a second tab replacing the first).
      if (me.client && me.client !== client) {
        me.client.send(LOBBY.notice, { text: 'Signed in somewhere else.' });
        me.client.leave();
      }
      me.client = client;
      me.leftAt = 0;
      Object.assign(me, await this.memberInfo(id));
      if (p.status === 'playing') p.status = 'idle';
      this.publish(p);
      return;
    }
    this.publish(await this.newParty(id, client));
  }

  onLeave(client: Client): void {
    const id = (client.auth as { accountId?: string } | undefined)?.accountId;
    const p = id ? this.partyFor(id) : undefined;
    const me = id ? p?.members.get(id) : undefined;
    if (!p || !me || me.client !== client) return;
    me.client = null;
    me.leftAt = Date.now();
    me.ready = false;
    this.publish(p);
  }

  // ------------------------------------------------------------------ parties

  private partyFor(accountId: string): Party | undefined {
    const pid = this.partyOf.get(accountId);
    return pid ? this.parties.get(pid) : undefined;
  }

  private leaderParty(c: Client, accountId: string): Party | undefined {
    const p = this.partyFor(accountId);
    if (!p || p.leader !== accountId) {
      c.send(LOBBY.notice, { text: 'Only the party leader can do that.' });
      return undefined;
    }
    return p;
  }

  private async memberInfo(id: string): Promise<Pick<Member, 'name' | 'level' | 'look'>> {
    const prof = await this.accounts.profile(id);
    return { name: prof.username, level: prof.level, look: await this.accounts.lobbyLook(id) };
  }

  private newCode(): string {
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (;;) {
      let code = '';
      for (let i = 0; i < 6; i++) code += abc[crypto.randomInt(abc.length)];
      if (!this.byCode.has(code)) return code;
    }
  }

  private async newParty(leader: string, client: Client | null): Promise<Party> {
    const p: Party = {
      id: crypto.randomUUID(), code: this.newCode(), leader, privacy: 'private', mode: 'solo', fill: true, friendly: false, teams: 2,
      members: new Map(), status: 'idle', searches: 0,
    };
    p.members.set(leader, { id: leader, ...(await this.memberInfo(leader)), ready: false, team: 0, client, leftAt: client ? 0 : Date.now() });
    this.parties.set(p.id, p);
    this.byCode.set(p.code, p.id);
    this.partyOf.set(leader, p.id);
    return p;
  }

  /** Take an account out of its party (handing over leadership, closing empty parties). */
  private async leaveParty(accountId: string, quiet: boolean): Promise<void> {
    const p = this.partyFor(accountId);
    if (!p) return;
    p.members.delete(accountId);
    this.partyOf.delete(accountId);
    if (!p.members.size) {
      this.parties.delete(p.id);
      this.byCode.delete(p.code);
      return;
    }
    if (p.leader === accountId) {
      // The longest-standing connected member leads next (else anyone).
      const next = [...p.members.values()].find((m) => m.client) ?? [...p.members.values()][0];
      p.leader = next.id;
    }
    if (p.status === 'searching') this.stopSearch(p);
    if (!quiet) this.publish(p);
    else this.publish(p);
  }

  private async join(c: Client, id: string, m: { code?: string; id?: string }): Promise<void> {
    const code = typeof m.code === 'string' ? m.code.trim().toUpperCase() : '';
    const target = code ? this.parties.get(this.byCode.get(code) ?? '') : this.parties.get(String(m.id ?? ''));
    const refuse = (text: string) => c.send(LOBBY.notice, { text });
    if (!target) return refuse(code ? 'No party has that code.' : 'That party no longer exists.');
    if (target.members.has(id)) return;
    if (target.members.size >= PARTY_MAX) return refuse('That party is full.');
    if (target.status !== 'idle') return refuse('That party is in a match or searching. Try again soon.');
    if (!code) {
      if (target.privacy === 'private') return refuse('That party is private: ask for its code.');
      if (target.privacy === 'friends' && !(await this.accounts.areFriends(id, target.leader))) {
        return refuse('That party is for the leader’s friends only.');
      }
    }
    await this.leaveParty(id, false);
    target.members.set(id, { id, ...(await this.memberInfo(id)), ready: false, team: target.members.size % Math.max(2, target.teams), client: c, leftAt: 0 });
    // Too many for matchmaking: the party switches to friendly games.
    if (target.members.size > QUEUE_PARTY_MAX && !target.friendly) {
      target.friendly = true;
      [...target.members.values()].forEach((mm, i) => { mm.team = i % 2; });
    }
    this.partyOf.set(id, target.id);
    this.publish(target);
  }

  private kick(c: Client, id: string, who: string): void {
    const p = this.leaderParty(c, id);
    const victim = p?.members.get(who);
    if (!p || !victim || who === id) return;
    p.members.delete(who);
    this.partyOf.delete(who);
    if (p.status === 'searching') this.stopSearch(p);
    this.publish(p);
    if (victim.client) {
      victim.client.send(LOBBY.notice, { text: 'You were removed from the party.' });
      const vc = victim.client;
      void this.newParty(who, vc).then((np) => this.publish(np));
    }
  }

  private play(c: Client, id: string): void {
    const p = this.leaderParty(c, id);
    if (!p || p.status !== 'idle') return;
    const members = [...p.members.values()];
    if (!p.friendly && members.length > MODES[p.mode]) {
      c.send(LOBBY.notice, { text: `A party of ${members.length} is too big for ${p.mode}. Pick a bigger mode.` });
      return;
    }
    const away = members.find((m) => !m.client);
    if (away) {
      c.send(LOBBY.notice, { text: `${away.name} is reconnecting. Wait for them or remove them.` });
      return;
    }
    const notReady = members.find((m) => m.id !== p.leader && !m.ready);
    if (notReady) {
      c.send(LOBBY.notice, { text: `Waiting for ${notReady.name} to ready up.` });
      return;
    }
    if (p.friendly) {
      void this.startFriendly(p, members);
      return;
    }
    p.status = 'searching';
    p.searches++;
    const group = `${p.id}:${p.searches}`;
    for (const m of members) m.client!.send(LOBBY.queue, { mode: p.mode, group, size: members.length, fill: p.fill });
    this.publish(p);
  }

  /**
   * Friendly game: a private match with only this party, on the teams the leader set.
   * No bots, and no XP or Bolts (so it can't be farmed). Everyone gets a seat directly.
   */
  private async startFriendly(p: Party, members: Member[]): Promise<void> {
    const used = [...new Set(members.map((m) => m.team))].sort((a, b) => a - b);
    if (used.length < 2) {
      this.members(p).forEach((m) => m.client?.send(LOBBY.notice, { text: 'A friendly game needs at least two teams. Put someone on another team.' }));
      return;
    }
    p.status = 'searching';
    this.publish(p);
    try {
      const biggest = Math.max(...used.map((t) => members.filter((m) => m.team === t).length));
      const mode: Mode = biggest >= 4 ? 'squads' : biggest === 3 ? 'trios' : biggest === 2 ? 'duos' : 'solo';
      const room = await matchMaker.createRoom('island', {
        mode, matchmade: true, friendly: true, bots: [], humans: members.length, warmupSeconds: 15, accounts: this.accounts,
      });
      for (const m of members) {
        const team = used.indexOf(m.team);
        const seat = await matchMaker.reserveSeatFor(room, { name: m.name, team, matchmade: true }, { accountId: m.id });
        m.client?.send(LOBBY.seat, { seat });
      }
      p.status = 'playing';
      for (const m of members) m.ready = false;
      this.publish(p);
    } catch (e) {
      console.error('[lobby] friendly game failed', e);
      p.status = 'idle';
      this.publish(p);
      for (const m of members) m.client?.send(LOBBY.notice, { text: 'Could not start the friendly game. Try again.' });
    }
  }

  private members(p: Party): Member[] {
    return [...p.members.values()];
  }

  private stopSearch(p: Party): void {
    p.status = 'idle';
    for (const m of p.members.values()) m.client?.send(LOBBY.stopQueue, {});
    this.publish(p);
  }

  private async browse(c: Client, id: string): Promise<void> {
    const mine = this.partyOf.get(id);
    const out: PartySummary[] = [];
    for (const p of this.parties.values()) {
      if (p.id === mine || p.status !== 'idle' || p.members.size >= PARTY_MAX || p.privacy === 'private') continue;
      if (p.privacy === 'friends' && !(await this.accounts.areFriends(id, p.leader))) continue;
      const leader = p.members.get(p.leader);
      out.push({ id: p.id, leader: leader?.name ?? '?', privacy: p.privacy, mode: p.mode, size: p.members.size, names: [...p.members.values()].map((m) => m.name) });
      if (out.length >= 50) break;
    }
    c.send(LOBBY.list, out);
  }

  /** Drop members who've been gone too long. */
  private sweep(): void {
    const now = Date.now();
    for (const p of [...this.parties.values()]) {
      const grace = p.status === 'idle' ? GRACE_IDLE_MS : GRACE_PLAYING_MS;
      for (const m of [...p.members.values()]) {
        if (!m.client && now - m.leftAt > grace) void this.leaveParty(m.id, false);
      }
    }
  }

  private view(p: Party): PartyView {
    return {
      id: p.id, code: p.code, privacy: p.privacy, mode: p.mode, fill: p.fill, friendly: p.friendly, teams: p.teams, status: p.status,
      members: [...p.members.values()].map((m) => ({
        id: m.id, name: m.name, level: m.level, look: m.look,
        ready: m.ready || m.id === p.leader, leader: m.id === p.leader, connected: !!m.client, team: m.team,
      })),
    };
  }

  private publish(p: Party): void {
    if (!this.parties.has(p.id)) return;
    const v = this.view(p);
    for (const m of p.members.values()) m.client?.send(LOBBY.party, v);
  }

  /** For tests. */
  partyCount(): number {
    return this.parties.size;
  }
}
