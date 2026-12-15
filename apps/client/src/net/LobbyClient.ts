import { Client, type Room } from '@colyseus/sdk';
import { LOBBY, LOBBY_ROOM, type PartyPrivacy, type PartySummary, type PartyView } from '@stormdrop/shared';
import { token } from './account.ts';
import { Matchmaker, type GameMode, type SearchStatus } from './Matchmaker.ts';
import { SEAT_KEY, serverUrl } from './NetSession.ts';

export interface LobbyListeners {
  party: (p: PartyView) => void;
  list: (l: PartySummary[]) => void;
  notice: (text: string) => void;
  search: (s: SearchStatus | null) => void;
  /** Lost the lobby connection for good (it retries on its own first). */
  offline: (offline: boolean) => void;
}

/**
 * The lobby connection: your party, live. When the party leader starts a search, the
 * server tells every member's client to join the queue together (one group, so the
 * party is never split); each client reports how its search went.
 */
export class LobbyClient {
  private room: Room | null = null;
  private mm: Matchmaker | null = null;
  private closed = false;
  private retry = 0;

  constructor(private readonly on: LobbyListeners) {}

  async connect(): Promise<void> {
    if (this.closed) return;
    try {
      const room = await new Client(serverUrl()).joinOrCreate(LOBBY_ROOM, { token: token() });
      if (this.closed) {
        void room.leave();
        return;
      }
      this.room = room;
      this.retry = 0;
      this.on.offline(false);
      room.onMessage(LOBBY.party, (p: PartyView) => this.on.party(p));
      room.onMessage(LOBBY.list, (l: PartySummary[]) => this.on.list(l));
      room.onMessage(LOBBY.notice, (n: { text: string }) => this.on.notice(n.text));
      room.onMessage(LOBBY.queue, (q: { mode: GameMode; group: string; size: number; fill?: boolean }) => this.search(q));
      room.onMessage(LOBBY.stopQueue, () => this.stopSearch());
      // Friendly game: the lobby reserved our seat directly; into the match.
      room.onMessage(LOBBY.seat, (m: { seat: unknown }) => {
        sessionStorage.setItem(SEAT_KEY, JSON.stringify(m.seat));
        this.on.search({ state: 'found', mode: 'solo', elapsed: 0, searching: 0 } as SearchStatus);
        setTimeout(() => location.reload(), 300);
      });
      room.onLeave(() => {
        this.room = null;
        if (this.closed) return;
        this.on.offline(true);
        this.reconnectSoon();
      });
    } catch (e) {
      console.warn('[lobby]', e);
      this.on.offline(true);
      this.reconnectSoon();
    }
  }

  private reconnectSoon(): void {
    const wait = Math.min(10_000, 1000 * 2 ** this.retry++);
    setTimeout(() => void this.connect(), wait);
  }

  send(type: string, msg: unknown = {}): void {
    this.room?.send(type, msg);
  }

  create(privacy: PartyPrivacy): void { this.send(LOBBY.create, { privacy }); }
  joinCode(code: string): void { this.send(LOBBY.join, { code }); }
  joinParty(id: string): void { this.send(LOBBY.join, { id }); }
  leave(): void { this.send(LOBBY.leave); }
  kick(id: string): void { this.send(LOBBY.kick, { id }); }
  privacy(p: PartyPrivacy): void { this.send(LOBBY.privacy, { privacy: p }); }
  mode(m: GameMode): void { this.send(LOBBY.mode, { mode: m }); }
  fill(on: boolean): void { this.send(LOBBY.fill, { fill: on }); }
  friendly(on: boolean): void { this.send(LOBBY.friendly, { on }); }
  team(id: string, team: number): void { this.send(LOBBY.team, { id, team }); }
  teams(count: number): void { this.send(LOBBY.teams, { count }); }
  ready(r: boolean): void { this.send(LOBBY.ready, { ready: r }); }
  play(): void { this.send(LOBBY.play); }
  cancel(): void { this.send(LOBBY.cancel); }
  browse(): void { this.send(LOBBY.browse); }
  refresh(): void { this.send(LOBBY.refresh); }

  /** The server said: search now, together. */
  private search(q: { mode: GameMode; group: string; size: number; fill?: boolean }): void {
    this.mm?.cancel();
    const mm = new Matchmaker((s) => {
      this.on.search(s);
      if (s.state === 'error') this.send(LOBBY.searchState, { state: 'error' });
    }, () => {
      this.send(LOBBY.searchState, { state: 'found' });
      // Into the match (NetSession takes the reserved seat).
      setTimeout(() => location.reload(), 300);
    });
    this.mm = mm;
    void mm.start(q.mode, { id: q.group, size: q.size, fill: q.fill !== false });
  }

  private stopSearch(): void {
    // The queue for the whole group is stopped by the server; this client just leaves it.
    this.mm?.leave();
    this.mm = null;
    this.on.search(null);
  }

  close(): void {
    this.closed = true;
    this.mm?.leave();
    void this.room?.leave();
  }
}
