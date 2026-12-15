import { WATER_LEVEL } from '../constants.ts';
import { aabb } from '../math/aabb.ts';
import { Rng } from '../math/rng.ts';
import { FLOOR_HEIGHT } from '../map/buildings.ts';
import type { GameMap } from '../map/gameMap.ts';
import type { AmmoType, ConsumableId, LootKind, WeaponId } from './items.ts';
import { AMMO_BOX, WEAPONS } from './items.ts';

export interface LootSpawn { x: number; y: number; z: number; loot: LootKind }

/**
 * Floor loot is common to rare only: epic and legendary guns come from chests and supply
 * drops, so they are worth hunting for.
 */
const WEAPON_WEIGHTS: [WeaponId, number][] = [['pistol', 38], ['smg', 30], ['ar', 18], ['tactical', 14]];
const FLOOR_CONSUMABLES: [ConsumableId, number][] = [['bandage', 45], ['shield_small', 40], ['medkit', 15]];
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
  if (r < 0.6) {
    const w = weighted(rng, WEAPON_WEIGHTS);
    const ammo = WEAPONS[w].ammo;
    // A weapon always comes with a box of its ammo next to it.
    return [{ item: w, count: 1 }, { ammo, count: AMMO_BOX[ammo] }];
  }
  if (r < 0.82) {
    const c = weighted(rng, FLOOR_CONSUMABLES);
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
      const spots = rng.int(3, 4);
      for (let s = 0; s < spots; s++) {
        for (let attempt = 0; attempt < 8; attempt++) {
          const x = b.x + rng.range(-b.w / 2 + 1.4, b.w / 2 - 1.4);
          const z = b.z + rng.range(-b.d / 2 + 1.4, b.d / 2 - 1.4);
          const y = b.baseY + f * FLOOR_HEIGHT + 0.02;
          if (!free(x, y, z) || !free(x + 0.6, y, z + 0.3)) continue;
          if (rng.next() < 0.92) place(x, y, z, rollLoot(rng));
          break;
        }
      }
    }
  }
  // Open-ground loot, scattered over land.
  for (let n = 0, tries = 0; n < 130 && tries < 1100; tries++) {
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

// ---------------------------------------------------------------- Chests

export interface ChestSpawn {
  id: number; x: number; y: number; z: number; yaw: number;
  /** Supply drop: falls from the sky and holds better loot. */
  supply?: boolean;
  /** Match time the supply drop touches down (it cannot be opened before). */
  landAt?: number;
}

/** Supply drops: epic and legendary guns only, plenty of ammo, a big shield and materials. */
const SUPPLY_WEAPONS: [WeaponId, number][] = [['lmg', 22], ['dmr', 22], ['handcannon', 18], ['sniper', 18], ['tactical', 20]];

export function rollSupply(rng: Rng): LootKind[] {
  const w = weighted(rng, SUPPLY_WEAPONS);
  const ammo = WEAPONS[w].ammo;
  return [
    { item: w, count: 1 },
    { ammo, count: AMMO_BOX[ammo] * 3 },
    { item: 'shield_big', count: 1 },
    { item: rng.next() < 0.5 ? 'medkit' : 'shield_small', count: rng.next() < 0.5 ? 1 : 3 },
    { material: 'wood', count: 60 },
    { material: 'metal', count: 40 },
  ];
}

/** Chests hold better guns than the floor: no pistols, more rifles and snipers. */
/** Chests: mostly rare to epic, with a small chance of a legendary. */
const CHEST_WEAPONS: [WeaponId, number][] = [['ar', 20], ['tactical', 12], ['shotgun', 22], ['dmr', 14], ['lmg', 12], ['handcannon', 7], ['sniper', 7], ['smg', 6]];

/** What pops out of an opened chest: a weapon with ammo, a heal or shield, and materials. */
export function rollChest(rng: Rng): LootKind[] {
  const w = weighted(rng, CHEST_WEAPONS);
  const ammo = WEAPONS[w].ammo;
  const c = weighted(rng, CONSUMABLE_WEIGHTS);
  return [
    { item: w, count: 1 },
    { ammo, count: AMMO_BOX[ammo] * 2 },
    { item: c, count: c === 'bandage' ? 5 : c === 'shield_small' ? 3 : 1 },
    { material: rng.pick(['wood', 'stone', 'metal'] as const), count: 30 },
  ];
}

/**
 * Chest positions: about two buildings in three get one (often upstairs), plus a few out
 * in the open. Seeded like the floor loot.
 */
export function generateChests(map: GameMap, seed: number): ChestSpawn[] {
  const rng = new Rng(seed ^ 0xc4e57);
  const out: ChestSpawn[] = [];
  const free = (x: number, y: number, z: number) => !map.grid.overlapsAny(aabb(x - 0.6, y + 0.05, z - 0.6, x + 0.6, y + 1.0, z + 0.6));
  const yawOf = () => rng.int(0, 3) * (Math.PI / 2);
  for (const b of map.buildings) {
    if (rng.next() > 0.68) continue;
    const f = b.floors > 1 && rng.next() < 0.6 ? b.floors - 1 : rng.int(0, b.floors - 1);
    for (let attempt = 0; attempt < 12; attempt++) {
      const x = b.x + rng.range(-b.w / 2 + 1.5, b.w / 2 - 1.5);
      const z = b.z + rng.range(-b.d / 2 + 1.5, b.d / 2 - 1.5);
      const y = b.baseY + f * FLOOR_HEIGHT + 0.02;
      if (!free(x, y, z)) continue;
      out.push({ id: out.length, x, y, z, yaw: yawOf() });
      break;
    }
  }
  for (let n = 0, tries = 0; n < 18 && tries < 300; tries++) {
    const a = rng.next() * Math.PI * 2;
    const d = Math.sqrt(rng.next()) * 340;
    const x = Math.cos(a) * d, z = Math.sin(a) * d;
    const y = map.terrain.heightAt(x, z);
    if (y < WATER_LEVEL + 0.5 || !free(x, y, z)) continue;
    out.push({ id: out.length, x, y, z, yaw: yawOf() });
    n++;
  }
  return out;
}
