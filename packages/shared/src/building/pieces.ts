import { aabb, type AABB } from '../math/aabb.ts';

/**
 * Player-built structures live on a global grid: square cells BUILD.cell metres wide
 * and levels BUILD.level metres tall. A piece is identified by its type and grid slot,
 * which is all the network needs to send (no meshes or positions).
 */
export const BUILD = {
  cell: 4,
  level: 3.2,
  floorThickness: 0.2,
  wallThickness: 0.24,
  /** Ramps are collided as this many thin treads, each low enough to step up. */
  rampSteps: 8,
  rampTreadThickness: 0.3,
  /** Roofs are low pyramids collided as stacked, shrinking layers. */
  roofLayers: 4,
  roofHeight: 1.6,
  /** Max distance from the player's eye to a piece's centre. */
  reach: 8.5,
  /** Materials used per piece. */
  cost: 10,
  /** Most of each material a player can carry. */
  maxMaterial: 500,
  /** Fastest a player may place pieces (seconds between placements). */
  placeInterval: 0.08,
} as const;

export type BuildMaterial = 'wood' | 'stone' | 'metal';
export const BUILD_MATERIALS: readonly BuildMaterial[] = ['wood', 'stone', 'metal'];

/** Wood is quick but weak, metal slow but tough. Health grows from start to max while building. */
export const MATERIAL_STATS: Record<BuildMaterial, { maxHealth: number; startHealth: number; buildTime: number }> = {
  wood: { maxHealth: 150, startHealth: 20, buildTime: 2.5 },
  stone: { maxHealth: 300, startHealth: 30, buildTime: 5 },
  metal: { maxHealth: 500, startHealth: 40, buildTime: 8 },
};

export type PieceType = 'wall' | 'floor' | 'ramp' | 'roof';
export const PIECE_TYPES: readonly PieceType[] = ['wall', 'floor', 'ramp', 'roof'];

/**
 * Grid slot of a piece.
 * - floor / roof: cell (i, j) at level k (the piece's base height is k * level).
 * - wall: dir 0 runs along X on the line z = j * cell; dir 1 runs along Z on x = i * cell.
 * - ramp: cell (i, j, k); dir is the direction it rises towards (0 -Z, 1 +X, 2 +Z, 3 -X).
 */
export interface PieceSpec {
  type: PieceType;
  i: number;
  j: number;
  k: number;
  dir: number;
}

/** Unit step for a ramp/look direction index (0 -Z, 1 +X, 2 +Z, 3 -X). */
export const DIRS: readonly [number, number][] = [[0, -1], [1, 0], [0, 1], [-1, 0]];

export function slotKey(s: PieceSpec): string {
  switch (s.type) {
    case 'wall': return `w:${s.i}:${s.j}:${s.k}:${s.dir & 1}`;
    case 'floor': return `f:${s.i}:${s.j}:${s.k}`;
    case 'ramp': return `p:${s.i}:${s.j}:${s.k}`;
    case 'roof': return `r:${s.i}:${s.j}:${s.k}`;
  }
}

/**
 * Slots that must be empty for this piece. A ramp and a roof would occupy the same
 * space in a cell, so each blocks the other; floors and walls only need their own slot.
 */
export function conflictKeys(s: PieceSpec): string[] {
  const own = slotKey(s);
  if (s.type === 'ramp') return [own, `r:${s.i}:${s.j}:${s.k}`];
  if (s.type === 'roof') return [own, `p:${s.i}:${s.j}:${s.k}`];
  return [own];
}

/** How far a wall may start above the ground; the gap is filled with a base ("skirt"). */
export const WALL_SKIRT_MAX = 1.65;

/** Solid boxes that make up a piece, in world space. */
export function pieceColliders(s: PieceSpec): AABB[] {
  const C = BUILD.cell;
  const H = BUILD.level;
  const x0 = s.i * C;
  const z0 = s.j * C;
  const y0 = s.k * H;
  switch (s.type) {
    case 'floor':
      return [aabb(x0, y0 - BUILD.floorThickness, z0, x0 + C, y0, z0 + C)];
    case 'wall': {
      const t = BUILD.wallThickness / 2;
      return (s.dir & 1) === 0
        ? [aabb(x0, y0, z0 - t, x0 + C, y0 + H, z0 + t)]
        : [aabb(x0 - t, y0, z0, x0 + t, y0 + H, z0 + C)];
    }
    case 'ramp': {
      const n = BUILD.rampSteps;
      const d = C / n;
      const out: AABB[] = [];
      for (let q = 0; q < n; q++) {
        const top = y0 + ((q + 1) * H) / n;
        const bot = top - BUILD.rampTreadThickness;
        // Distance range of this tread from the ramp's low edge.
        const a = q * d;
        const b = (q + 1) * d;
        switch (s.dir & 3) {
          case 0: out.push(aabb(x0, bot, z0 + C - b, x0 + C, top, z0 + C - a)); break;
          case 1: out.push(aabb(x0 + a, bot, z0, x0 + b, top, z0 + C)); break;
          case 2: out.push(aabb(x0, bot, z0 + a, x0 + C, top, z0 + b)); break;
          default: out.push(aabb(x0 + C - b, bot, z0, x0 + C - a, top, z0 + C)); break;
        }
      }
      return out;
    }
    case 'roof': {
      const n = BUILD.roofLayers;
      const step = BUILD.roofHeight / n;
      const out: AABB[] = [];
      for (let l = 0; l < n; l++) {
        const inset = (l * C) / (2 * n);
        out.push(aabb(x0 + inset, y0 + l * step, z0 + inset, x0 + C - inset, y0 + (l + 1) * step, z0 + C - inset));
      }
      return out;
    }
  }
}

export function boundsOf(boxes: AABB[]): AABB {
  const b = { ...boxes[0] };
  for (let i = 1; i < boxes.length; i++) {
    const c = boxes[i];
    b.minX = Math.min(b.minX, c.minX); b.minY = Math.min(b.minY, c.minY); b.minZ = Math.min(b.minZ, c.minZ);
    b.maxX = Math.max(b.maxX, c.maxX); b.maxY = Math.max(b.maxY, c.maxY); b.maxZ = Math.max(b.maxZ, c.maxZ);
  }
  return b;
}

export function expand(b: AABB, m: number): AABB {
  return aabb(b.minX - m, b.minY - m, b.minZ - m, b.maxX + m, b.maxY + m, b.maxZ + m);
}

export function centreOf(b: AABB): { x: number; y: number; z: number } {
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, z: (b.minZ + b.maxZ) / 2 };
}

/** Quantise a yaw (0 faces -Z, positive turns towards -X) to the nearest grid direction. */
export function yawToDir(yaw: number): number {
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  if (Math.abs(fx) > Math.abs(fz)) return fx > 0 ? 1 : 3;
  return fz > 0 ? 2 : 0;
}

/**
 * Pick the slot a player is aiming at, the way big battle royale games do it:
 * walls go on the edge of your own cell that you face, floors and ramps into the
 * cell in front of you, roofs over your head. Looking up raises the piece a level;
 * looking steeply down puts floors under your own feet. `rot` turns ramps by quarter turns.
 */
export function chooseBuildTarget(
  type: PieceType,
  feet: { x: number; y: number; z: number },
  yaw: number,
  pitch: number,
  rot = 0,
  playerRadius = 0.38,
  /** Terrain height, so floors aimed at a slope don't end up fully underground. */
  groundAt?: (x: number, z: number) => number,
  /** Is a slot already built? Lets ramps/floors go inside a box you've walled in. */
  hasPiece?: (key: string) => boolean,
): PieceSpec {
  const C = BUILD.cell;
  const H = BUILD.level;
  const d = yawToDir(yaw);
  const [dx, dz] = DIRS[d];
  const pi = Math.floor(feet.x / C);
  const pj = Math.floor(feet.z / C);
  // pk (walls, roofs, floors ahead): the level whose base is at most 1.6 m above the feet, so
  // a wall always stands at least 1.6 m above you; on lower ground it gets a filled base
  // (see BuildSystem), and a roof lower than your head makes you crouch.
  // rk (ramps, floors at your feet): the level at or below the feet, so the first step is reachable.
  const pk = Math.floor((feet.y + 1.6) / H);
  const rk = Math.floor((feet.y + 0.05) / H);
  // Is the edge of our own cell that we face already walled (we're inside a box)?
  const facingWall = (k: number) => {
    if (!hasPiece) return false;
    const i = pi + (d === 1 ? 1 : 0);
    const j = pj + (d === 2 ? 1 : 0);
    return hasPiece(slotKey({ type: 'wall', i, j, k, dir: d === 0 || d === 2 ? 0 : 1 }));
  };
  const up = pitch > 0.5 ? 1 : 0;

  switch (type) {
    case 'wall': {
      // Edge of the current cell in the facing direction; if we're pressed right
      // up against it the wall would hit us, so use the next edge out.
      let i = pi + (d === 1 ? 1 : 0);
      let j = pj + (d === 2 ? 1 : 0);
      const edge = d === 0 || d === 2 ? j * C : i * C;
      const pos = d === 0 || d === 2 ? feet.z : feet.x;
      if (Math.abs(pos - edge) < playerRadius + 0.2) { i += dx; j += dz; }
      return { type, i, j, k: pk + up, dir: d === 0 || d === 2 ? 0 : 1 };
    }
    case 'floor': {
      const own = pitch < -0.75 || (up === 0 && facingWall(pk));
      const i = own ? pi : pi + dx;
      const j = own ? pj : pj + dz;
      let k = pitch < -0.75 ? rk : (own ? rk : pk) + up;
      // A floor whose top would be under the ground goes one level up instead.
      if (groundAt && k * H < groundAt((i + 0.5) * C, (j + 0.5) * C) - 0.3) k++;
      return { type, i, j, k, dir: 0 };
    }
    case 'ramp': {
      // Inside a box (or in front of our own wall) the ramp goes in our own cell.
      const own = facingWall(rk + up) || facingWall(pk + up);
      return { type, i: own ? pi : pi + dx, j: own ? pj : pj + dz, k: rk + up, dir: (d + rot) & 3 };
    }
    case 'roof':
      return { type, i: pi, j: pj, k: pk + 1 + up, dir: 0 };
  }
}
