import { WATER_LEVEL } from '../constants.ts';
import { aabb } from '../math/aabb.ts';
import { Noise2D } from '../math/noise.ts';
import { Rng } from '../math/rng.ts';
import type { BuildingDef } from './buildings.ts';
import { LOCATIONS } from './locations.ts';
import type { StaticPart } from './parts.ts';
import type { Terrain } from './terrain.ts';

export interface TreeDef {
  x: number;
  y: number;
  z: number;
  scale: number;
  /** 0 = pine, 1 = round leafy tree. */
  variant: 0 | 1;
  rotY: number;
}

export interface RockDef {
  x: number;
  y: number;
  z: number;
  scale: number;
  rotY: number;
}

export interface CrateDef {
  x: number;
  y: number;
  z: number;
  size: number;
}

function insideBuilding(x: number, z: number, buildings: BuildingDef[], pad: number): boolean {
  for (const b of buildings) {
    if (Math.abs(x - b.x) < b.w / 2 + pad && Math.abs(z - b.z) < b.d / 2 + pad) return true;
  }
  return false;
}

function nearLocation(x: number, z: number, pad: number): boolean {
  for (const l of LOCATIONS) {
    if (Math.hypot(x - l.x, z - l.z) < l.radius + pad) return true;
  }
  return false;
}

/** Forests are denser where a low-frequency noise field is high, and around Pinecrest Hollow. */
export function scatterTrees(terrain: Terrain, seed: number, buildings: BuildingDef[]): TreeDef[] {
  const rng = new Rng(seed ^ 0x7ee5);
  const forest = new Noise2D(seed ^ 0xf0f0);
  const pine = LOCATIONS.find((l) => l.id === 'pinecrest')!;
  const trees: TreeDef[] = [];
  for (let i = 0; i < 9000 && trees.length < 1100; i++) {
    const x = rng.range(-420, 420);
    const z = rng.range(-420, 420);
    const y = terrain.heightAt(x, z);
    if (y < WATER_LEVEL + 1.6 || terrain.slopeAt(x, z) > 0.9) continue;
    const pineDist = Math.hypot(x - pine.x, z - pine.z);
    let density = forest.fbm(x * 0.008, z * 0.008, 2) * 0.9 + 0.1;
    if (pineDist < 140) density += 0.6 * (1 - pineDist / 140);
    if (rng.next() > density) continue;
    if (insideBuilding(x, z, buildings, 3)) continue;
    // Keep town centres mostly open, with the odd tree.
    if (nearLocation(x, z, -8) && rng.next() < 0.85) continue;
    const variant: 0 | 1 = pineDist < 160 || y > 26 ? 0 : rng.next() < 0.55 ? 1 : 0;
    trees.push({ x, y, z, scale: rng.range(0.8, 1.35), variant, rotY: rng.next() * Math.PI * 2 });
  }
  return trees;
}

export function scatterRocks(terrain: Terrain, seed: number, buildings: BuildingDef[]): RockDef[] {
  const rng = new Rng(seed ^ 0x40c4);
  const rocks: RockDef[] = [];
  for (let i = 0; i < 3000 && rocks.length < 170; i++) {
    const x = rng.range(-430, 430);
    const z = rng.range(-430, 430);
    const y = terrain.heightAt(x, z);
    if (y < WATER_LEVEL - 1) continue;
    if (insideBuilding(x, z, buildings, 3) || nearLocation(x, z, -5)) continue;
    rocks.push({ x, y, z, scale: rng.range(0.7, 2.2), rotY: rng.next() * Math.PI * 2 });
  }
  return rocks;
}

/** A few crates around each building: cover now, loot containers later. */
export function scatterCrates(terrain: Terrain, seed: number, buildings: BuildingDef[]): CrateDef[] {
  const rng = new Rng(seed ^ 0xc7a7e);
  const crates: CrateDef[] = [];
  for (const b of buildings) {
    const n = rng.int(0, 2);
    for (let i = 0; i < n; i++) {
      const side = rng.int(0, 3);
      const off = rng.range(-0.35, 0.35);
      const gap = 1.6;
      let x = b.x;
      let z = b.z;
      if (side === 0) { z = b.z - b.d / 2 - gap; x = b.x + off * b.w; }
      if (side === 2) { z = b.z + b.d / 2 + gap; x = b.x + off * b.w; }
      if (side === 1) { x = b.x + b.w / 2 + gap; z = b.z + off * b.d; }
      if (side === 3) { x = b.x - b.w / 2 - gap; z = b.z + off * b.d; }
      if (side === b.doorSide && Math.abs(off) < 0.2) continue; // don't block the door
      const size = rng.pick([1, 1.2, 1.4]);
      crates.push({ x, y: terrain.heightAt(x, z), z, size });
    }
  }
  return crates;
}

export function treeParts(trees: TreeDef[]): StaticPart[] {
  return trees.map((t) => {
    const r = 0.32 * t.scale;
    return { kind: 'trunk', color: 0x7f5539, box: aabb(t.x - r, t.y - 0.5, t.z - r, t.x + r, t.y + 4.5 * t.scale, t.z + r) };
  });
}

export function rockParts(rocks: RockDef[]): StaticPart[] {
  return rocks.map((r) => {
    const h = r.scale * 0.75;
    return { kind: 'rock', color: 0x9a9a9a, box: aabb(r.x - h, r.y - 0.5, r.z - h, r.x + h, r.y + r.scale * 0.95, r.z + h) };
  });
}

export function crateParts(crates: CrateDef[]): StaticPart[] {
  return crates.map((c) => {
    const h = c.size / 2;
    return { kind: 'crate', color: 0xc8963e, box: aabb(c.x - h, c.y - 0.3, c.z - h, c.x + h, c.y + c.size, c.z + h) };
  });
}
