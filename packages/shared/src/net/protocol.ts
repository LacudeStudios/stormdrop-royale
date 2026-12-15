/**
 * Client <-> server message formats and limits. Everything arriving from a client is
 * untrusted: the parse functions here turn raw payloads into well-formed values or null.
 */
import { BUILD_MATERIALS, type BuildMaterial, type PieceSpec, type PieceType } from '../building/pieces.ts';
import type { MoveInput } from '../physics/character.ts';

export const DEFAULT_SERVER_PORT = 2567;
export const ROOM_NAME = 'island';
export const QUEUE_ROOM = 'queue';
export const MAX_PLAYERS = 50;
/** How often the server sends state to clients. */
export const PATCH_MS = 50;
/** How long a dropped player's character waits for them to come back. */
export const RECONNECT_SECONDS = 30;
/** Remote characters are drawn this far in the past so there are always two snapshots to blend. */
export const INTERP_DELAY_MS = 110;
/** Most input frames the server keeps queued for one player (~0.5 s). */
export const MAX_QUEUED_INPUTS = 30;
/** A player may run this many frames ahead of real time (network jitter allowance). */
export const INPUT_BURST = 8;

export const MSG = {
  input: 'in',
  build: 'b',
  swing: 's',
  self: 'me',
  hit: 'hit',
  ping: 'png',
  pong: 'pog',
  dev: 'dev',
  fire: 'f',
  reload: 'r',
  equip: 'eq',
  interact: 'use',
  shot: 'shot',
  feed: 'feed',
  over: 'over',
  /** Matchmaking queue status / seat. */
  queue: 'q',
  cancel: 'cancel',
  /** XP, Bolts and unlocks for this player when the match ends. */
  rewards: 'rw',
  /** Play your equipped emote (the server picks the clip from your account). */
  emote: 'emo',
  /** Drop something from the inventory: { slot } | { ammo } | { material }. */
  drop: 'drop',
  /** Swap two inventory slots: [a, b]. */
  swap: 'swap',
} as const;

/** One fixed simulation tick of input. Flags bit 0 jump, 1 sprint, 2 crouch. */
export type InputFrame = [seq: number, forward: number, right: number, yaw: number, flags: number, facing: number];

export function packInput(seq: number, i: MoveInput, facing: number): InputFrame {
  const flags = (i.jump ? 1 : 0) | (i.sprint ? 2 : 0) | (i.crouch ? 4 : 0);
  return [seq, round3(i.forward), round3(i.right), round3(i.yaw), flags, round3(facing)];
}

export function unpackInput(f: InputFrame): MoveInput {
  return { forward: f[1], right: f[2], yaw: f[3], jump: (f[4] & 1) !== 0, sprint: (f[4] & 2) !== 0, crouch: (f[4] & 4) !== 0 };
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function parseInputFrames(raw: unknown): InputFrame[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_QUEUED_INPUTS) return null;
  const out: InputFrame[] = [];
  for (const f of raw) {
    if (!Array.isArray(f) || f.length !== 6 || !f.every(num)) return null;
    const seq = Math.floor(f[0]);
    if (seq < 0 || seq > 2 ** 31) return null;
    out.push([seq, clamp(f[1], -1, 1), clamp(f[2], -1, 1), f[3] % (Math.PI * 64), Math.floor(f[4]) & 7, f[5] % (Math.PI * 64)]);
  }
  return out;
}

const PIECE_TYPES: PieceType[] = ['wall', 'floor', 'ramp', 'roof'];

export interface BuildRequest { spec: PieceSpec; material: BuildMaterial }

export function parseBuildRequest(raw: unknown): BuildRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const { i, j, k, dir } = r;
  if (!PIECE_TYPES.includes(r.type as PieceType) || !BUILD_MATERIALS.includes(r.material as BuildMaterial)) return null;
  if (![i, j, k, dir].every((v) => num(v) && Number.isInteger(v) && Math.abs(v as number) < 1000)) return null;
  if ((dir as number) < 0 || (dir as number) > 3) return null;
  return { spec: { type: r.type as PieceType, i: i as number, j: j as number, k: k as number, dir: dir as 0 | 1 | 2 | 3 }, material: r.material as BuildMaterial };
}

export interface AimRay { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number }

/** A camera ray: origin plus a direction that is normalised here. */
export function parseAim(raw: unknown): AimRay | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const v = [r.ox, r.oy, r.oz, r.dx, r.dy, r.dz];
  if (!v.every(num)) return null;
  const [ox, oy, oz, dx, dy, dz] = v as number[];
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-6) return null;
  return { ox, oy, oz, dx: dx / len, dy: dy / len, dz: dz / len };
}

/** What a player's own client is told about itself, ~20 times a second. */
export interface SelfUpdate {
  ack: number;
  s: [x: number, y: number, z: number, vx: number, vy: number, vz: number, airTime: number, flags: number];
  mat: [wood: number, stone: number, metal: number];
  hp: [health: number, shield: number];
  /** Inventory slots: [item id, count, rounds in magazine] or null. */
  inv: ([id: string, count: number, mag: number] | null)[];
  /** Selected slot, -1 = pickaxe. */
  sel: number;
  ammo: [light: number, medium: number, heavy: number, shells: number];
  /** Seconds left reloading / using a consumable (0 = not). */
  reload: number;
  use: number;
  alive: boolean;
  elims: number;
  /** Finishing place once out (0 while still in). */
  place: number;
}

export interface HitReport {
  /** 'player': health = damage dealt, max = 1 for a headshot, building = hit a shield. */
  kind: 'piece' | 'node' | 'player';
  health?: number;
  max?: number;
  material?: BuildMaterial;
  building?: boolean;
  gained?: number;
}
