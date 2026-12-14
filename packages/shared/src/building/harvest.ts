import type { GameMap } from '../map/gameMap.ts';
import type { WallSurface } from '../map/buildings.ts';
import type { ColliderGrid } from '../physics/colliderGrid.ts';
import { BUILD, type BuildMaterial } from './pieces.ts';
import type { Materials } from './BuildSystem.ts';

/** The pickaxe: harvests the map and damages structures. */
export const PICKAXE = {
  damage: 50,
  /** Seconds between swings. */
  interval: 0.5,
  /** Max distance from the player's chest to what's hit. */
  range: 3.2,
} as const;

/** What each harvestable map object gives. */
export const RESOURCE_NODES = {
  trunk: { material: 'wood', health: 200, perHit: 12 },
  rock: { material: 'stone', health: 300, perHit: 12 },
  crate: { material: 'metal', health: 150, perHit: 15 },
  // Parts of the island's buildings. A wall's material comes from its finish.
  wall: { material: 'stone', health: 200, perHit: 10 },
  floor: { material: 'wood', health: 200, perHit: 10 },
  stair: { material: 'wood', health: 150, perHit: 10 },
  roof: { material: 'wood', health: 250, perHit: 10 },
} as const satisfies Record<string, { material: BuildMaterial; health: number; perHit: number }>;

export type ResourceKind = keyof typeof RESOURCE_NODES;

const WALL_MATERIAL: Record<WallSurface, BuildMaterial> = {
  brick: 'stone', concrete: 'stone', plaster: 'stone', wood_siding: 'wood', metal_siding: 'metal',
};

export interface HarvestResult {
  material: BuildMaterial;
  /** Materials actually added (less if the player is near the carry limit). */
  gained: number;
  destroyed: boolean;
  /** Health left, 0..1. */
  remaining: number;
}

/**
 * Health of every tree, rock, crate and building part (walls, floors, stairs, roofs; not
 * foundations or glass). Hitting one gives materials; at zero health
 * it's removed from collision and reported so the renderer can hide it.
 * Authoritative logic shared with the server (Stage 3).
 */
export class ResourceNodes {
  private readonly health = new Map<number, number>();
  private removed: number[] = [];

  constructor(private readonly map: GameMap, private readonly grid: ColliderGrid) {}

  /** Static part index -> what it is, or null if it isn't harvestable. */
  kindOf(partIndex: number): ResourceKind | null {
    const part = this.map.parts[partIndex];
    if (!part || this.grid.isRemoved(partIndex)) return null;
    return part.kind in RESOURCE_NODES ? (part.kind as ResourceKind) : null;
  }

  materialOf(partIndex: number, kind: ResourceKind): BuildMaterial {
    if (kind === 'wall') {
      const b = this.map.buildings[this.map.parts[partIndex].building ?? -1];
      if (b) return WALL_MATERIAL[b.wallSurface];
    }
    return RESOURCE_NODES[kind].material;
  }

  hit(partIndex: number, damage: number, materials: Materials): HarvestResult | null {
    const kind = this.kindOf(partIndex);
    if (!kind) return null;
    const node = RESOURCE_NODES[kind];
    const material = this.materialOf(partIndex, kind);
    const hp = (this.health.get(partIndex) ?? node.health) - damage;
    const gained = Math.max(0, Math.min(node.perHit, BUILD.maxMaterial - materials[material]));
    materials[material] += gained;
    const destroyed = hp <= 0;
    if (destroyed) {
      this.health.delete(partIndex);
      this.grid.remove(partIndex);
      this.removed.push(partIndex);
    } else {
      this.health.set(partIndex, hp);
    }
    return { material, gained, destroyed, remaining: Math.max(0, hp) / node.health };
  }

  /** Mirror a removal the server decided (clients). */
  markRemoved(partIndex: number): void {
    if (this.grid.isRemoved(partIndex)) return;
    this.health.delete(partIndex);
    this.grid.remove(partIndex);
    this.removed.push(partIndex);
  }

  /** Part indices removed since the last call. */
  drainRemoved(): number[] {
    const r = this.removed;
    this.removed = [];
    return r;
  }
}
