import { Client, type Room } from '@colyseus/sdk';
import {
  DEFAULT_SERVER_PORT, MSG, ROOM_NAME, randomUsername,
  type BuildMaterial, type BuildSystem, type HitReport, type InputFrame, type PieceSpec,
  type PieceType, type ResourceNodes, type SelfUpdate, type WeaponId,
} from '@stormdrop/shared';

/** One remote character as the server last described it. */
export interface RemoteSnapshot {
  x: number; y: number; z: number; facing: number; mode: string; crouch: boolean;
  name: string; connected: boolean; bot: boolean;
  team: number; alive: boolean; health: number; shield: number; held: string; look: string; swings: number; emote: string; emotes: number; downed?: boolean; bus?: boolean;
}

export interface Snapshot { t: number; players: Map<string, RemoteSnapshot> }

export interface DamageMessage { kind: 'damage'; target: string; attacker: string | null; amount: number; head: boolean; shield: boolean; at: [number, number, number] }
export interface ShotMessage { p: number; s?: string; w: WeaponId; f: number[]; t: number[][] }
export interface FeedMessage { victim: string; killer: string | null; cause: string; victimId: string; killerId: string | null; placement: number; knock?: boolean; revive?: boolean }
/** What the server saved to your account for this match. */
export interface RewardsMessage {
  xp: number;
  bolts: number;
  breakdown: [string, number][];
  levelBefore: number;
  levelAfter: number;
  passRewards: { tier: number; item?: string; bolts?: number }[];
  challengesDone: string[];
}

export interface MatchResultMessage {
  winnerTeam: number | null;
  players: { id: string; name: string; team: number; placement: number; eliminations: number; damage: number; bot: boolean }[];
}

export type NetStatus = 'connecting' | 'online' | 'reconnecting' | 'offline';

const TOKEN_KEY = 'stormdrop.reconnect';
const NAME_KEY = 'stormdrop.name';

export function serverUrl(): string {
  const env = import.meta.env.VITE_SERVER_URL as string | undefined;
  if (env) return env;
  const secure = location.protocol === 'https:';
  return `${secure ? 'wss' : 'ws'}://${location.hostname}:${DEFAULT_SERVER_PORT}`;
}

/** Where the seat for a match found by the Matchmaker waits while the page switches over. */
export const SEAT_KEY = 'stormdrop.seat';

export function playerName(): string {
  // ?name=Someone sets the name (handy for testing several tabs).
  const fromUrl = new URLSearchParams(location.search).get('name')?.replace(/[^\w \-]/g, '').slice(0, 16);
  if (fromUrl) return fromUrl;
  let n = localStorage.getItem(NAME_KEY);
  if (!n) {
    n = randomUsername();
    localStorage.setItem(NAME_KEY, n);
  }
  return n;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/**
 * The connection to an island match. Sends inputs and requests, and turns the
 * replicated state into things the game can use: a mirrored build system, removed map
 * parts, remote player snapshots and this player's own authoritative state.
 */
export class NetSession {
  status: NetStatus = 'online';
  ping = 0;
  readonly snapshots: Snapshot[] = [];
  onSelf: (m: SelfUpdate) => void = () => {};
  onHit: (h: HitReport | { kind: 'denied'; reason: string }) => void = () => {};
  /** Damage events involving us (as attacker or target). */
  onDamage: (d: DamageMessage) => void = () => {};
  onShot: (s: ShotMessage) => void = () => {};
  onFeed: (f: FeedMessage) => void = () => {};
  onOver: (r: MatchResultMessage) => void = () => {};
  onRewards: (r: RewardsMessage) => void = () => {};
  private outbox: InputFrame[] = [];
  /** Snapshot listeners are per game instance; cleared when a game lets go. */
  private removedSeen = 0;
  private pingTimer: ReturnType<typeof setInterval>;

  private static shared: Promise<NetSession | null> | null = null;
  private static refs = 0;

  /**
   * The page's one connection. React's development mode builds the game twice; sharing
   * the connection (and leaving only when nothing has used it for a moment) stops the
   * throw-away copy from spending the reconnection token or leaving the match.
   */
  static acquire(): Promise<NetSession | null> {
    NetSession.refs++;
    NetSession.shared ??= NetSession.connect();
    return NetSession.shared;
  }

  static release(): void {
    NetSession.refs--;
    setTimeout(() => {
      if (NetSession.refs > 0 || !NetSession.shared) return;
      const p = NetSession.shared;
      NetSession.shared = null;
      void p.then((n) => n?.close());
    }, 300);
  }

  /** Join (or rejoin after a page reload) a match. Null if the server can't be reached. */
  private static async connect(url = serverUrl()): Promise<NetSession | null> {
    const client = new Client(url);
    const token = sessionStorage.getItem(TOKEN_KEY);
    let room: Room | null = null;
    if (token) {
      try {
        room = await withTimeout(client.reconnect(token), 3000);
      } catch {
        sessionStorage.removeItem(TOKEN_KEY);
      }
    }
    // A match the matchmaker found for us (see Matchmaker).
    const seat = sessionStorage.getItem(SEAT_KEY);
    if (!room && seat) {
      sessionStorage.removeItem(SEAT_KEY);
      try {
        room = await withTimeout(client.consumeSeatReservation(JSON.parse(seat)), 5000);
      } catch (e) {
        console.warn('[net] could not take the reserved seat:', e);
      }
    }
    // Developer shortcut: ?direct joins the shared test room without matchmaking.
    if (!room && new URLSearchParams(location.search).has('direct')) {
      try {
        room = await withTimeout(client.joinOrCreate(ROOM_NAME, { name: playerName() }), 4000);
      } catch (e) {
        console.warn('[net] server unreachable, playing offline:', e);
      }
    }
    // Otherwise: the practice island, until the player finds a match.
    return room ? new NetSession(room) : null;
  }

  private constructor(readonly room: Room) {
    sessionStorage.setItem(TOKEN_KEY, room.reconnectionToken);
    room.onMessage(MSG.self, (m: SelfUpdate) => this.onSelf(m));
    room.onMessage(MSG.hit, (h: HitReport | DamageMessage) => {
      if (h.kind === 'damage') this.onDamage(h as DamageMessage);
      else this.onHit(h as HitReport);
    });
    room.onMessage(MSG.shot, (m: ShotMessage) => this.onShot(m));
    room.onMessage(MSG.feed, (m: FeedMessage) => this.onFeed(m));
    room.onMessage(MSG.over, (m: MatchResultMessage) => this.onOver(m));
    room.onMessage(MSG.rewards, (m: RewardsMessage) => this.onRewards(m));
    room.onMessage(MSG.pong, (t: number) => { this.ping = Math.round(performance.now() - t); });
    room.onStateChange(() => this.recordSnapshot());
    room.onDrop(() => { this.status = 'reconnecting'; });
    room.onReconnect(() => {
      this.status = 'online';
      sessionStorage.setItem(TOKEN_KEY, room.reconnectionToken);
    });
    room.onLeave(() => {
      this.status = 'offline';
      sessionStorage.removeItem(TOKEN_KEY);
    });
    this.pingTimer = setInterval(() => {
      if (this.status === 'online') room.send(MSG.ping, performance.now());
    }, 2000);
  }

  get id(): string {
    return this.room.sessionId;
  }

  get playerCount(): number {
    return this.room.state?.players?.size ?? 0;
  }

  /** Queue one simulated tick of input; `flush` sends them once per frame. */
  queueInput(f: InputFrame): void {
    this.outbox.push(f);
    if (this.outbox.length > 30) this.outbox.shift();
  }

  flush(): void {
    if (!this.outbox.length || this.status !== 'online') return;
    this.room.send(MSG.input, this.outbox);
    this.outbox = [];
  }

  build(spec: PieceSpec, material: BuildMaterial): void {
    this.room.send(MSG.build, { ...spec, material });
  }

  swing(o: { x: number; y: number; z: number }, d: { x: number; y: number; z: number }): void {
    this.room.send(MSG.swing, { ox: o.x, oy: o.y, oz: o.z, dx: d.x, dy: d.y, dz: d.z });
  }

  fire(o: { x: number; y: number; z: number }, d: { x: number; y: number; z: number }, lag: number): void {
    this.room.send(MSG.fire, { ox: o.x, oy: o.y, oz: o.z, dx: d.x, dy: d.y, dz: d.z, lag: Math.round(lag) });
  }

  reload(): void {
    this.room.send(MSG.reload);
  }

  equip(slot: number): void {
    this.room.send(MSG.equip, slot);
  }

  swap(a: number, b: number): void {
    this.room.send(MSG.swap, [a, b]);
  }

  drop(what: { slot: number } | { ammo: string } | { material: string }): void {
    this.room.send(MSG.drop, what);
  }

  emote(): void {
    this.room.send(MSG.emote);
  }

  /** Our own emote counter and clip, as the server set them. */
  /** Our own knocked state (team modes) and revive progress 0-100. */
  selfDowned(): { downed: boolean; revive: number; health: number } {
    const p = this.room.state.players?.get(this.room.sessionId) as { downed: boolean; revive: number; health: number } | undefined;
    return { downed: !!p?.downed, revive: p?.revive ?? 0, health: p?.health ?? 0 };
  }

  /** Knocked teammates (for the revive prompt). */
  downedMates(team: number): { id: string; name: string; x: number; y: number; z: number; revive: number }[] {
    const out: { id: string; name: string; x: number; y: number; z: number; revive: number }[] = [];
    this.room.state.players?.forEach((p: { downed: boolean; team: number; name: string; x: number; y: number; z: number; revive: number; alive: boolean }, id: string) => {
      if (id !== this.room.sessionId && p.alive && p.downed && p.team === team) out.push({ id, name: p.name, x: p.x, y: p.y, z: p.z, revive: p.revive });
    });
    return out;
  }

  selfEmote(): { emote: string; emotes: number } | null {
    const p = this.room.state.players?.get(this.room.sessionId) as { emote: string; emotes: number } | undefined;
    return p ? { emote: p.emote, emotes: p.emotes } : null;
  }

  interact(): void {
    this.room.send(MSG.interact);
  }

  dev(cmd: Record<string, unknown>): void {
    this.room.send(MSG.dev, cmd);
  }

  private recordSnapshot(): void {
    const players = new Map<string, RemoteSnapshot>();
    this.room.state.players?.forEach((p: RemoteSnapshot, id: string) => {
      if (id === this.room.sessionId) return;
      players.set(id, {
        x: p.x, y: p.y, z: p.z, facing: p.facing, mode: p.mode, crouch: p.crouch,
        name: p.name, connected: p.connected, bot: p.bot,
        team: p.team, alive: p.alive, health: p.health, shield: p.shield, held: p.held, look: p.look, swings: p.swings, emote: p.emote, emotes: p.emotes, downed: p.downed, bus: p.bus,
      });
    });
    this.snapshots.push({ t: performance.now(), players });
    if (this.snapshots.length > 40) this.snapshots.shift();
  }

  /**
   * Bring the local mirror of structures and harvested map parts in line with the
   * server. Cheap enough to run every frame (a few hundred pieces at most).
   */
  syncWorld(build: BuildSystem, resources: ResourceNodes): void {
    const state = this.room.state;
    if (!state?.pieces) return;
    const seen = new Set<number>();
    state.pieces.forEach((ps: {
      type: PieceType; i: number; j: number; k: number; dir: number; material: BuildMaterial;
      owner: number; health: number; progress: number;
    }, key: string) => {
      const id = Number(key);
      seen.add(id);
      const spec: PieceSpec = { type: ps.type, i: ps.i, j: ps.j, k: ps.k, dir: ps.dir as 0 | 1 | 2 | 3 };
      if (!build.pieces.has(id)) build.insert(id, spec, ps.material, ps.owner, ps.health, ps.progress / 100);
      else {
        const p = build.pieces.get(id)!;
        // Between server updates the client grows building pieces itself; only correct
        // it when the server says something different (damage, or drift).
        if (ps.progress >= 100 || Math.abs(p.health - ps.health) > 8) build.setHealth(id, ps.health, ps.progress / 100);
      }
    });
    for (const id of [...build.pieces.keys()]) if (!seen.has(id)) build.removeById(id, 'destroyed');
    const removed = state.removed;
    if (removed) {
      for (; this.removedSeen < removed.length; this.removedSeen++) resources.markRemoved(removed[this.removedSeen]);
    }
  }

  /** Leave the match for good (consented: no reconnection). */
  /** Leave for good (back to the menu): forget the reconnect token so a reload starts fresh. */
  async abandon(): Promise<void> {
    sessionStorage.removeItem(TOKEN_KEY);
    await this.room.leave(true).catch(() => {});
  }

  private close(): void {
    clearInterval(this.pingTimer);
    this.room.leave(true).catch(() => {});
  }
}
