import { WATER_LEVEL } from '../constants.ts';
import { aabb } from '../math/aabb.ts';
import { Rng } from '../math/rng.ts';
import { FLOOR_HEIGHT } from '../map/buildings.ts';
import type { GameMap } from '../map/gameMap.ts';
import type { AmmoType, ConsumableId, LootKind, WeaponId } from './items.ts';
import { AMMO_BOX, WEAPONS } from './items.ts';

export interface LootSpawn { x: number; y: number; z: number; loot: LootKind }

/** Rarer things are worth more: weights for what a floor-loot spot holds. */
const WEAPON_WEIGHTS: [WeaponId, number][] = [['pistol', 30], ['smg', 22], ['ar', 22], ['shotgun', 20], ['sniper', 6]];
const CONSUMABLE_WEIGHTS: [ConsumableId, number][] = [['bandage', 35], ['shield_small', 35], ['medkit', 15], ['shield_big', 15]];

function weighted<T>(rng: Rng, list: [T, number][]): T {
  let total = 0;
  for (const [, w] of list) total += w;
  let r = rng.next() * total;
  for (const [v, w] of list) if ((r -= w) <= 0) return v;
  return list[list.length - 1][0];
}

function rollLoot(rng: Rng): LootKind[] {
  const r = rng.next();
  if (r < 0.45) {
    const w = weighted(rng, WEAPON_WEIGHTS);
    const ammo = WEAPONS[w].ammo;
    // A weapon always comes with a box of its ammo next to it.
    return [{ item: w, count: 1 }, { ammo, count: AMMO_BOX[ammo] }];
  }
  if (r < 0.75) {
    const c = weighted(rng, CONSUMABLE_WEIGHTS);
    return [{ item: c, count: c === 'bandage' ? 5 : c === 'shield_small' ? 3 : 1 }];
  }
  const ammo = rng.pick<AmmoType>(['light', 'medium', 'heavy', 'shells']);
  return [{ ammo, count: AMMO_BOX[ammo] * 2 }];
}

/**
 * Floor loot for a match: inside every storey of every building, plus some in the
 * open. Seeded, so the server decides it once and tells clients what's where.
 */
export function generateLoot(map: GameMap, seed: number): LootSpawn[] {
  const rng = new Rng(seed ^ 0x51f15e);
  const out: LootSpawn[] = [];
  const free = (x: number, y: number, z: number) => !map.grid.overlapsAny(aabb(x - 0.3, y + 0.05, z - 0.3, x + 0.3, y + 0.9, z + 0.3));
  const place = (x: number, y: number, z: number, items: LootKind[]) => {
    items.forEach((loot, n) => out.push({ x: x + n * 0.55, y, z: z + n * 0.25, loot }));
  };

  for (const b of map.buildings) {
    for (let f = 0; f < b.floors; f++) {
      const spots = rng.int(1, 2);
      for (let s = 0; s < spots; s++) {
        for (let attempt = 0; attempt < 8; attempt++) {
          const x = b.x + rng.range(-b.w / 2 + 1.4, b.w / 2 - 1.4);
          const z = b.z + rng.range(-b.d / 2 + 1.4, b.d / 2 - 1.4);
          const y = b.baseY + f * FLOOR_HEIGHT + 0.02;
          if (!free(x, y, z) || !free(x + 0.6, y, z + 0.3)) continue;
          if (rng.next() < 0.85) place(x, y, z, rollLoot(rng));
          break;
        }
      }
    }
  }
  // Open-ground loot, scattered over land.
  for (let n = 0, tries = 0; n < 45 && tries < 400; tries++) {
    const a = rng.next() * Math.PI * 2;
    const d = Math.sqrt(rng.next()) * 360;
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    const y = map.terrain.heightAt(x, z);
    if (y < WATER_LEVEL + 0.5 || !free(x, y, z) || !free(x + 0.6, y, z + 0.3)) continue;
    place(x, y, z, rollLoot(rng));
    n++;
  }
  return out;
}
