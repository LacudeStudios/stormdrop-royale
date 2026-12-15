import { Room, type Client } from '@colyseus/core';
import {
  COSMETIC, BotDirector, Match, MSG, MAX_PLAYERS, encodeLook, randomLook, PATCH_MS, RECONNECT_SECONDS, SIM_DT,
  parseAim, parseBuildRequest, parseInputFrames,
  type MatchEvent, type MatchPlayer, type SelfUpdate,
} from '@stormdrop/shared';
import type { Accounts } from '../accounts/Accounts.ts';
import { IslandState, BusState, ChestState, PickupState, PieceState, PlayerState, StormStateSchema } from './state.ts';

export interface IslandOptions {
  dev?: boolean;
  /** Made by the matchmaking queue: private, seats reserved, bots fill the rest. */
  matchmade?: boolean;
  /** Bots to add per team index (from the queue's team plan). */
  bots?: number[];
  /** Real players with reserved seats. */
  humans?: number;
  /** Seconds of warm-up once the first player is in (null: wait for a dev "start"). */
  warmupSeconds?: number | null;
  mode?: string;
  /** A party's friendly game: no XP, Bolts or stats are saved. */
  friendly?: boolean;
  /** Accounts service (progression). Absent in some tests: then nothing is saved. */
  accounts?: Accounts | null;
}

/** Final standings sent to everyone when the match ends. */
export interface MatchResult {
  winnerTeam: number | null;
  players: { id: string; name: string; team: number; placement: number; eliminations: number; damage: number; bot: boolean }[];
}

const cleanName = (v: unknown): string => {
  const s = typeof v === 'string' ? v.replace(/[^\w \-]/g, '').trim().slice(0, 16) : '';
  return s || `Player${Math.floor(Math.random() * 9000 + 1000)}`;
};

/** How long the results stay up before the room closes. */
const ENDED_LINGER_MS = 25_000;

/**
 * One island match. Server-authoritative: clients only send inputs and requests, the
 * shared `Match` simulates everything at 60 Hz, and this room copies the results into
 * replicated state and messages.
 */
export class IslandRoom extends Room<{ state: IslandState }> {
  maxClients = MAX_PLAYERS;
  /** Enough for 60 Hz input batches plus firing and building, but stops message floods. */
  maxMessagesPerSecond = 300;
  state = new IslandState();
  match!: Match;
  private acc = 0;
  private patchAcc = 0;
  private ended = false;
  private warmup: number | null = 30;
  bots!: BotDirector;
  private accounts: Accounts | null = null;
  /** Session id -> account id, for players signed in. */
  private readonly accountOf = new Map<string, string>();
  /** Session id -> match time of elimination (for survival time). */
  private readonly diedAt = new Map<string, number>();
  /** Session id -> the emote clip their account has equipped; and when they last emoted. */
  private readonly emoteOf = new Map<string, string>();
  private readonly lastEmote = new Map<string, number>();

  private friendly = false;

  onCreate(options: IslandOptions = {}): void {
    this.friendly = !!options.friendly;
    this.accounts = options.accounts ?? null;
    this.match = new Match({ dev: !!options.dev, warmupSeconds: options.warmupSeconds === undefined ? 30 : options.warmupSeconds });
    // The warm-up clock starts when the first player arrives, not when the room is made.
    if (this.match.warmupEnd !== null) this.match.warmupEnd = Infinity;
    this.warmup = options.warmupSeconds === undefined ? 30 : options.warmupSeconds;
    this.patchRate = PATCH_MS;
    this.state.mode = options.mode ?? 'solo';
    this.state.storm = new StormStateSchema();
    this.state.bus = new BusState();
    this.bots = new BotDirector(this.match, this.match.seed);
    if (options.matchmade) {
      // Only the queue puts people in here (by seat reservation).
      void this.setPrivate(true);
      // Players are loading the map: give them a short warm-up, starting now.
      this.warmup = options.warmupSeconds === undefined ? 15 : options.warmupSeconds;
      if (this.warmup !== null) this.match.warmupEnd = this.warmup;
      (options.bots ?? []).forEach((n, team) => {
        for (let i = 0; i < n; i++) this.addPlayerState(this.bots.add(team));
      });
    }
    for (const pk of this.match.pickups.values()) this.addPickupState(pk.id);
    for (const c of this.match.chests.values()) this.state.chests.set(String(c.id), new ChestState({ x: c.x, y: c.y, z: c.z, yaw: c.yaw, open: c.open }));

    const on = (type: string, fn: (client: Client, raw: unknown) => void) => this.onMessage(type, fn);
    on(MSG.input, (client, raw) => {
      const frames = parseInputFrames(raw);
      if (frames) this.match.queueInputs(client.sessionId, frames);
    });
    on(MSG.build, (client, raw) => {
      const req = parseBuildRequest(raw);
      if (!req) return;
      const err = this.match.requestBuild(client.sessionId, req);
      if (err) client.send(MSG.hit, { kind: 'denied', reason: err });
    });
    on(MSG.swing, (client, raw) => {
      const aim = parseAim(raw);
      if (!aim) return;
      const hit = this.match.requestSwing(client.sessionId, aim);
      if (hit) client.send(MSG.hit, hit);
    });
    on(MSG.fire, (client, raw) => {
      const aim = parseAim(raw);
      if (!aim) return;
      const lag = Number((raw as { lag?: unknown }).lag);
      const hit = this.match.requestFire(client.sessionId, aim, Number.isFinite(lag) ? lag : 0);
      if (hit) client.send(MSG.hit, hit);
    });
    on(MSG.reload, (client) => this.match.requestReload(client.sessionId));
    on(MSG.emote, (client) => {
      const p = this.match.players.get(client.sessionId);
      const ps = this.state.players.get(client.sessionId);
      const now = this.match.time;
      if (!p || !ps || !p.alive || now - (this.lastEmote.get(client.sessionId) ?? -9) < 1) return;
      this.lastEmote.set(client.sessionId, now);
      ps.emote = this.emoteOf.get(client.sessionId) ?? 'dance';
      ps.emotes = (ps.emotes + 1) & 255;
    });
    on(MSG.equip, (client, raw) => this.match.requestEquip(client.sessionId, Number(raw)));
    on(MSG.drop, (client, raw) => this.match.requestDrop(client.sessionId, raw));
    on(MSG.swap, (client, raw) => { const r = raw as unknown[]; if (Array.isArray(r)) this.match.requestSwap(client.sessionId, Number(r[0]), Number(r[1])); });
    on(MSG.interact, (client) => {
      const err = this.match.requestInteract(client.sessionId);
      if (err) client.send(MSG.hit, { kind: 'denied', reason: err });
    });
    on(MSG.ping, (client, t) => client.send(MSG.pong, t));
    on(MSG.dev, (client, cmd) => this.match.devCommand(client.sessionId, cmd));

    this.setSimulationInterval((ms) => this.update(ms), 1000 / 60);
    console.log(`[room ${this.roomId}] created (${this.state.mode})${options.dev ? ' dev helpers on' : ''}`);
  }

  /**
   * Who is joining: a seat from the queue carries the account id it verified; a direct
   * join (practice island) may send a session token. Either way the browser can't
   * claim an account it hasn't signed in to.
   */
  async onAuth(client: Client, options: { token?: unknown } = {}): Promise<{ accountId: string | null }> {
    // A queue seat already carries the account it verified (Colyseus sets client.auth first).
    const seated = (client.auth as { accountId?: string | null } | undefined)?.accountId;
    if (seated) return { accountId: seated };
    const accountId = this.accounts && options?.token ? await this.accounts.byToken(options.token) : null;
    return { accountId };
  }

  onJoin(client: Client, options: { name?: unknown; team?: unknown } = {}): void {
    const team = Number.isInteger(options.team) ? (options.team as number) : undefined;
    const accountId = (client.auth as { accountId?: string | null } | undefined)?.accountId ?? null;
    const p = this.match.addPlayer(client.sessionId, cleanName(options.name), { team });
    this.addPlayerState(p);
    if (accountId && this.accounts) {
      this.accountOf.set(client.sessionId, accountId);
      // Equipped skin and pickaxe wrap: everyone in the match sees them.
      void this.accounts.matchLook(accountId).then((look) => {
        const ps = this.state.players.get(client.sessionId);
        if (ps) ps.look = encodeLook(look);
      }).catch(() => {});
      void this.accounts.profile(accountId).then((prof) => {
        this.emoteOf.set(client.sessionId, COSMETIC.get(prof.loadout.emote)?.clip ?? 'dance');
      }).catch(() => {});
    }
    if (this.match.phase === 'warmup' && this.warmup !== null && this.match.warmupEnd === Infinity) {
      this.match.warmupEnd = this.match.time + this.warmup;
    }
    console.log(`[room ${this.roomId}] ${p.name} joined (${this.clients.length}/${this.maxClients})`);
  }

  /** Bots (Stage 5) and people share this. */
  addPlayerState(p: MatchPlayer): void {
    this.state.players.set(p.id, new PlayerState({
      name: p.name, x: p.state.x, y: p.state.y, z: p.state.z, facing: 0, mode: p.state.mode, crouch: false,
      bot: p.isBot, team: p.team, alive: p.alive, health: p.health, shield: p.shield, held: 'pickaxe',
      look: encodeLook(randomLook()), swings: 0,
    }));
  }

  onDrop(client: Client): void {
    // Keep the character in the world for a while so a flaky connection can come back.
    const p = this.match.players.get(client.sessionId);
    if (p) p.connected = false;
    const ps = this.state.players.get(client.sessionId);
    if (ps) ps.connected = false;
    // Rejected when the time runs out or the room closes; onLeave then removes them.
    Promise.resolve(this.allowReconnection(client, RECONNECT_SECONDS)).catch(() => {});
  }

  onReconnect(client: Client): void {
    const p = this.match.players.get(client.sessionId);
    if (p) {
      p.connected = true;
      p.queue.length = 0;
    }
    const ps = this.state.players.get(client.sessionId);
    if (ps) ps.connected = true;
    console.log(`[room ${this.roomId}] ${p?.name} reconnected`);
  }

  onLeave(client: Client): void {
    const name = this.match.players.get(client.sessionId)?.name;
    this.match.removePlayer(client.sessionId);
    this.state.players.delete(client.sessionId);
    this.flushEvents();
    console.log(`[room ${this.roomId}] ${name} left (${this.clients.length}/${this.maxClients})`);
  }

  /** Server load: time spent in update(), averaged and peak, logged every 10 s. */
  readonly perf = { sum: 0, n: 0, max: 0, lastLog: Date.now() };

  private update(ms: number): void {
    const t0 = performance.now();
    this.updateInner(ms);
    const dt = performance.now() - t0;
    const pf = this.perf;
    pf.sum += dt; pf.n++; pf.max = Math.max(pf.max, dt);
    if (Date.now() - pf.lastLog > 10_000) {
      const players = [...this.match.players.values()];
      console.log(`[room ${this.roomId}] update avg ${(pf.sum / pf.n).toFixed(2)} ms, max ${pf.max.toFixed(1)} ms (budget 16.7) · ${players.filter((p) => p.alive).length} alive, ${this.clients.length} connected, phase ${this.match.phase}`);
      pf.sum = pf.n = pf.max = 0;
      pf.lastLog = Date.now();
    }
  }

  private updateInner(ms: number): void {
    this.acc += Math.min(ms, 250) / 1000;
    while (this.acc >= SIM_DT) {
      this.beforeTick();
      this.match.tick(SIM_DT);
      this.acc -= SIM_DT;
    }
    this.syncBuild();
    this.flushEvents();
    this.patchAcc += ms;
    if (this.patchAcc >= PATCH_MS) {
      this.patchAcc %= PATCH_MS;
      this.syncPlayers();
      this.syncMatch();
      this.sendSelf();
    }
  }

  /** Hook for bots (Stage 5): runs before every simulation tick. */
  protected beforeTick(): void {
    this.bots.update();
  }

  private syncPlayers(): void {
    for (const p of this.match.players.values()) {
      const ps = this.state.players.get(p.id);
      if (!ps) continue;
      const s = p.state;
      ps.x = s.x; ps.y = s.y; ps.z = s.z;
      ps.facing = p.facing;
      ps.mode = s.mode;
      ps.crouch = s.crouching;
      ps.alive = p.alive;
      ps.team = p.team;
      ps.health = Math.max(0, Math.ceil(p.health));
      ps.shield = Math.max(0, Math.ceil(p.shield));
      ps.held = p.selected >= 0 ? (p.slots[p.selected]?.id ?? 'pickaxe') : 'pickaxe';
      ps.swings = p.swings & 255;
      ps.downed = p.downed;
      ps.bus = p.inBus;
      ps.revive = p.downed ? Math.round((this.match.reviveProgress(p.id) ?? 0) * 100) : 0;
    }
  }

  private syncMatch(): void {
    const m = this.match;
    this.state.phase = m.phase;
    this.state.startsIn = m.phase === 'warmup' && m.warmupEnd !== null && Number.isFinite(m.warmupEnd)
      ? Math.max(0, Math.ceil(m.warmupEnd - m.time)) : 0;
    this.state.alive = [...m.players.values()].filter((p) => p.alive).length;
    if (m.bus) {
      const b = this.state.bus;
      b.ax = m.bus.ax; b.az = m.bus.az; b.bx = m.bus.bx; b.bz = m.bus.bz; b.y = m.bus.y;
      b.t = m.busProgress();
    }
    const st = m.stormState();
    const s = this.state.storm;
    s.cx = st.current.x; s.cz = st.current.z; s.r = st.current.r;
    s.nx = st.next.x; s.nz = st.next.z; s.nr = st.next.r;
    s.phase = st.phase;
    s.stage = m.phase === 'battle' ? st.stage : 'wait';
    s.remaining = Math.ceil(st.remaining);
    s.dps = st.dps;
  }

  /** Each player's own exact state (for client-side prediction), inventory and timers. */
  private sendSelf(): void {
    const t = this.match.time;
    for (const client of this.clients) {
      const p = this.match.players.get(client.sessionId);
      if (!p) continue;
      const s = p.state;
      const msg: SelfUpdate = {
        ack: p.ack,
        s: [s.x, s.y, s.z, s.vx, s.vy, s.vz, s.airTime, (s.grounded ? 1 : 0) | (s.crouching ? 2 : 0) | (s.dive << 2)],
        mat: [p.materials.wood, p.materials.stone, p.materials.metal],
        hp: [Math.ceil(p.health), Math.ceil(p.shield)],
        inv: p.slots.map((st) => (st ? [st.id, st.count, st.mag] : null)),
        sel: p.selected,
        ammo: [p.ammo.light, p.ammo.medium, p.ammo.heavy, p.ammo.shells],
        reload: p.reloadUntil ? Math.max(0, p.reloadUntil - t) : 0,
        use: p.useUntil ? Math.max(0, p.useUntil - t) : 0,
        alive: p.alive,
        elims: p.eliminations,
        place: p.placement,
      };
      client.send(MSG.self, msg);
    }
  }

  private addPickupState(id: number): void {
    const pk = this.match.pickups.get(id);
    if (!pk) return;
    const l = pk.loot;
    const [kind, what] = 'item' in l ? ['item', l.item] : 'ammo' in l ? ['ammo', l.ammo] : ['material', l.material];
    this.state.pickups.set(String(id), new PickupState({ kind, what, count: l.count, x: pk.x, y: pk.y, z: pk.z }));
  }

  private flushEvents(): void {
    for (const e of this.match.drainEvents()) this.relay(e);
  }

  private relay(e: MatchEvent): void {
    switch (e.type) {
      case 'pickup':
        if (e.removed !== undefined) this.state.pickups.delete(String(e.removed));
        if (e.added) this.addPickupState(e.added.id);
        break;
      case 'shot': {
        // The shooter already drew their own shot; everyone else gets the tracer.
        const num = this.match.players.get(e.shooter)?.num ?? 0;
        const msg = { p: num, s: e.shooter, w: e.weapon, f: e.from.map(r1), t: e.to.map((v) => v.map(r1)) };
        for (const c of this.clients) if (c.sessionId !== e.shooter) c.send(MSG.shot, msg);
        break;
      }
      case 'damage': {
        // Attacker: damage number. Target: which way it came from.
        const msg = { target: e.target, attacker: e.attacker, amount: e.amount, head: e.head, shield: e.shieldHit, at: [r1(e.x), r1(e.y), r1(e.z)] };
        for (const c of this.clients) if (c.sessionId === e.attacker || c.sessionId === e.target) c.send(MSG.hit, { kind: 'damage', ...msg });
        break;
      }
      case 'elim': {
        const victim = this.match.players.get(e.victim);
        const killer = e.killer ? this.match.players.get(e.killer) : undefined;
        this.diedAt.set(e.victim, this.match.time);
        this.broadcast(MSG.feed, { victim: victim?.name ?? '?', killer: killer?.name ?? null, cause: e.cause, victimId: e.victim, killerId: e.killer, placement: e.placement });
        break;
      }
      case 'knock': {
        const victim = this.match.players.get(e.victim);
        const by = e.attacker ? this.match.players.get(e.attacker) : undefined;
        this.broadcast(MSG.feed, { victim: victim?.name ?? '?', killer: by?.name ?? null, cause: e.cause, victimId: e.victim, killerId: e.attacker, placement: 0, knock: true });
        break;
      }
      case 'chest': {
        const cs = this.state.chests.get(String(e.id));
        if (cs) cs.open = true;
        break;
      }
      case 'supply': {
        const c = this.match.chests.get(e.id);
        if (c) this.state.chests.set(String(c.id), new ChestState({ x: c.x, y: c.y, z: c.z, yaw: c.yaw, open: false, supply: true, fall: Math.max(0, (c.landAt ?? 0) - this.match.time) }));
        break;
      }
      case 'revive': {
        const t = this.match.players.get(e.target);
        const by = this.match.players.get(e.by);
        this.broadcast(MSG.feed, { victim: t?.name ?? '?', killer: by?.name ?? null, cause: 'revive', victimId: e.target, killerId: e.by, placement: 0, revive: true });
        break;
      }
      case 'phase':
        if (e.phase === 'battle') {
          // Nobody joins a match that has started; new players get a fresh one.
          void this.lock();
          console.log(`[room ${this.roomId}] battle started with ${this.match.players.size} players`);
        }
        break;
      case 'over':
        this.endMatch(e.winnerTeam);
        break;
    }
  }

  private endMatch(winnerTeam: number | null): void {
    if (this.ended) return;
    this.ended = true;
    const result: MatchResult = {
      winnerTeam,
      players: [...this.match.players.values()].map((p) => ({
        id: p.id, name: p.name, team: p.team, placement: p.placement, eliminations: p.eliminations, damage: Math.round(p.damageDealt), bot: p.isBot,
      })).sort((a, b) => a.placement - b.placement),
    };
    this.broadcast(MSG.over, result);
    this.onMatchEnded(result);
    console.log(`[room ${this.roomId}] match over, winner team ${winnerTeam}`);
    this.clock.setTimeout(() => void this.disconnect(), ENDED_LINGER_MS);
  }

  /** Progression: XP, Bolts, challenges and Battle Pass for every signed-in player (not bots). */
  protected onMatchEnded(result: MatchResult): void {
    if (!this.accounts || this.friendly) return;
    const teams = new Set(result.players.map((p) => p.team)).size;
    const end = this.match.time;
    const start = Math.max(0, this.match.battleStart);
    for (const r of result.players) {
      const accountId = this.accountOf.get(r.id);
      if (!accountId || r.bot) continue;
      const survived = Math.max(0, (this.diedAt.get(r.id) ?? end) - start);
      void this.accounts.recordMatch(accountId, this.roomId, {
        mode: this.state.mode, placement: r.placement, teams, eliminations: r.eliminations,
        damage: r.damage, survived, won: result.winnerTeam !== null && r.team === result.winnerTeam,
      }).then((reward) => {
        if (reward) this.clients.find((c) => c.sessionId === r.id)?.send(MSG.rewards, reward);
      }).catch((e) => console.error('[room] could not save match rewards', e));
    }
  }

  private syncBuild(): void {
    for (const e of this.match.drainBuildEvents()) {
      if (e.type === 'placed') {
        const p = e.piece;
        this.state.pieces.set(String(p.id), new PieceState({
          type: p.spec.type, i: p.spec.i, j: p.spec.j, k: p.spec.k, dir: p.spec.dir,
          material: p.material, owner: p.owner, health: Math.ceil(p.health), progress: Math.floor(p.progress * 100),
        }));
      } else if (e.type === 'removed') {
        this.state.pieces.delete(String(e.id));
      } else {
        const ps = this.state.pieces.get(String(e.id));
        if (ps) ps.health = Math.max(1, Math.ceil(e.health));
      }
    }
    // Pieces still building: health and progress about four times a second (clients grow them in between).
    if (Math.floor(this.match.time * 4) !== Math.floor((this.match.time - SIM_DT) * 4)) {
      for (const p of this.match.build.pieces.values()) {
        const ps = this.state.pieces.get(String(p.id));
        if (!ps || ps.progress >= 100) continue;
        ps.progress = p.progress >= 1 ? 100 : Math.floor(p.progress * 100);
        ps.health = Math.max(1, Math.ceil(p.health));
      }
    }
    for (const part of this.match.drainRemovedParts()) this.state.removed.push(part);
  }
}

const r1 = (v: number) => Math.round(v * 10) / 10;
