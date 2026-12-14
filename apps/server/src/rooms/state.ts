import { schema, t, type SchemaType } from '@colyseus/schema';

/**
 * What every client sees, replicated by Colyseus as binary deltas ~20 times a second.
 * Kept small: a player's own velocity, materials and input acks go only to that player
 * as a direct message (see IslandRoom), not into shared state.
 */
export const PlayerState = schema({
  name: t.string(),
  x: t.float32(),
  y: t.float32(),
  z: t.float32(),
  facing: t.float32(),
  mode: t.string(),
  crouch: t.boolean(),
  connected: t.boolean().default(true),
  bot: t.boolean().default(false),
  team: t.uint16(),
  alive: t.boolean().default(true),
  health: t.uint8(),
  shield: t.uint8(),
  /** What's in hand: 'pickaxe' or an item id (drives the model's held weapon). */
  held: t.string().default('pickaxe'),
  /** Random default character (see shared cosmetics/look.ts). */
  look: t.string().default('m.0.0.0.0'),
  /** Pickaxe swings, mod 256: a change means play the swing. */
  swings: t.uint8().default(0),
  /** Emote clip and a counter (mod 256): a change means start that emote. */
  emote: t.string().default('dance'),
  emotes: t.uint8().default(0),
  /** Knocked down (team modes), and how far a teammate's revive has got (0-100). */
  downed: t.boolean().default(false),
  revive: t.uint8().default(0),
  /** Riding the bus (hidden; the bus is drawn instead). */
  bus: t.boolean().default(false),
}, 'PlayerState');
export type PlayerState = SchemaType<typeof PlayerState>;

export const PieceState = schema({
  type: t.string(),
  i: t.int16(),
  j: t.int16(),
  k: t.int16(),
  dir: t.uint8(),
  material: t.string(),
  owner: t.uint16(),
  health: t.uint16(),
  /** 0..100 while building. */
  progress: t.uint8(),
}, 'PieceState');
export type PieceState = SchemaType<typeof PieceState>;

export const PickupState = schema({
  /** 'item' | 'ammo' | 'material' */
  kind: t.string(),
  what: t.string(),
  count: t.uint16(),
  x: t.float32(),
  y: t.float32(),
  z: t.float32(),
}, 'PickupState');
export type PickupState = SchemaType<typeof PickupState>;

export const ChestState = schema({
  x: t.float32(),
  y: t.float32(),
  z: t.float32(),
  yaw: t.float32(),
  open: t.boolean().default(false),
  /** Supply drop, and seconds it still had to fall when it appeared. */
  supply: t.boolean().default(false),
  fall: t.float32().default(0),
}, 'ChestState');
export type ChestState = SchemaType<typeof ChestState>;

export const StormStateSchema = schema({
  cx: t.float32(), cz: t.float32(), r: t.float32(),
  nx: t.float32(), nz: t.float32(), nr: t.float32(),
  phase: t.uint8(),
  /** 'wait' | 'shrink' | 'done' */
  stage: t.string(),
  /** Seconds until the stage changes (rounded; clients count down between updates). */
  remaining: t.uint16(),
  dps: t.uint8(),
}, 'StormState');

/** The bus route and how far along it is (t 0..1, above 1 = gone). */
export const BusState = schema({
  ax: t.float32(), az: t.float32(), bx: t.float32(), bz: t.float32(), y: t.float32(),
  t: t.float32().default(2),
}, 'BusState');

export const IslandState = schema({
  /** 'warmup' | 'battle' | 'ended' */
  phase: t.string().default('warmup'),
  /** Warm-up: seconds until the battle starts (0 = waiting for players). */
  startsIn: t.uint16(),
  mode: t.string().default('solo'),
  alive: t.uint8(),
  storm: t.ref(StormStateSchema),
  bus: t.ref(BusState),
  pickups: t.map(PickupState),
  chests: t.map(ChestState),
  players: t.map(PlayerState),
  pieces: t.map(PieceState),
  /** Map parts (trees, rocks, walls of houses...) that have been harvested away. */
  removed: t.array('uint32'),
}, 'IslandState');
export type IslandState = SchemaType<typeof IslandState>;
