import { aabb } from '../math/aabb.ts';
import { hashString, Rng } from '../math/rng.ts';
import type { MapLocation } from './locations.ts';
import type { StaticPart } from './parts.ts';
import type { Terrain } from './terrain.ts';

export const FLOOR_HEIGHT = 3.2;
const WALL = 0.3;
const SLAB = 0.25;
const DOOR_W = 1.7;
const DOOR_H = 2.5;
const WIN_W = 1.4;
const WIN_Y0 = 1.0;
const WIN_Y1 = 2.2;
const STEPS = 11;
const STEP_RUN = 0.33;
const STAIR_W = 1.4;
const STAIR_HOLE_W = 1.9;

/** 0 = north (-Z), 1 = east (+X), 2 = south (+Z), 3 = west (-X). */
export type Side = 0 | 1 | 2 | 3;

/** Exterior wall finish. Purely visual; the client maps it to a texture set. */
export type WallSurface = 'plaster' | 'brick' | 'wood_siding' | 'metal_siding' | 'concrete';

const SURFACES: Record<MapLocation['kind'], [WallSurface, number][]> = {
  town: [['plaster', 0.6], ['brick', 0.4]],
  village: [['wood_siding', 0.7], ['plaster', 0.3]],
  docks: [['metal_siding', 0.5], ['brick', 0.5]],
  farm: [['wood_siding', 0.6], ['plaster', 0.4]],
  lookout: [['concrete', 1]],
  cove: [['plaster', 1]],
  industrial: [['metal_siding', 0.6], ['concrete', 0.4]],
};

/** A door or window hole in a building wall, in world space. */
export interface BuildingOpening {
  kind: 'door' | 'window';
  side: Side;
  floor: number;
  /** Centre of the opening at the wall's mid-thickness, bottom edge height. */
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
}

export interface BuildingDef {
  id: string;
  locationId: string;
  /** Centre of the footprint. */
  x: number;
  z: number;
  /** Size along X and Z. */
  w: number;
  d: number;
  floors: number;
  doorSide: Side;
  /** Floor level of the ground storey. */
  baseY: number;
  wallColor: number;
  roofColor: number;
  wallSurface: WallSurface;
}

interface Opening {
  /** Centre along the wall's length axis (world coordinate). */
  c: number;
  width: number;
  y0: number;
  y1: number;
}

/** Deterministically lay out the buildings for one named location. */
export function layoutBuildings(loc: MapLocation, terrain: Terrain, seed: number): BuildingDef[] {
  const rng = new Rng(seed ^ hashString(loc.id));
  const out: BuildingDef[] = [];
  const margin = 5;
  let attempts = 0;
  while (out.length < loc.buildings && attempts < 400) {
    attempts++;
    const w = Math.round(rng.range(loc.size[0], loc.size[1]));
    const d = Math.round(rng.range(loc.size[0], loc.size[1]));
    const ang = rng.next() * Math.PI * 2;
    const dist = out.length === 0 ? rng.range(0, loc.radius * 0.25) : rng.range(0, loc.radius - Math.max(w, d) * 0.6);
    const x = Math.round(loc.x + Math.cos(ang) * dist);
    const z = Math.round(loc.z + Math.sin(ang) * dist);
    const clash = out.some(
      (b) => Math.abs(b.x - x) < (b.w + w) / 2 + margin && Math.abs(b.z - z) < (b.d + d) / 2 + margin,
    );
    if (clash) continue;
    // Face the door roughly toward the location centre so streets feel coherent.
    const toCx = loc.x - x;
    const toCz = loc.z - z;
    let doorSide: Side;
    if (Math.abs(toCx) > Math.abs(toCz)) doorSide = toCx > 0 ? 1 : 3;
    else doorSide = toCz > 0 ? 2 : 0;
    if (Math.abs(toCx) < 2 && Math.abs(toCz) < 2) doorSide = rng.int(0, 3) as Side;

    let baseY = -Infinity;
    for (const [px, pz] of corners(x, z, w, d)) baseY = Math.max(baseY, terrain.heightAt(px, pz));
    baseY = Math.round((baseY + 0.15) * 20) / 20;

    out.push({
      id: `${loc.id}-${out.length}`,
      locationId: loc.id,
      x, z, w, d,
      floors: rng.int(loc.floors[0], loc.floors[1]),
      doorSide,
      baseY,
      wallColor: rng.pick(loc.wallColors),
      roofColor: rng.pick(loc.roofColors),
      // Hash-based (not drawn from rng) so adding it never shifts the layout.
      wallSurface: pickSurface(loc.kind, `${loc.id}-${out.length}`, seed),
    });
  }
  return out;
}

function pickSurface(kind: MapLocation['kind'], id: string, seed: number): WallSurface {
  const r = new Rng(seed ^ hashString(`surface:${id}`)).next();
  let acc = 0;
  for (const [s, w] of SURFACES[kind]) {
    acc += w;
    if (r < acc) return s;
  }
  return SURFACES[kind][0][0];
}

function corners(x: number, z: number, w: number, d: number): [number, number][] {
  const hw = w / 2;
  const hd = d / 2;
  return [[x - hw, z - hd], [x + hw, z - hd], [x - hw, z + hd], [x + hw, z + hd], [x, z], [x - hw, z], [x + hw, z], [x, z - hd], [x, z + hd]];
}

/**
 * Turn a building description into solid boxes: foundation, walls with a door
 * and windows, interior stairs, upper floor slabs (with a stairwell hole) and a roof.
 * Interiors are fully walkable.
 */
export function buildingParts(b: BuildingDef, terrain: Terrain): StaticPart[] {
  const parts: StaticPart[] = [];
  const x0 = b.x - b.w / 2;
  const x1 = b.x + b.w / 2;
  const z0 = b.z - b.d / 2;
  const z1 = b.z + b.d / 2;

  let minGround = Infinity;
  for (const [px, pz] of corners(b.x, b.z, b.w, b.d)) minGround = Math.min(minGround, terrain.heightAt(px, pz));
  parts.push({ kind: 'foundation', color: 0x8d8d8d, box: aabb(x0 - 0.25, minGround - 1.5, z0 - 0.25, x1 + 0.25, b.baseY, z1 + 0.25) });

  // Ground-floor stairs hug the west wall (east if the door is on the west).
  // Each storey alternates sides so a flight never sits above the one below it.
  const firstWest = b.doorSide !== 3;
  const sz0 = z0 + WALL + 0.6;
  const sz1 = sz0 + STEPS * STEP_RUN;

  for (let f = 0; f < b.floors; f++) {
    const stairsWest = f % 2 === 0 ? firstWest : !firstWest;
    const hx0 = stairsWest ? x0 + WALL : x1 - WALL - STAIR_HOLE_W;
    const hx1 = hx0 + STAIR_HOLE_W;
    const sx0 = stairsWest ? x0 + WALL : x1 - WALL - STAIR_W;
    const sx1 = sx0 + STAIR_W;
    const fy = b.baseY + f * FLOOR_HEIGHT;
    const top = fy + FLOOR_HEIGHT;
    const opening = (side: Side, along0: number, along1: number) => openingFor(b, f, side, along0, along1);
    // North and south walls span the full width; east and west fit between them.
    wallWithOpening(parts, 'x', x0, x1, z0, z0 + WALL, fy, top, opening(0, x0, x1), b.wallColor);
    wallWithOpening(parts, 'x', x0, x1, z1 - WALL, z1, fy, top, opening(2, x0, x1), b.wallColor);
    wallWithOpening(parts, 'z', z0 + WALL, z1 - WALL, x0, x0 + WALL, fy, top, opening(3, z0 + WALL, z1 - WALL), b.wallColor);
    wallWithOpening(parts, 'z', z0 + WALL, z1 - WALL, x1 - WALL, x1, fy, top, opening(1, z0 + WALL, z1 - WALL), b.wallColor);

    if (f < b.floors - 1) {
      const rise = FLOOR_HEIGHT / STEPS;
      for (let i = 0; i < STEPS; i++) {
        parts.push({
          kind: 'stair',
          color: 0xb08968,
          box: aabb(sx0, fy, sz0 + i * STEP_RUN, sx1, fy + (i + 1) * rise, sz0 + (i + 1) * STEP_RUN),
        });
      }
      // Upper floor slab with a hole over the stairs.
      const ix0 = x0 + WALL;
      const ix1 = x1 - WALL;
      const iz0 = z0 + WALL;
      const iz1 = z1 - WALL;
      for (const r of rectMinusHole(ix0, iz0, ix1, iz1, hx0, sz0 - 0.2, hx1, sz1)) {
        parts.push({ kind: 'floor', color: 0xd9c5a0, box: aabb(r[0], top - SLAB, r[1], r[2], top, r[3]) });
      }
    }
  }
  // Windows are glazed: a thin pane in the middle of the wall blocks movement (and the camera).
  for (const o of buildingOpenings(b)) {
    if (o.kind !== 'window') continue;
    const hw = o.width / 2;
    const t = 0.03;
    const box = o.side === 0 || o.side === 2
      ? aabb(o.x - hw, o.y, o.z - t, o.x + hw, o.y + o.height, o.z + t)
      : aabb(o.x - t, o.y, o.z - hw, o.x + t, o.y + o.height, o.z + hw);
    parts.push({ kind: 'glass', color: 0x9fb8c0, box });
  }

  const roofY = b.baseY + b.floors * FLOOR_HEIGHT;
  parts.push({ kind: 'roof', color: b.roofColor, box: aabb(x0 - 0.45, roofY, z0 - 0.45, x1 + 0.45, roofY + 0.4, z1 + 0.45) });

  return parts;
}

/** The single door or window (if any) in one storey's wall. Shared by collision and rendering. */
function openingFor(b: BuildingDef, floor: number, side: Side, along0: number, along1: number): Opening | null {
  const len = along1 - along0;
  const c = (along0 + along1) / 2;
  if (floor === 0 && side === b.doorSide) return { c, width: DOOR_W, y0: 0, y1: DOOR_H };
  if (len >= 6) return { c, width: WIN_W, y0: WIN_Y0, y1: WIN_Y1 };
  return null;
}

/** Wall extents for each side: [along0, along1, wall-centre coordinate on the other axis]. */
function wallSpans(b: BuildingDef): Record<Side, [number, number, number]> {
  const x0 = b.x - b.w / 2;
  const x1 = b.x + b.w / 2;
  const z0 = b.z - b.d / 2;
  const z1 = b.z + b.d / 2;
  return {
    0: [x0, x1, z0 + WALL / 2],
    2: [x0, x1, z1 - WALL / 2],
    3: [z0 + WALL, z1 - WALL, x0 + WALL / 2],
    1: [z0 + WALL, z1 - WALL, x1 - WALL / 2],
  };
}

/** Every door and window of a building, for placing frames and glass. */
export function buildingOpenings(b: BuildingDef): BuildingOpening[] {
  const out: BuildingOpening[] = [];
  const spans = wallSpans(b);
  for (let f = 0; f < b.floors; f++) {
    for (const side of [0, 1, 2, 3] as Side[]) {
      const [a0, a1, across] = spans[side];
      const op = openingFor(b, f, side, a0, a1);
      if (!op) continue;
      const alongX = side === 0 || side === 2;
      out.push({
        kind: op.y0 === 0 ? 'door' : 'window',
        side,
        floor: f,
        x: alongX ? op.c : across,
        z: alongX ? across : op.c,
        y: b.baseY + f * FLOOR_HEIGHT + op.y0,
        width: op.width,
        height: op.y1 - op.y0,
      });
    }
  }
  return out;
}

function wallWithOpening(
  parts: StaticPart[], axis: 'x' | 'z', a0: number, a1: number, b0: number, b1: number,
  y0: number, y1: number, op: Opening | null, color: number,
): void {
  const push = (pa0: number, pa1: number, py0: number, py1: number) => {
    if (pa1 - pa0 < 0.01 || py1 - py0 < 0.01) return;
    parts.push({
      kind: 'wall',
      color,
      box: axis === 'x' ? aabb(pa0, py0, b0, pa1, py1, b1) : aabb(b0, py0, pa0, b1, py1, pa1),
    });
  };
  if (!op) {
    push(a0, a1, y0, y1);
    return;
  }
  const o0 = op.c - op.width / 2;
  const o1 = op.c + op.width / 2;
  push(a0, o0, y0, y1);
  push(o1, a1, y0, y1);
  push(o0, o1, y0, y0 + op.y0);
  push(o0, o1, y0 + op.y1, y1);
}

/** Split a rectangle into up to four rectangles that exclude a hole. Returns [minX, minZ, maxX, maxZ][]. */
function rectMinusHole(
  x0: number, z0: number, x1: number, z1: number,
  hx0: number, hz0: number, hx1: number, hz1: number,
): [number, number, number, number][] {
  hx0 = Math.max(hx0, x0); hx1 = Math.min(hx1, x1);
  hz0 = Math.max(hz0, z0); hz1 = Math.min(hz1, z1);
  const out: [number, number, number, number][] = [];
  if (hz0 > z0) out.push([x0, z0, x1, hz0]);
  if (hz1 < z1) out.push([x0, hz1, x1, z1]);
  if (hx0 > x0) out.push([x0, hz0, hx0, hz1]);
  if (hx1 < x1) out.push([hx1, hz0, x1, hz1]);
  return out.filter((r) => r[2] - r[0] > 0.01 && r[3] - r[1] > 0.01);
}
