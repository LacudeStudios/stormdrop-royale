import type { AABB } from '../math/aabb.ts';

/** What a static collision box represents. The client uses this (and `color`) for rendering. */
export type PartKind = 'foundation' | 'wall' | 'floor' | 'roof' | 'stair' | 'glass' | 'crate' | 'trunk' | 'rock';

/** One solid, axis-aligned piece of the static world. */
export interface StaticPart {
  box: AABB;
  kind: PartKind;
  color: number;
  /** Index into GameMap.buildings for parts that belong to a building. */
  building?: number;
}
