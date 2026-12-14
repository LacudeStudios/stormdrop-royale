import { DEFAULT_MAP_SEED } from '../constants.ts';
import { findSafeSpot } from '../physics/character.ts';
import { ColliderGrid } from '../physics/colliderGrid.ts';
import { buildingParts, layoutBuildings, type BuildingDef } from './buildings.ts';
import { LOCATIONS, type MapLocation } from './locations.ts';
import type { StaticPart } from './parts.ts';
import {
  crateParts, rockParts, scatterCrates, scatterRocks, scatterTrees, treeParts,
  type CrateDef, type RockDef, type TreeDef,
} from './props.ts';
import { Terrain } from './terrain.ts';

/** Everything static about a match's island, generated from one seed. */
export interface GameMap {
  seed: number;
  terrain: Terrain;
  locations: readonly MapLocation[];
  buildings: BuildingDef[];
  trees: TreeDef[];
  rocks: RockDef[];
  crates: CrateDef[];
  /** Every solid box; index i matches grid.boxes[i]. */
  parts: StaticPart[];
  /** Index of the first trunk / rock / crate part (they follow the building parts in that order). */
  firstTreePart: number;
  firstRockPart: number;
  firstCratePart: number;
  grid: ColliderGrid;
  /** Where Stage 1 drops the player in (Sunspire Plaza). */
  spawn: { x: number; y: number; z: number };
}

export function createGameMap(seed: number = DEFAULT_MAP_SEED): GameMap {
  const terrain = new Terrain(seed);
  const buildings: BuildingDef[] = [];
  for (const loc of LOCATIONS) buildings.push(...layoutBuildings(loc, terrain, seed));
  const trees = scatterTrees(terrain, seed, buildings);
  const rocks = scatterRocks(terrain, seed, buildings);
  const crates = scatterCrates(terrain, seed, buildings);

  const parts: StaticPart[] = [];
  buildings.forEach((b, i) => {
    for (const p of buildingParts(b, terrain)) {
      p.building = i;
      parts.push(p);
    }
  });
  const firstTreePart = parts.length;
  parts.push(...treeParts(trees));
  const firstRockPart = parts.length;
  parts.push(...rockParts(rocks));
  const firstCratePart = parts.length;
  parts.push(...crateParts(crates));

  const grid = new ColliderGrid(8);
  for (const p of parts) grid.add(p.box);

  const plaza = LOCATIONS[0];
  const sx = plaza.x + plaza.radius * 0.55;
  const sz = plaza.z + plaza.radius * 0.55;
  const spawn = findSafeSpot(sx, sz, { terrain, grid });
  return { seed, terrain, locations: LOCATIONS, buildings, trees, rocks, crates, parts, firstTreePart, firstRockPart, firstCratePart, grid, spawn };
}
