import { PLAY_BOUNDS, PLAYER, SIM_DT, SPAWN_ISLAND, WATER_LEVEL } from '../constants.ts';
import { aabb, rayAabb, type AABB } from '../math/aabb.ts';
import { Rng } from '../math/rng.ts';
import { BUILD_MATERIALS, BUILD } from '../building/pieces.ts';
import { BuildSystem, emptyMaterials, PLACE_ERROR_TEXT, type BuildEvent, type Materials } from '../building/BuildSystem.ts';
import { PICKAXE, ResourceNodes } from '../building/harvest.ts';
import { aimOriginOk, pickaxeTarget } from '../building/pickaxe.ts';
import { createGameMap, type GameMap } from '../map/gameMap.ts';
import {
  characterBox, createCharacter, EMPTY_INPUT, findSafeSpot, stepCharacter,
  type CharacterState, type CollisionWorld, type MoveInput,
} from '../physics/character.ts';
import { raycastWorld } from '../physics/raycast.ts';
import {
  INPUT_BURST, MAX_QUEUED_INPUTS, unpackInput,
  type AimRay, type BuildRequest, type HitReport, type InputFrame,
} from '../net/protocol.ts';
import {
  AMMO_MAX, AMMO_TYPES, CONSUMABLES, INVENTORY_SLOTS, isConsumable, isWeapon, MAX_HEALTH, MAX_SHIELD,
  AMMO_BOX, PICKUP_RANGE, WEAPONS, type AmmoType, type ItemStack, type LootKind, type WeaponId,
} from '../combat/items.ts';
import { generateChests, generateLoot, rollChest, rollSupply, type ChestSpawn } from '../combat/loot.ts';
import { Storm, STORM_GRACE, type StormState } from '../combat/storm.ts';

export type MatchPhase = 'warmup' | 'battle' | 'ended';

/** How close you must be to open a chest. */
export const CHEST_RANGE = 2.2;

/**
 * Knocked ("down but not out"), team modes only: a player whose health hits zero while a
 * teammate is still standing goes down instead of out. Downed players crawl, can't fight,
 * and bleed out; a teammate standing next to them can revive them. When nobody on a team
 * is left standing, the whole team is out.
 */
export const DOWNED = { health: 100, bleedPerSecond: 3, reviveSeconds: 5, reviveRange: 2.2, keepRange: 2.8, revivedHealth: 30 } as const;

/** Movement while downed: a slow crawl, no jumping or sprinting (client and server). */
export const downedInput = (i: MoveInput): MoveInput => ({ ...i, jump: false, sprint: false, crouch: true });

export interface HistoryEntry { t: number; x: number; y: number; z: number; crouch: boolean }

export interface MatchPlayer {
  readonly id: string;
  /** Riding the bus at the start of the battle (Space to jump out). */
  inBus: boolean;
  /** Where this player's team was meant to land (bots aim for it). */
  dropTarget?: { x: number; z: number };
  /** Small number used as the owner of built pieces and in compact messages. */
  readonly num: number;
  name: string;
  team: number;
  state: CharacterState;
  /** Last input sequence number simulated (sent back so the client can reconcile). */
  ack: number;
  facing: number;
  lastInput: MoveInput;
  materials: Materials;
  connected: boolean;
  readonly isBot: boolean;
  /** Input frames waiting to be simulated. */
  readonly queue: InputFrame[];
  /** Simulation steps this player may still take (1 per server tick, small burst allowed). */
  tokens: number;
  nextPlaceAt: number;
  nextSwingAt: number;
  /** Swings so far (others play the swing animation when it changes). */
  swings: number;

  // --- Combat ---
  alive: boolean;
  health: number;
  shield: number;
  slots: (ItemStack | null)[];
  /** -1 = pickaxe, otherwise an inventory slot. */
  selected: number;
  ammo: Record<AmmoType, number>;
  nextFireAt: number;
  reloadUntil: number;
  useUntil: number;
  eliminations: number;
  damageDealt: number;
  /** Finishing position (1 = winner); 0 while still in, -1 joined too late to play. */
  placement: number;
  /** Recent positions, for lag-compensated hit checks. */
  readonly history: HistoryEntry[];
  /** Who last damaged them (credited if the storm finishes them). */
  lastAttacker: string | null;
  /** Knocked down (team modes): alive, crawling, bleeding out. */
  downed: boolean;
  knockedBy: string | null;
  knockCause: Extract<MatchEvent, { type: 'elim' }>['cause'];
  /** Teammate this player is reviving, and when it completes. */
  reviving: string | null;
  reviveEnd: number;
}

export interface Pickup { id: number; loot: LootKind; x: number; y: number; z: number; /** Dropped by this player: they don't auto-grab it back until `until`. */ owner?: string; until?: number }

export type MatchEvent =
  | { type: 'shot'; shooter: string; weapon: WeaponId; from: [number, number, number]; to: [number, number, number][] }
  | { type: 'damage'; target: string; attacker: string | null; amount: number; head: boolean; shieldHit: boolean; x: number; y: number; z: number }
  | { type: 'elim'; victim: string; killer: string | null; cause: WeaponId | 'pickaxe' | 'storm' | 'left'; placement: number }
  | { type: 'knock'; victim: string; attacker: string | null; cause: WeaponId | 'pickaxe' | 'storm' | 'left' }
  | { type: 'revive'; target: string; by: string }
  | { type: 'chest'; id: number; by: string }
  | { type: 'supply'; id: number }
  | { type: 'jump'; id: string }
  | { type: 'pickup'; added?: Pickup; removed?: number }
  | { type: 'phase'; phase: MatchPhase }
  | { type: 'over'; winnerTeam: number | null };

export interface MatchOptions {
  seed?: number;
  /** Allow test helpers (fill materials, respawn, teleport, give items). Never on a public server. */
  dev?: boolean;
  /** Seconds of warm-up before the battle; null = wait for `startBattle()`. */
  warmupSeconds?: number | null;
}

/** Bus over the island at the start of the battle. */
export const BUS = { height: 140, speed: 32 } as const;

/** How far back a shooter's view of others may be rewound (ms). */
export const MAX_LAG_COMP_MS = 350;
const HISTORY_SECONDS = 0.6;
const PICKAXE_PLAYER_DAMAGE = 20;

/**
 * The authoritative state of one match, with no networking: the Colyseus room feeds it
 * client messages and replicates what changes. Kept free of Colyseus so it can be
 * unit-tested and so bots drive exactly the same code as people.
 */
export class Match {
  readonly map: GameMap;
  readonly world: CollisionWorld;
  readonly build: BuildSystem;
  readonly resources: ResourceNodes;
  readonly storm: Storm;
  readonly players = new Map<string, MatchPlayer>();
  readonly pickups = new Map<number, Pickup>();
  readonly dev: boolean;
  readonly seed: number;
  phase: MatchPhase = 'warmup';
  /** Seconds since the match was created. */
  time = 0;
  /** When the battle started (match time), or -1. */
  battleStart = -1;
  /** Warm-up ends at this match time (null: started manually). */
  warmupEnd: number | null;
  winnerTeam: number | null = null;
  private teamsAtStart = 0;
  private nextNum = 1;
  private nextPickupId = 1;
  private stormTick = 0;
  private buildEvents: BuildEvent[] = [];
  private removedParts: number[] = [];
  private events: MatchEvent[] = [];
  private readonly rng: Rng;

  constructor(opts: MatchOptions = {}) {
    this.seed = opts.seed ?? Math.floor(Math.random() * 2 ** 31);
    this.map = createGameMap();
    this.world = { terrain: this.map.terrain, grid: this.map.grid };
    this.build = new BuildSystem(this.world, this.map.parts.length);
    this.resources = new ResourceNodes(this.map, this.map.grid);
    this.storm = new Storm(this.seed, (x, z) => this.map.terrain.heightAt(x, z) > WATER_LEVEL + 1 && !onSpawnIsland(x, z, 60));
    this.dev = opts.dev ?? false;
    this.warmupEnd = opts.warmupSeconds === null ? null : (opts.warmupSeconds ?? 20);
    this.rng = new Rng(this.seed ^ 0x9e3779b9);
    for (const s of generateLoot(this.map, this.seed)) this.addPickup(s.loot, s.x, s.y, s.z);
    for (const c of generateChests(this.map, this.seed)) this.chests.set(c.id, { ...c, open: false });
  }

  /** Loot chests: closed until someone opens one (E), then they spill loot. */
  readonly chests = new Map<number, ChestSpawn & { open: boolean }>();

  /** The nearest closed chest within reach. */
  chestNear(p: MatchPlayer): (ChestSpawn & { open: boolean }) | null {
    let best: (ChestSpawn & { open: boolean }) | null = null;
    let bestD = CHEST_RANGE;
    for (const c of this.chests.values()) {
      if (c.open || (c.landAt !== undefined && this.time < c.landAt)) continue;
      const d = Math.hypot(c.x - p.state.x, (c.y - p.state.y) * 0.6, c.z - p.state.z);
      if (d < bestD) { best = c; bestD = d; }
    }
    return best;
  }

  private openChest(p: MatchPlayer, c: ChestSpawn & { open: boolean }): void {
    c.open = true;
    // Spill the loot in front of the chest (toward the player), fanned out.
    const toP = Math.atan2(p.state.x - c.x, p.state.z - c.z);
    (c.supply ? rollSupply(this.rng) : rollChest(this.rng)).forEach((loot, i, all) => {
      const a = toP + (i - (all.length - 1) / 2) * 0.55;
      const x = c.x + Math.sin(a) * 1.1, z = c.z + Math.cos(a) * 1.1;
      this.addPickup(loot, x, c.y, z);
    });
    this.events.push({ type: 'chest', id: c.id, by: p.id });
  }

  // ------------------------------------------------------------------ players

  addPlayer(id: string, name: string, opts: { bot?: boolean; team?: number } = {}): MatchPlayer {
    // Spread arrivals around the spawn plaza so nobody spawns inside someone else.
    const n = this.players.size;
    const a = n * 2.39996;
    const r = 3 + Math.sqrt(n) * 3;
    // Everyone waits on the spawn island until the bus comes.
    const sp = findSafeSpot(SPAWN_ISLAND.x + Math.cos(a) * r, SPAWN_ISLAND.z + Math.sin(a) * r, this.world);
    const num = this.nextNum++;
    const p: MatchPlayer = {
      id, num, name, team: opts.team ?? num, state: createCharacter(sp.x, sp.y, sp.z), ack: 0, facing: 0, inBus: false,
      lastInput: EMPTY_INPUT, materials: emptyMaterials(), connected: true, isBot: !!opts.bot,
      queue: [], tokens: 0, nextPlaceAt: 0, nextSwingAt: 0,
      alive: true, health: MAX_HEALTH, shield: 0, slots: new Array(INVENTORY_SLOTS).fill(null),
      selected: -1, ammo: { light: 0, medium: 0, heavy: 0, shells: 0 }, nextFireAt: 0, reloadUntil: 0, useUntil: 0,
      eliminations: 0, damageDealt: 0, placement: 0, history: [], lastAttacker: null, swings: 0,
      downed: false, knockedBy: null, knockCause: 'storm', reviving: null, reviveEnd: 0,
    };
    // Joining after the drop: you watch (nobody gets into a battle late).
    if (this.phase !== 'warmup') {
      p.alive = false;
      p.placement = -1;
    }
    this.players.set(id, p);
    return p;
  }

  /** A player left for good. Mid-battle that counts as being eliminated. */
  removePlayer(id: string): void {
    const p = this.players.get(id);
    if (p && p.alive && this.phase === 'battle') this.eliminate(p, null, 'left');
    this.players.delete(id);
    this.checkVictory();
  }

  /** Queue input frames from a client (already parsed). Old or duplicate frames are ignored. */
  queueInputs(id: string, frames: InputFrame[]): void {
    const p = this.players.get(id);
    if (!p) return;
    for (const f of frames) {
      const newest = p.queue.length ? p.queue[p.queue.length - 1][0] : p.ack;
      if (f[0] <= newest) continue; // resent or out of order
      if (p.queue.length >= MAX_QUEUED_INPUTS) p.queue.shift(); // too far behind: drop the oldest
      p.queue.push(f);
    }
  }

  // ------------------------------------------------------------------ simulation

  /** One fixed server tick. */
  tick(dt = SIM_DT): void {
    this.time += dt;
    if (this.phase === 'warmup') this.stockWarmupRack();
    if (this.phase === 'warmup' && this.warmupEnd !== null && this.time >= this.warmupEnd && this.players.size > 0) this.startBattle(true);

    for (const p of this.players.values()) {
      if (!p.alive) {
        p.queue.length = 0;
        continue;
      }
      if (p.inBus) { this.rideBus(p); continue; }
      this.stepPlayer(p, dt);
      this.recordHistory(p);
      if (p.downed) {
        p.health -= DOWNED.bleedPerSecond * dt;
        if (p.health <= 0) this.eliminate(p, p.knockedBy, p.knockCause);
        continue;
      }
      this.autoPickup(p);
      this.finishTimers(p);
      this.updateRevive(p);
    }
    this.build.update(dt);
    for (const e of this.build.drainEvents()) this.buildEvents.push(e);
    for (const i of this.resources.drainRemoved()) this.removedParts.push(i);

    if (this.phase === 'battle') {
      this.supplyTick();
      this.stormTick += dt;
      if (this.stormTick >= 1) {
        this.stormTick -= 1;
        this.stormDamage();
      }
    }
  }

  private stepPlayer(p: MatchPlayer, dt: number): void {
    // Speed-hack guard: one simulation step per server tick on average, with a small
    // burst so frames that arrive together after network jitter still get used.
    p.tokens = Math.min(p.tokens + 1, INPUT_BURST);
    let stepped = false;
    while (p.queue.length && p.tokens >= 1) {
      const f = p.queue.shift()!;
      const input = p.downed ? downedInput(unpackInput(f)) : unpackInput(f);
      stepCharacter(p.state, input, dt, this.world);
      p.ack = f[0];
      p.facing = f[5];
      p.lastInput = input;
      p.tokens -= 1;
      stepped = true;
    }
    // Nothing arrived for a while (lag, tab in the background, disconnected): gravity and
    // friction still apply, so nobody can hang in the air by holding their inputs back.
    if (!stepped && p.tokens >= INPUT_BURST) {
      stepCharacter(p.state, { ...EMPTY_INPUT, yaw: p.lastInput.yaw, crouch: p.lastInput.crouch }, dt, this.world);
      p.tokens -= 1;
    }
    // Fell out of the world: put them back on land.
    if (p.state.y < -30) {
      const sp = findSafeSpot(p.state.x * 0.9, p.state.z * 0.9, this.world);
      p.state = createCharacter(sp.x, sp.y, sp.z);
    }
  }

  private recordHistory(p: MatchPlayer): void {
    const s = p.state;
    p.history.push({ t: this.time, x: s.x, y: s.y, z: s.z, crouch: s.crouching });
    const keep = Math.ceil(HISTORY_SECONDS / SIM_DT);
    if (p.history.length > keep) p.history.splice(0, p.history.length - keep);
  }

  private finishTimers(p: MatchPlayer): void {
    if (p.reloadUntil && this.time >= p.reloadUntil) {
      p.reloadUntil = 0;
      const st = p.slots[p.selected];
      if (st && isWeapon(st.id)) {
        const w = WEAPONS[st.id];
        const n = Math.min(w.magazine - st.mag, p.ammo[w.ammo]);
        st.mag += n;
        p.ammo[w.ammo] -= n;
      }
    }
    if (p.useUntil && this.time >= p.useUntil) {
      p.useUntil = 0;
      const st = p.slots[p.selected];
      if (st && isConsumable(st.id)) {
        const c = CONSUMABLES[st.id];
        if (c.heal) p.health = Math.max(p.health, Math.min(p.health + c.heal, c.healCap, MAX_HEALTH));
        if (c.shield) p.shield = Math.min(MAX_SHIELD, p.shield + c.shield);
        if (--st.count <= 0) {
          p.slots[p.selected] = null;
          p.selected = -1;
        }
      }
    }
  }

  // ------------------------------------------------------------------ battle flow

  /** End warm-up: everyone is placed around the island with nothing, the storm starts. */
  /** Start the fight. `bus`: everyone boards the bus (real matches); without it, players land straight on their drop spots (tests). */
  startBattle(bus = false): void {
    if (this.phase !== 'warmup') return;
    // Warm-up guns stay on the island: take away the rack and anything dropped there.
    for (const [id, pk] of this.pickups) if (onSpawnIsland(pk.x, pk.z, 25)) this.pickups.delete(id);
    this.rack.clear();
    this.phase = 'battle';
    this.battleStart = this.time;
    this.events.push({ type: 'phase', phase: 'battle' });
    // The bus: a straight line across the island through a random point near the middle.
    if (bus) {
    const ang = this.rng.next() * Math.PI * 2;
    const cx = this.rng.range(-120, 120), cz = this.rng.range(-120, 120);
    const L = PLAY_BOUNDS * 0.95;
    this.bus = { ax: cx - Math.cos(ang) * L, az: cz - Math.sin(ang) * L, bx: cx + Math.cos(ang) * L, bz: cz + Math.sin(ang) * L, y: BUS.height, start: this.time, duration: (2 * L) / BUS.speed };
    }
    // Teams drop together at spots spread over the island.
    const teams = new Map<number, MatchPlayer[]>();
    for (const p of this.players.values()) {
      if (!teams.has(p.team)) teams.set(p.team, []);
      teams.get(p.team)!.push(p);
    }
    this.teamsAtStart = teams.size;
    const spots = this.dropSpots(teams.size);
    let t = 0;
    for (const members of teams.values()) {
      const c = spots[t++];
      members.forEach((p, k) => {
        // Everyone boards the bus; `c` is where bots will aim to land.
        p.dropTarget = { x: c.x + (k % 2) * 2.5, z: c.z + Math.floor(k / 2) * 2.5 };
        if (bus) {
          const bp = this.busPos();
          p.state = createCharacter(bp.x, bp.y, bp.z);
          p.inBus = true;
        } else {
          const sp = findSafeSpot(p.dropTarget.x, p.dropTarget.z, this.world);
          p.state = createCharacter(sp.x, sp.y, sp.z);
        }
        p.queue.length = 0;
        p.alive = true;
        p.health = MAX_HEALTH;
        p.shield = 0;
        p.slots.fill(null);
        p.selected = -1;
        for (const a of AMMO_TYPES) p.ammo[a] = 0;
        p.materials = emptyMaterials();
        p.eliminations = 0;
        p.damageDealt = 0;
        p.placement = 0;
        p.history.length = 0;
        p.reloadUntil = p.useUntil = 0;
      });
    }
    this.checkVictory();
  }

  /** The bus right now (null before the battle and once it has flown off). */
  bus: { ax: number; az: number; bx: number; bz: number; y: number; start: number; duration: number } | null = null;

  /** 0..1 along the bus route (above 1: finished). */
  busProgress(): number {
    return this.bus ? (this.time - this.bus.start) / this.bus.duration : 2;
  }

  busPos(): { x: number; y: number; z: number } {
    const b = this.bus!;
    const t = Math.min(1, Math.max(0, this.busProgress()));
    return { x: b.ax + (b.bx - b.ax) * t, y: b.y, z: b.az + (b.bz - b.az) * t };
  }

  /** On the bus: ride along; Space (a jump input) or the end of the route drops you. */
  private rideBus(p: MatchPlayer): void {
    const wantsOut = p.queue.some((f) => (f[4] & 1) !== 0) || this.busProgress() >= 1;
    const last = p.queue[p.queue.length - 1];
    if (last) { p.ack = last[0]; p.facing = last[5]; }
    p.queue.length = 0;
    const bp = this.busPos();
    p.state.x = bp.x; p.state.y = bp.y; p.state.z = bp.z;
    p.state.vx = p.state.vy = p.state.vz = 0;
    p.state.mode = 'fall';
    if (wantsOut) this.jumpFromBus(p);
  }

  jumpFromBus(p: MatchPlayer): void {
    if (!p.inBus) return;
    const b = this.bus!;
    const bp = this.busPos();
    p.inBus = false;
    p.state = createCharacter(bp.x, bp.y - 3, bp.z);
    p.state.dive = 1;
    const len = Math.hypot(b.bx - b.ax, b.bz - b.az) || 1;
    p.state.vx = ((b.bx - b.ax) / len) * BUS.speed * 0.4;
    p.state.vz = ((b.bz - b.az) / len) * BUS.speed * 0.4;
    this.events.push({ type: 'jump', id: p.id });
  }

  /** Warm-up guns on the spawn island: one spot per weapon, topped up when taken. */
  private readonly rack = new Map<number, number>();
  private rackCheckAt = 0;

  private stockWarmupRack(): void {
    if (this.time < this.rackCheckAt) return;
    this.rackCheckAt = this.time + 3;
    const guns = Object.keys(WEAPONS) as WeaponId[];
    guns.forEach((w, i) => {
      const have = this.rack.get(i);
      if (have !== undefined && this.pickups.has(have)) return;
      const a = (i / guns.length) * Math.PI * 2;
      const x = SPAWN_ISLAND.x + Math.cos(a) * 14, z = SPAWN_ISLAND.z + Math.sin(a) * 14;
      const y = this.map.terrain.heightAt(x, z);
      this.rack.set(i, this.addPickup({ item: w, count: 1 }, x, y, z).id);
      const ammo = WEAPONS[w].ammo;
      this.addPickup({ ammo, count: AMMO_BOX[ammo] * 3 }, x + 0.7, y, z + 0.3);
    });
  }

  private dropSpots(n: number): { x: number; z: number }[] {
    const out: { x: number; z: number }[] = [];
    // Golden-angle spiral over the island, jittered: even coverage, no two teams on top of each other.
    const offset = this.rng.next() * Math.PI * 2;
    for (let i = 0, k = 0; out.length < n && k < n * 20; k++, i++) {
      const a = offset + i * 2.39996 + this.rng.range(-0.2, 0.2);
      const r = 330 * Math.sqrt((i + 0.5) / Math.max(n, 8)) + this.rng.range(-15, 15);
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      if (this.map.terrain.heightAt(x, z) < WATER_LEVEL + 1) continue;
      out.push({ x, z });
    }
    while (out.length < n) out.push({ x: this.map.spawn.x, z: this.map.spawn.z });
    return out;
  }

  /** Supply drops: the first 75 s into the battle, then every 70 s, up to six a match. */
  private nextSupply = 75;
  private supplies = 0;
  static readonly SUPPLY_FALL = 14;

  private supplyTick(): void {
    if (this.supplies >= 6 || this.time - this.battleStart < this.nextSupply) return;
    this.nextSupply += 70;
    // Somewhere on open land inside the next safe circle, so it is worth fighting for.
    const next = this.stormState().next;
    for (let tries = 0; tries < 60; tries++) {
      const a = this.rng.next() * Math.PI * 2, d = Math.sqrt(this.rng.next()) * next.r * 0.8;
      const x = next.x + Math.sin(a) * d, z = next.z + Math.cos(a) * d;
      const y = this.map.terrain.heightAt(x, z);
      if (y < WATER_LEVEL + 1 || onSpawnIsland(x, z, 60)) continue;
      if (this.map.grid.overlapsAny(aabb(x - 0.8, y + 0.05, z - 0.8, x + 0.8, y + 1.2, z + 0.8))) continue;
      const id = 100000 + this.supplies++;
      this.chests.set(id, { id, x, y, z, yaw: this.rng.next() * Math.PI * 2, open: false, supply: true, landAt: this.time + Match.SUPPLY_FALL });
      this.events.push({ type: 'supply', id });
      return;
    }
  }

  /** Storm right now (during warm-up: the first circle, not moving). */
  stormState(): StormState {
    return this.storm.at(this.phase === 'battle' ? this.time - this.battleStart : 0);
  }

  private stormDamage(): void {
    const st = this.stormState();
    for (const p of this.players.values()) {
      if (!p.alive || p.inBus || Math.hypot(p.state.x - st.current.x, p.state.z - st.current.z) <= st.current.r + STORM_GRACE) continue;
      // The storm ignores shields.
      p.health -= st.dps;
      this.events.push({ type: 'damage', target: p.id, attacker: null, amount: st.dps, head: false, shieldHit: false, x: p.state.x, y: p.state.y + 1, z: p.state.z });
      if (p.health <= 0) this.goDown(p, p.lastAttacker, 'storm');
    }
  }

  /** Health reached zero: knocked if a teammate is still standing, otherwise out. */
  private goDown(p: MatchPlayer, by: string | null, cause: Extract<MatchEvent, { type: 'elim' }>['cause']): void {
    if (p.downed) {
      this.eliminate(p, by ?? p.knockedBy, cause);
      return;
    }
    const mateUp = this.phase === 'battle' && [...this.players.values()].some((o) => o !== p && o.team === p.team && o.alive && !o.downed);
    if (!mateUp) {
      this.eliminate(p, by, cause);
      return;
    }
    p.downed = true;
    p.health = DOWNED.health;
    p.shield = 0;
    p.useUntil = p.reloadUntil = 0;
    p.reviving = null;
    p.knockedBy = by;
    p.knockCause = cause;
    this.events.push({ type: 'knock', victim: p.id, attacker: by, cause });
    this.wipeIfAllDown(p.team);
  }

  /** Nobody on the team is standing: everyone downed on it is out. */
  private wipeIfAllDown(team: number): void {
    const mates = [...this.players.values()].filter((o) => o.team === team && o.alive);
    if (!mates.length || mates.some((o) => !o.downed)) return;
    for (const o of mates) this.eliminate(o, o.knockedBy, o.knockCause);
  }

  /** Keep a revive going while the reviver stays close; finish it when time's up. */
  private updateRevive(p: MatchPlayer): void {
    if (!p.reviving) return;
    const t = this.players.get(p.reviving);
    const ok = t && t.alive && t.downed && t.team === p.team &&
      Math.hypot(t.state.x - p.state.x, t.state.y - p.state.y, t.state.z - p.state.z) <= DOWNED.keepRange;
    if (!ok) {
      p.reviving = null;
      return;
    }
    if (this.time >= p.reviveEnd) {
      p.reviving = null;
      t.downed = false;
      t.health = DOWNED.revivedHealth;
      t.knockedBy = null;
      this.events.push({ type: 'revive', target: t.id, by: p.id });
    }
  }

  /** Who is reviving this downed player, and how far along (0-1); null if nobody. */
  reviveProgress(id: string): number | null {
    for (const q of this.players.values()) {
      if (q.reviving === id) return Math.min(1, 1 - (q.reviveEnd - this.time) / DOWNED.reviveSeconds);
    }
    return null;
  }

  aliveTeams(): Set<number> {
    const teams = new Set<number>();
    for (const p of this.players.values()) if (p.alive) teams.add(p.team);
    return teams;
  }

  private checkVictory(): void {
    if (this.phase !== 'battle') return;
    const teams = this.aliveTeams();
    // A practice battle with one team never "wins" on its own; a real one ends at one team left.
    if (teams.size > 1 || (this.teamsAtStart < 2 && teams.size === 1)) return;
    this.phase = 'ended';
    this.winnerTeam = teams.size === 1 ? [...teams][0] : null;
    // The whole winning team places #1, including teammates who went down earlier.
    for (const p of this.players.values()) if (p.placement >= 0 && (p.alive || p.team === this.winnerTeam)) p.placement = 1;
    this.events.push({ type: 'phase', phase: 'ended' });
    this.events.push({ type: 'over', winnerTeam: this.winnerTeam });
  }

  private eliminate(p: MatchPlayer, killerId: string | null, cause: Extract<MatchEvent, { type: 'elim' }>['cause']): void {
    if (!p.alive) return;
    p.alive = false;
    p.downed = false;
    p.reviving = null;
    p.health = 0;
    p.shield = 0;
    p.useUntil = p.reloadUntil = 0;
    // Placement: teams still in, plus this one if nobody on it is left.
    const teamsLeft = this.aliveTeams();
    p.placement = teamsLeft.has(p.team) ? teamsLeft.size : teamsLeft.size + 1;
    // Team wiped: everyone on it shares the team's place.
    if (!teamsLeft.has(p.team)) {
      for (const o of this.players.values()) if (o.team === p.team && o.placement > 0) o.placement = p.placement;
    }
    const killer = killerId ? this.players.get(killerId) : undefined;
    if (killer && killer.team !== p.team) killer.eliminations++;
    this.events.push({ type: 'elim', victim: p.id, killer: killer && killer.id !== p.id ? killer.id : null, cause, placement: p.placement });
    this.dropInventory(p);
    this.wipeIfAllDown(p.team);
    this.checkVictory();
  }

  private dropInventory(p: MatchPlayer): void {
    const drops: LootKind[] = [];
    for (const st of p.slots) if (st) drops.push({ item: st.id, count: st.count });
    for (const a of AMMO_TYPES) if (p.ammo[a] > 0) drops.push({ ammo: a, count: p.ammo[a] });
    for (const m of BUILD_MATERIALS) if (p.materials[m] > 0) drops.push({ material: m, count: Math.min(p.materials[m], 100) });
    const s = p.state;
    drops.forEach((loot, i) => {
      const a = (i / Math.max(1, drops.length)) * Math.PI * 2;
      const x = s.x + Math.cos(a) * 1.1;
      const z = s.z + Math.sin(a) * 1.1;
      this.addPickup(loot, x, Math.max(s.y, this.map.terrain.heightAt(x, z)), z);
    });
    p.slots.fill(null);
    for (const a of AMMO_TYPES) p.ammo[a] = 0;
    p.materials = emptyMaterials();
  }

  // ------------------------------------------------------------------ loot

  addPickup(loot: LootKind, x: number, y: number, z: number): Pickup {
    const pk = { id: this.nextPickupId++, loot, x, y, z };
    this.pickups.set(pk.id, pk);
    this.events.push({ type: 'pickup', added: pk });
    return pk;
  }

  private removePickup(id: number): void {
    if (this.pickups.delete(id)) this.events.push({ type: 'pickup', removed: id });
  }

  /** Walking over ammo or materials picks them up; items need E. */
  private autoPickup(p: MatchPlayer): void {
    if (p.inBus) return;
    const s = p.state;
    for (const pk of this.pickups.values()) {
      if ('item' in pk.loot) continue;
      if (pk.owner === p.id && this.time < (pk.until ?? 0)) continue;
      if (Math.abs(pk.x - s.x) > 1.3 || Math.abs(pk.z - s.z) > 1.3 || Math.abs(pk.y - s.y) > 1.6) continue;
      let take = 0;
      if ('ammo' in pk.loot) {
        take = Math.min(AMMO_MAX[pk.loot.ammo] - p.ammo[pk.loot.ammo], pk.loot.count);
        if (take > 0) p.ammo[pk.loot.ammo] += take;
      } else {
        take = Math.min(BUILD.maxMaterial - p.materials[pk.loot.material], pk.loot.count);
        if (take > 0) p.materials[pk.loot.material] += take;
      }
      if (take <= 0) continue;
      pk.loot.count -= take;
      this.events.push({ type: 'pickup', removed: pk.id });
      if (pk.loot.count <= 0) this.pickups.delete(pk.id);
      else this.events.push({ type: 'pickup', added: pk }); // partly taken: new amount
    }
  }

  /** E: pick up the nearest item in reach. With a full inventory it swaps with what you hold. */
  requestInteract(id: string): string | null {
    const p = this.players.get(id);
    if (!p || !p.alive) return null;
    if (p.downed) return 'You are knocked';
    if (p.inBus) return 'Jump out of the bus first';
    const s = p.state;
    // A downed teammate close by comes before loot: start reviving them.
    const mate = this.downedMateNear(p);
    if (mate) {
      if (p.reviving !== mate.id) {
        p.reviving = mate.id;
        p.reviveEnd = this.time + DOWNED.reviveSeconds;
        p.useUntil = p.reloadUntil = 0;
      }
      return null;
    }
    const chest = this.chestNear(p);
    if (chest) {
      this.openChest(p, chest);
      return null;
    }
    let best: Pickup | null = null;
    let bestD = PICKUP_RANGE;
    for (const pk of this.pickups.values()) {
      if (!('item' in pk.loot)) continue;
      const d = Math.hypot(pk.x - s.x, (pk.y - s.y) * 0.6, pk.z - s.z);
      if (d < bestD) { best = pk; bestD = d; }
    }
    if (!best || !('item' in best.loot)) return 'Nothing to pick up';
    const loot = best.loot;
    // Stack consumables first.
    if (isConsumable(loot.item)) {
      const max = CONSUMABLES[loot.item].maxStack;
      for (const st of p.slots) {
        if (st && st.id === loot.item && st.count < max && loot.count > 0) {
          const take = Math.min(max - st.count, loot.count);
          st.count += take;
          loot.count -= take;
        }
      }
      if (loot.count <= 0) {
        this.removePickup(best.id);
        return null;
      }
    }
    let slot = p.slots.findIndex((st) => st === null);
    if (slot < 0) {
      if (p.selected < 0) return 'Inventory full';
      // Swap: what's in hand goes on the floor where the new item was.
      slot = p.selected;
      const old = p.slots[slot]!;
      this.addPickup({ item: old.id, count: old.count }, best.x, best.y, best.z);
      if (isWeapon(old.id) && old.mag > 0) {
        const a = WEAPONS[old.id].ammo;
        p.ammo[a] = Math.min(AMMO_MAX[a], p.ammo[a] + old.mag);
      }
    }
    const count = isWeapon(loot.item) ? 1 : Math.min(loot.count, CONSUMABLES[loot.item].maxStack);
    p.slots[slot] = { id: loot.item, count, mag: isWeapon(loot.item) ? WEAPONS[loot.item].magazine : 0 };
    loot.count -= count;
    this.removePickup(best.id);
    if (loot.count > 0) this.addPickup(loot, best.x, best.y, best.z);
    if (p.selected < 0) p.selected = slot;
    p.reloadUntil = p.useUntil = 0;
    return null;
  }

  /**
   * Drop an inventory slot, a whole ammo type or up to 30 of a material on the floor in
   * front of the player. A dropped gun's loaded rounds go back into the ammo pouch.
   */
  requestDrop(id: string, what: unknown): void {
    const p = this.players.get(id);
    if (!p || !p.alive || p.downed || p.inBus || this.phase === 'ended' || !what || typeof what !== 'object') return;
    const w = what as { slot?: unknown; ammo?: unknown; material?: unknown };
    let loot: LootKind | null = null;
    if (typeof w.slot === 'number' && Number.isInteger(w.slot) && w.slot >= 0 && w.slot < INVENTORY_SLOTS) {
      const st = p.slots[w.slot];
      if (!st) return;
      if (isWeapon(st.id) && st.mag > 0) {
        const a = WEAPONS[st.id].ammo;
        p.ammo[a] = Math.min(AMMO_MAX[a], p.ammo[a] + st.mag);
      }
      loot = { item: st.id, count: st.count };
      p.slots[w.slot] = null;
      if (p.selected === w.slot) {
        p.selected = -1;
        p.reloadUntil = p.useUntil = 0;
      }
    } else if (typeof w.ammo === 'string' && (AMMO_TYPES as readonly string[]).includes(w.ammo)) {
      const a = w.ammo as AmmoType;
      if (p.ammo[a] <= 0) return;
      loot = { ammo: a, count: p.ammo[a] };
      p.ammo[a] = 0;
    } else if (typeof w.material === 'string' && (BUILD_MATERIALS as readonly string[]).includes(w.material)) {
      const m = w.material as 'wood' | 'stone' | 'metal';
      const n = Math.min(30, p.materials[m]);
      if (n <= 0) return;
      loot = { material: m, count: n };
      p.materials[m] -= n;
    }
    if (!loot) return;
    const s = p.state;
    const yaw = p.facing;
    const x = s.x - Math.sin(yaw) * 1.1;
    const z = s.z - Math.cos(yaw) * 1.1;
    const pk = this.addPickup(loot, x, Math.max(s.y, this.map.terrain.heightAt(x, z)), z);
    pk.owner = p.id;
    pk.until = this.time + 4;
  }

  /**
   * Swap two inventory slots (drag to reorder). The held item stays in your hands: if it
   * moved, the selection follows it.
   */
  requestSwap(id: string, a: number, b: number): void {
    const p = this.players.get(id);
    const ok = (n: number) => Number.isInteger(n) && n >= 0 && n < INVENTORY_SLOTS;
    if (!p || !p.alive || p.inBus || !ok(a) || !ok(b) || a === b) return;
    [p.slots[a], p.slots[b]] = [p.slots[b], p.slots[a]];
    if (p.selected === a) p.selected = b;
    else if (p.selected === b) p.selected = a;
  }

  requestEquip(id: string, slot: number): void {
    const p = this.players.get(id);
    if (!p || !p.alive || p.downed || p.inBus || !Number.isInteger(slot) || slot < -1 || slot >= INVENTORY_SLOTS) return;
    if (slot >= 0 && !p.slots[slot]) return;
    if (p.selected !== slot) {
      p.selected = slot;
      p.reloadUntil = p.useUntil = 0;
      // Swapping costs a moment before the new weapon fires.
      p.nextFireAt = Math.max(p.nextFireAt, this.time + 0.25);
    }
  }

  requestReload(id: string): void {
    const p = this.players.get(id);
    if (!p || !p.alive || p.downed || p.inBus || p.reloadUntil) return;
    const st = p.slots[p.selected];
    if (!st || !isWeapon(st.id)) return;
    const w = WEAPONS[st.id];
    if (st.mag >= w.magazine || p.ammo[w.ammo] <= 0) return;
    p.useUntil = 0;
    p.reloadUntil = this.time + w.reloadTime;
  }

  // ------------------------------------------------------------------ combat

  /** Where a player's hitbox was at match time `t` (lag compensation). */
  private hitboxAt(p: MatchPlayer, t: number): AABB {
    const h = p.history;
    let x = p.state.x, y = p.state.y, z = p.state.z, crouch = p.state.crouching;
    if (h.length && t < this.time - 1e-6) {
      let i = h.length - 1;
      while (i > 0 && h[i].t > t) i--;
      const a = h[i];
      const b = h[i + 1];
      if (b && b.t > a.t && t > a.t) {
        const f = (t - a.t) / (b.t - a.t);
        x = a.x + (b.x - a.x) * f; y = a.y + (b.y - a.y) * f; z = a.z + (b.z - a.z) * f; crouch = b.crouch;
      } else {
        x = a.x; y = a.y; z = a.z; crouch = a.crouch;
      }
    }
    return characterBox(x, y, z, crouch ? PLAYER.crouchHeight : PLAYER.standHeight);
  }

  /** Nearest enemy-or-friend player hit along a ray (rewound to time t), excluding `skip`. */
  private rayPlayers(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number, skip: MatchPlayer, t: number) {
    let best: { p: MatchPlayer; d: number; box: AABB } | null = null;
    for (const q of this.players.values()) {
      if (q === skip || !q.alive) continue;
      const box = this.hitboxAt(q, t);
      const d = rayAabb(ox, oy, oz, dx, dy, dz, box, max);
      if (d >= 0 && (!best || d < best.d)) best = { p: q, d, box };
    }
    return best;
  }

  /**
   * Fire the held weapon, or use the held consumable. The server decides where every
   * pellet goes: first what the crosshair is on (camera ray), then a straight line from
   * the gun to that point, so you can't shoot "through" cover your camera sees past.
   */
  requestFire(id: string, aim: AimRay, lagMs = 0): HitReport | null {
    const p = this.players.get(id);
    if (!p || !p.alive || p.downed || p.inBus || this.time < p.nextFireAt) return null;
    p.reviving = null;
    const st = p.slots[p.selected];
    if (!st) return null;
    if (isConsumable(st.id)) {
      if (!p.useUntil) {
        const c = CONSUMABLES[st.id];
        const useful = (c.heal > 0 && p.health < Math.min(c.healCap, MAX_HEALTH)) || (c.shield > 0 && p.shield < MAX_SHIELD);
        if (useful) p.useUntil = this.time + c.useTime;
      }
      return null;
    }
    if (!isWeapon(st.id) || p.reloadUntil) return null;
    const w = WEAPONS[st.id];
    if (st.mag <= 0) {
      this.requestReload(id);
      return null;
    }
    const cam = { x: aim.ox, y: aim.oy, z: aim.oz };
    if (!aimOriginOk(p.state, cam)) return null;
    st.mag--;
    p.useUntil = 0;
    p.nextFireAt = this.time + w.interval * 0.95; // a little slack for network jitter
    const rewindT = this.time - Math.min(Math.max(lagMs, 0), MAX_LAG_COMP_MS) / 1000;

    // 1. What is the crosshair on?
    let aimDist = w.range;
    const wh = raycastWorld(this.world, cam.x, cam.y, cam.z, aim.dx, aim.dy, aim.dz, w.range);
    if (wh) aimDist = wh.distance;
    const ph = this.rayPlayers(cam.x, cam.y, cam.z, aim.dx, aim.dy, aim.dz, aimDist, p, rewindT);
    if (ph) aimDist = ph.d;
    const target = { x: cam.x + aim.dx * aimDist, y: cam.y + aim.dy * aimDist, z: cam.z + aim.dz * aimDist };

    // 2. Each pellet from the gun toward that point, with spread.
    const s = p.state;
    const muzzle = { x: s.x, y: s.y + (s.crouching ? 1.0 : 1.45), z: s.z };
    const ends: [number, number, number][] = [];
    let report: HitReport | null = null;
    const hits = new Map<MatchPlayer, { dmg: number; head: boolean; at: [number, number, number] }>();
    const moving = Math.hypot(s.vx, s.vz) > 1;
    const spread = w.spread * (s.crouching ? 0.6 : 1) * (moving ? 1.4 : 1) * (s.grounded ? 1 : 1.6);
    for (let k = 0; k < w.pellets; k++) {
      let dx = target.x - muzzle.x, dy = target.y - muzzle.y, dz = target.z - muzzle.z;
      const len = Math.hypot(dx, dy, dz) || 1;
      dx /= len; dy /= len; dz /= len;
      if (spread > 0) {
        // A random direction in a cone around (dx, dy, dz): two axes perpendicular to it.
        let ux = -dz, uy = 0, uz = dx;
        let ul = Math.hypot(ux, uz);
        if (ul < 1e-3) { ux = 1; uz = 0; ul = 1; }
        ux /= ul; uz /= ul;
        const vx = dy * uz - dz * uy, vy = dz * ux - dx * uz, vz = dx * uy - dy * ux;
        const a = this.rng.next() * Math.PI * 2;
        const r = Math.sqrt(this.rng.next()) * Math.tan(spread);
        dx += (Math.cos(a) * ux + Math.sin(a) * vx) * r;
        dy += (Math.cos(a) * uy + Math.sin(a) * vy) * r;
        dz += (Math.cos(a) * uz + Math.sin(a) * vz) * r;
        const l2 = Math.hypot(dx, dy, dz);
        dx /= l2; dy /= l2; dz /= l2;
      }
      const wHit = raycastWorld(this.world, muzzle.x, muzzle.y, muzzle.z, dx, dy, dz, w.range);
      const pHit = this.rayPlayers(muzzle.x, muzzle.y, muzzle.z, dx, dy, dz, wHit ? wHit.distance : w.range, p, rewindT);
      const dist = pHit ? pHit.d : wHit ? wHit.distance : w.range;
      const end: [number, number, number] = [muzzle.x + dx * dist, muzzle.y + dy * dist, muzzle.z + dz * dist];
      ends.push(end);
      const falloff = dist <= w.falloffStart
        ? 1
        : Math.max(w.falloffMin, 1 - ((1 - w.falloffMin) * (dist - w.falloffStart)) / Math.max(1, w.range - w.falloffStart));
      if (pHit) {
        if (pHit.p.team === p.team) continue; // no friendly fire
        const head = end[1] > pHit.box.maxY - 0.32;
        const h = hits.get(pHit.p) ?? { dmg: 0, head: false, at: end };
        h.dmg += w.damage * falloff * (head ? w.headMultiplier : 1);
        h.head ||= head;
        hits.set(pHit.p, h);
      } else if (wHit && wHit.type === 'box') {
        const piece = this.build.pieceAtBox(wHit.boxIndex);
        if (piece) {
          this.build.damage(piece.id, w.damage * w.structureMultiplier * falloff);
          report = { kind: 'piece', health: Math.max(0, piece.health), max: piece.maxHealth, material: piece.material, building: piece.progress < 1 };
        }
      }
    }
    this.events.push({ type: 'shot', shooter: p.id, weapon: st.id, from: [muzzle.x, muzzle.y, muzzle.z], to: ends });
    for (const [q, h] of hits) {
      const dmg = Math.round(h.dmg);
      report = { kind: 'player', health: dmg, max: h.head ? 1 : 0, building: q.shield > 0 };
      this.applyDamage(q, p, dmg, h.head, st.id, h.at);
    }
    // An empty magazine reloads automatically.
    if (st.mag <= 0 && p.ammo[w.ammo] > 0) p.reloadUntil = this.time + w.reloadTime;
    return report;
  }

  private applyDamage(q: MatchPlayer, attacker: MatchPlayer | null, amount: number, head: boolean, cause: WeaponId | 'pickaxe', at: [number, number, number]): void {
    if (!q.alive || amount <= 0 || q.inBus) return;
    // Warm-up on the spawn island: guns work, but nobody gets hurt.
    if (this.phase === 'warmup') return;
    if (attacker && attacker.team === q.team && attacker !== q) return;
    q.reviving = null; // getting shot stops you reviving
    const shieldHit = q.shield > 0;
    const toShield = Math.min(q.shield, amount);
    q.shield -= toShield;
    q.health -= amount - toShield;
    q.useUntil = 0; // taking damage interrupts healing
    if (attacker) {
      attacker.damageDealt += amount;
      q.lastAttacker = attacker.id;
    }
    this.events.push({ type: 'damage', target: q.id, attacker: attacker?.id ?? null, amount, head, shieldHit, x: at[0], y: at[1], z: at[2] });
    if (q.health <= 0) this.goDown(q, attacker?.id ?? null, cause);
  }

  // ------------------------------------------------------------------ building & harvesting

  /** Validate and place a piece for a player. Returns an error text or null. */
  requestBuild(id: string, req: BuildRequest): string | null {
    const p = this.players.get(id);
    if (!p) return 'Not in match';
    if (!p.alive) return 'You are out';
    if (p.downed) return 'You are knocked';
    if (p.inBus) return 'Jump out of the bus first';
    p.reviving = null;
    if (this.time < p.nextPlaceAt) return 'Too fast';
    const s = p.state;
    const result = this.build.place(req.spec, req.material, {
      owner: p.num,
      eye: { x: s.x, y: s.y + PLAYER.eyeHeight, z: s.z },
      materials: p.materials,
      bodies: this.bodies(),
    });
    if (typeof result === 'string') return PLACE_ERROR_TEXT[result];
    p.nextPlaceAt = this.time + BUILD.placeInterval * 0.9;
    p.useUntil = 0;
    // Anyone standing where a ramp/floor appeared is lifted on top of it.
    for (const q of this.players.values()) {
      if (!q.alive) continue;
      const lift = this.build.liftFor(result, q.state.x, q.state.y, q.state.z);
      if (lift !== null) {
        q.state.y = lift;
        q.state.vy = Math.max(0, q.state.vy);
        q.state.grounded = true;
      }
    }
    return null;
  }

  /** A pickaxe swing along the player's aim ray: players, structures, then the map. */
  requestSwing(id: string, aim: AimRay): HitReport | null {
    const p = this.players.get(id);
    if (!p || !p.alive || p.downed || p.inBus || this.time < p.nextSwingAt) return null;
    p.reviving = null;
    p.nextSwingAt = this.time + PICKAXE.interval * 0.9;
    p.swings++;
    p.useUntil = 0;
    const cam = { x: aim.ox, y: aim.oy, z: aim.oz };
    if (!aimOriginOk(p.state, cam)) return null;
    const s = p.state;
    const chestY = s.y + (s.crouching ? 0.8 : 1.2);
    const victim = this.rayPlayers(s.x, chestY, s.z, aim.dx, aim.dy, aim.dz, PICKAXE.range, p, this.time);
    if (victim && victim.p.team !== p.team) {
      const wall = raycastWorld(this.world, s.x, chestY, s.z, aim.dx, aim.dy, aim.dz, PICKAXE.range);
      if (!wall || wall.distance > victim.d) {
        this.applyDamage(victim.p, p, PICKAXE_PLAYER_DAMAGE, false, 'pickaxe', [s.x + aim.dx * victim.d, chestY, s.z + aim.dz * victim.d]);
        return { kind: 'player', health: PICKAXE_PLAYER_DAMAGE, max: 0 };
      }
    }
    const box = pickaxeTarget(this.world, s, cam, { x: aim.dx, y: aim.dy, z: aim.dz });
    if (box < 0) return null;
    const piece = this.build.pieceAtBox(box);
    if (piece) {
      this.build.damage(piece.id, PICKAXE.damage);
      return { kind: 'piece', health: Math.max(0, piece.health), max: piece.maxHealth, material: piece.material, building: piece.progress < 1 };
    }
    const r = this.resources.hit(box, PICKAXE.damage, p.materials);
    if (!r) return null;
    return { kind: 'node', material: r.material, gained: r.gained };
  }

  // ------------------------------------------------------------------ dev helpers

  /** Test helpers, only when the match was created with `dev`. */
  devCommand(id: string, cmd: unknown): void {
    const p = this.players.get(id);
    if (!this.dev || !p || !cmd || typeof cmd !== 'object') return;
    const c = cmd as { op?: string; x?: number; z?: number; amount?: number };
    if (c.op === 'fill') for (const m of BUILD_MATERIALS) p.materials[m] = BUILD.maxMaterial;
    if (c.op === 'respawn' || (c.op === 'teleport' && Number.isFinite(c.x) && Number.isFinite(c.z))) {
      const sp = findSafeSpot(c.op === 'respawn' ? this.map.spawn.x : c.x!, c.op === 'respawn' ? this.map.spawn.z : c.z!, this.world);
      p.state = createCharacter(sp.x, sp.y, sp.z);
      p.inBus = false;
      p.history.length = 0;
    }
    if (c.op === 'arm') {
      // A full loadout for testing.
      const kit: ItemStack[] = [
        { id: 'ar', count: 1, mag: WEAPONS.ar.magazine }, { id: 'shotgun', count: 1, mag: WEAPONS.shotgun.magazine },
        { id: 'smg', count: 1, mag: WEAPONS.smg.magazine }, { id: 'sniper', count: 1, mag: 1 }, { id: 'shield_big', count: 2, mag: 0 },
      ];
      kit.forEach((k, i) => { p.slots[i] = k; });
      for (const a of AMMO_TYPES) p.ammo[a] = AMMO_MAX[a];
      p.selected = 0;
    }
    if (c.op === 'start') this.startBattle(true);
    // Test helper: take damage (to try being knocked).
    if (c.op === 'hurt') this.applyDamage(p, null, Number(c.amount) || 50, false, 'ar', [p.state.x, p.state.y + 1, p.state.z]);
    // Test helper: knock out every other team (each credited to the caller), ending the match.
    if (c.op === 'win' && this.phase === 'battle') {
      for (const q of [...this.players.values()]) if (q.alive && q.team !== p.team) this.eliminate(q, p.id, 'ar');
    }
  }

  /** The nearest knocked teammate within reviving range. */
  downedMateNear(p: MatchPlayer): MatchPlayer | null {
    let best: MatchPlayer | null = null;
    let bestD: number = DOWNED.reviveRange;
    for (const o of this.players.values()) {
      if (o === p || !o.alive || !o.downed || o.team !== p.team) continue;
      const d = Math.hypot(o.state.x - p.state.x, o.state.y - p.state.y, o.state.z - p.state.z);
      if (d < bestD) { best = o; bestD = d; }
    }
    return best;
  }

  bodies(): AABB[] {
    const out: AABB[] = [];
    for (const q of this.players.values()) {
      if (!q.alive) continue;
      out.push(characterBox(q.state.x, q.state.y, q.state.z, q.state.crouching ? PLAYER.crouchHeight : PLAYER.standHeight));
    }
    return out;
  }

  /** Box around a point (bots, tests). */
  static around(x: number, y: number, z: number, r: number): AABB {
    return aabb(x - r, y - r, z - r, x + r, y + r, z + r);
  }

  // ------------------------------------------------------------------ replication

  drainBuildEvents(): BuildEvent[] {
    for (const ev of this.build.drainEvents()) this.buildEvents.push(ev);
    const e = this.buildEvents;
    this.buildEvents = [];
    return e;
  }

  drainRemovedParts(): number[] {
    for (const i of this.resources.drainRemoved()) this.removedParts.push(i);
    const r = this.removedParts;
    this.removedParts = [];
    return r;
  }

  drainEvents(): MatchEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }
}

/** Is (x, z) on the spawn island (with `margin` metres of sea around it)? */
export function onSpawnIsland(x: number, z: number, margin = 0): boolean {
  return Math.hypot(x - SPAWN_ISLAND.x, z - SPAWN_ISLAND.z) < SPAWN_ISLAND.r + margin;
}
