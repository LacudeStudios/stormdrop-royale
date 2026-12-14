import { PLAY_BOUNDS, PLAYER } from '../constants.ts';
import { overlaps, type AABB } from '../math/aabb.ts';
import type { CollisionWorld } from '../physics/character.ts';
import {
  BUILD, MATERIAL_STATS, WALL_SKIRT_MAX, boundsOf, centreOf, conflictKeys, expand, pieceColliders, slotKey,
  type BuildMaterial, type PieceSpec,
} from './pieces.ts';

export type Materials = Record<BuildMaterial, number>;

export function emptyMaterials(): Materials {
  return { wood: 0, stone: 0, metal: 0 };
}

export interface Piece {
  readonly id: number;
  readonly spec: PieceSpec;
  readonly material: BuildMaterial;
  readonly owner: number;
  health: number;
  readonly maxHealth: number;
  /** 0..1 while the piece is still building. */
  progress: number;
  /** Touches the terrain or the static map directly. */
  readonly grounded: boolean;
  readonly bounds: AABB;
  readonly colliders: AABB[];
  /** Filler under a wall standing on lower ground (also one of `colliders`). */
  readonly skirt: AABB | null;
  /** Indices of this piece's boxes in the shared collision grid. */
  readonly boxes: number[];
  readonly neighbours: Set<number>;
}

export type PlaceError =
  | 'occupied' | 'too-far' | 'blocked' | 'buried' | 'unsupported' | 'no-materials' | 'out-of-bounds';

export const PLACE_ERROR_TEXT: Record<PlaceError, string> = {
  'occupied': 'Something is already built here',
  'too-far': 'Too far away',
  'blocked': 'Blocked',
  'buried': 'Underground',
  'unsupported': 'Needs support',
  'no-materials': 'Not enough materials',
  'out-of-bounds': 'Outside the play area',
};

export type BuildEvent =
  | { type: 'placed'; piece: Piece }
  | { type: 'removed'; id: number; reason: 'destroyed' | 'collapsed' }
  | { type: 'damaged'; id: number; health: number };

export interface PlaceContext {
  owner: number;
  /** Builder's eye position (reach is measured from here). */
  eye: { x: number; y: number; z: number };
  materials: Materials;
  /** Bodies of every character that a new piece must not trap. */
  bodies: AABB[];
  /** Storm/safe-zone check (Stage 4); everything inside PLAY_BOUNDS is allowed if omitted. */
  inPlayArea?: (x: number, z: number) => boolean;
}

const scratch: number[] = [];

/** Shrink a box by up to `m` per side without turning thin boxes inside out. */
function shrink(b: AABB, m: number): AABB {
  const mx = Math.min(m, (b.maxX - b.minX) / 2 - 0.01);
  const my = Math.min(m, (b.maxY - b.minY) / 2 - 0.01);
  const mz = Math.min(m, (b.maxZ - b.minZ) / 2 - 0.01);
  return { minX: b.minX + mx, minY: b.minY + my, minZ: b.minZ + mz, maxX: b.maxX - mx, maxY: b.maxY - my, maxZ: b.maxZ - mz };
}

/**
 * Authoritative state of every player-built piece. Pure game logic with no rendering:
 * the client runs it locally in Stage 2, and the server runs the same code from
 * Stage 3 on, sending `BuildEvent`s to clients.
 *
 * Structural support works like the big games: a piece must touch the ground or
 * another piece when placed, and when a piece is destroyed any group of pieces left
 * with no path to the ground collapses.
 */
export class BuildSystem {
  readonly pieces = new Map<number, Piece>();
  private readonly slots = new Map<string, number>();
  private readonly byBox = new Map<number, number>();
  private events: BuildEvent[] = [];
  private nextId = 1;

  /** `staticCount`: grid boxes below this index belong to the map, the rest are structures. */
  constructor(private readonly world: CollisionWorld, private readonly staticCount: number) {}

  /** Why `spec` can't be placed right now, or null if it can. */
  check(spec: PieceSpec, material: BuildMaterial, ctx: PlaceContext): PlaceError | null {
    for (const key of conflictKeys(spec)) if (this.slots.has(key)) return 'occupied';
    const colliders = pieceColliders(spec);
    const bounds = boundsOf(colliders);
    const c = centreOf(bounds);
    if (Math.abs(c.x) > PLAY_BOUNDS || Math.abs(c.z) > PLAY_BOUNDS) return 'out-of-bounds';
    if (ctx.inPlayArea && !ctx.inPlayArea(c.x, c.z)) return 'out-of-bounds';
    if (Math.hypot(c.x - ctx.eye.x, c.y - ctx.eye.y, c.z - ctx.eye.z) > BUILD.reach) return 'too-far';
    if (ctx.materials[material] < BUILD.cost) return 'no-materials';

    const { min, max } = this.terrainRange(bounds);
    if (bounds.maxY < min - 0.05) return 'buried';

    // Map geometry (buildings, rocks, trees) blocks building through it.
    for (const box of colliders) {
      const shrunk = shrink(box, 0.15);
      for (const idx of this.world.grid.query(shrunk, scratch)) {
        if (idx < this.staticCount && overlaps(shrunk, this.world.grid.boxes[idx])) return 'blocked';
      }
      // Don't trap players. Allowed: anything they can stand on top of (under their feet,
      // or a ramp/floor they get lifted onto) and anything above crouch height (they crouch).
      for (const body of ctx.bodies) {
        if (!overlaps(shrink(box, 0.02), body)) continue;
        if (box.maxY - body.minY <= PLAYER.stepHeight) continue;
        if (box.minY >= body.minY + PLAYER.crouchHeight + 0.02) continue;
        if (spec.type === 'ramp' || spec.type === 'floor') continue;
        return 'blocked';
      }
    }

    const grounded = bounds.minY <= max + this.groundTolerance(spec) || this.touchesStatic(bounds);
    if (!grounded && this.findNeighbours(bounds).size === 0) return 'unsupported';
    return null;
  }

  /**
   * Where a character standing at (x, y, z) should be lifted to so it isn't inside a newly
   * placed ramp/floor (the top of the highest piece box under its footprint), or null.
   */
  liftFor(piece: Piece, x: number, y: number, z: number): number | null {
    if (piece.spec.type !== 'ramp' && piece.spec.type !== 'floor') return null;
    const r = PLAYER.radius;
    let top = -Infinity;
    for (const c of piece.colliders) {
      if (c.minX < x + r && c.maxX > x - r && c.minZ < z + r && c.maxZ > z - r && c.maxY > y && c.minY < y + PLAYER.standHeight) {
        top = Math.max(top, c.maxY);
      }
    }
    return top > y ? top : null;
  }

  /** Validate and build. Deducts materials from `ctx.materials` on success. */
  place(spec: PieceSpec, material: BuildMaterial, ctx: PlaceContext): Piece | PlaceError {
    const err = this.check(spec, material, ctx);
    if (err) return err;
    ctx.materials[material] -= BUILD.cost;
    return this.insert(this.nextId++, spec, material, ctx.owner, MATERIAL_STATS[material].startHealth, 0);
  }

  /**
   * Add a piece without any checks. The server uses it through `place`; clients use it to
   * mirror pieces the server has already validated (same id, same colliders).
   */
  insert(id: number, spec: PieceSpec, material: BuildMaterial, owner: number, health: number, progress: number): Piece {
    const existing = this.pieces.get(id);
    if (existing) return existing;
    const colliders = pieceColliders(spec);
    const bounds = boundsOf(colliders);
    const stats = MATERIAL_STATS[material];
    const terrain = this.terrainRange(bounds);
    const grounded = bounds.minY <= terrain.max + this.groundTolerance(spec) || this.touchesStatic(bounds);
    // A wall standing above sloping ground gets a solid base down to the ground.
    let skirt: AABB | null = null;
    if (spec.type === 'wall' && grounded && bounds.minY > terrain.min + 0.05) {
      skirt = { ...bounds, minY: terrain.min - 0.1, maxY: bounds.minY };
      colliders.push(skirt);
    }
    const neighbours = this.findNeighbours(bounds);
    const piece: Piece = {
      id,
      spec: { ...spec },
      material,
      owner,
      health,
      maxHealth: stats.maxHealth,
      progress,
      grounded,
      bounds,
      colliders,
      skirt,
      boxes: colliders.map((b) => this.world.grid.add(b)),
      neighbours,
    };
    this.nextId = Math.max(this.nextId, id + 1);
    for (const box of piece.boxes) this.byBox.set(box, piece.id);
    this.slots.set(slotKey(spec), piece.id);
    for (const n of neighbours) this.pieces.get(n)?.neighbours.add(piece.id);
    this.pieces.set(piece.id, piece);
    this.events.push({ type: 'placed', piece });
    return piece;
  }

  /** Mirror an authoritative health value (clients). A drop shows as damage. */
  setHealth(id: number, health: number, progress: number): void {
    const p = this.pieces.get(id);
    if (!p) return;
    const dropped = health < p.health - 1;
    p.health = health;
    p.progress = Math.max(p.progress, progress);
    if (dropped) this.events.push({ type: 'damaged', id, health });
  }

  /** Mirror an authoritative removal (clients; the server already worked out collapses). */
  removeById(id: number, reason: 'destroyed' | 'collapsed'): void {
    const p = this.pieces.get(id);
    if (p) this.removePiece(p, reason);
  }

  /** Grow the health of pieces that are still being built. */
  update(dt: number): void {
    for (const p of this.pieces.values()) {
      if (p.progress >= 1) continue;
      const stats = MATERIAL_STATS[p.material];
      const f = Math.min(dt / stats.buildTime, 1 - p.progress);
      p.progress += f;
      p.health = Math.min(p.maxHealth, p.health + (stats.maxHealth - stats.startHealth) * f);
    }
  }

  /** Damage a piece. Returns true if it was destroyed (pieces it held up collapse too). */
  damage(id: number, amount: number): boolean {
    const p = this.pieces.get(id);
    if (!p || amount <= 0) return false;
    p.health -= amount;
    if (p.health > 0) {
      this.events.push({ type: 'damaged', id, health: p.health });
      return false;
    }
    this.removePiece(p, 'destroyed');
    this.collapseUnsupported(p.neighbours);
    return true;
  }

  pieceAtBox(boxIndex: number): Piece | undefined {
    const id = this.byBox.get(boxIndex);
    return id === undefined ? undefined : this.pieces.get(id);
  }

  pieceInSlot(key: string): Piece | undefined {
    const id = this.slots.get(key);
    return id === undefined ? undefined : this.pieces.get(id);
  }

  /** Events since the last call (for rendering now, network replication later). */
  drainEvents(): BuildEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  private removePiece(p: Piece, reason: 'destroyed' | 'collapsed'): void {
    for (const box of p.boxes) {
      this.world.grid.remove(box);
      this.byBox.delete(box);
    }
    this.slots.delete(slotKey(p.spec));
    for (const n of p.neighbours) this.pieces.get(n)?.neighbours.delete(p.id);
    this.pieces.delete(p.id);
    this.events.push({ type: 'removed', id: p.id, reason });
  }

  /** Remove every group of pieces (reachable from `start`) that has no path to the ground. */
  private collapseUnsupported(start: Iterable<number>): void {
    const seen = new Set<number>();
    for (const s of start) {
      if (seen.has(s) || !this.pieces.has(s)) continue;
      const group: Piece[] = [];
      let grounded = false;
      const stack = [s];
      seen.add(s);
      while (stack.length) {
        const p = this.pieces.get(stack.pop()!)!;
        group.push(p);
        if (p.grounded) grounded = true;
        for (const n of p.neighbours) {
          if (!seen.has(n) && this.pieces.has(n)) {
            seen.add(n);
            stack.push(n);
          }
        }
      }
      if (!grounded) for (const p of group) this.removePiece(p, 'collapsed');
    }
  }

  private findNeighbours(bounds: AABB): Set<number> {
    const out = new Set<number>();
    const area = expand(bounds, 0.12);
    for (const idx of this.world.grid.query(area, scratch)) {
      if (idx < this.staticCount) continue;
      const id = this.byBox.get(idx);
      if (id === undefined || out.has(id)) continue;
      const other = this.pieces.get(id);
      if (other && overlaps(area, expand(other.bounds, 0.12))) out.add(id);
    }
    return out;
  }

  private touchesStatic(bounds: AABB): boolean {
    const area = expand(bounds, 0.1);
    for (const idx of this.world.grid.query(area, scratch)) {
      if (idx < this.staticCount && overlaps(area, this.world.grid.boxes[idx])) return true;
    }
    return false;
  }

  private groundTolerance(spec: PieceSpec): number {
    return spec.type === 'wall' ? WALL_SKIRT_MAX : 0.3;
  }

  /** Lowest and highest terrain under a box (corners and centre). */
  private terrainRange(b: AABB): { min: number; max: number } {
    const t = this.world.terrain;
    const xs = [b.minX + 0.05, (b.minX + b.maxX) / 2, b.maxX - 0.05];
    const zs = [b.minZ + 0.05, (b.minZ + b.maxZ) / 2, b.maxZ - 0.05];
    let min = Infinity;
    let max = -Infinity;
    for (const x of xs) for (const z of zs) {
      const h = t.heightAt(x, z);
      if (h < min) min = h;
      if (h > max) max = h;
    }
    return { min, max };
  }
}
