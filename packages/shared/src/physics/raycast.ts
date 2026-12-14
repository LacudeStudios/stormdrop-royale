import { aabb, rayAabb } from '../math/aabb.ts';
import type { CollisionWorld } from './character.ts';

export interface RayHit {
  distance: number;
  /** 'box' => `boxIndex` is valid. */
  type: 'terrain' | 'box';
  boxIndex: number;
}

const candidates: number[] = [];
const SEGMENT = 24;

/**
 * Cast a ray against the terrain and every static box. `d` must be normalised.
 * Used by the camera now, and by hitscan weapons / build placement later.
 */
export function raycastWorld(
  world: CollisionWorld,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  maxDist: number,
): RayHit | null {
  let best: RayHit | null = null;

  // Boxes: walk the ray in short segments so we only test nearby boxes.
  for (let start = 0; start < maxDist; start += SEGMENT) {
    const end = Math.min(start + SEGMENT, maxDist);
    const ax = ox + dx * start, ay = oy + dy * start, az = oz + dz * start;
    const bx = ox + dx * end, by = oy + dy * end, bz = oz + dz * end;
    const area = aabb(Math.min(ax, bx), Math.min(ay, by), Math.min(az, bz), Math.max(ax, bx), Math.max(ay, by), Math.max(az, bz));
    world.grid.query(area, candidates);
    for (let i = 0; i < candidates.length; i++) {
      const t = rayAabb(ox, oy, oz, dx, dy, dz, world.grid.boxes[candidates[i]], maxDist);
      if (t >= 0 && (!best || t < best.distance)) best = { distance: t, type: 'box', boxIndex: candidates[i] };
    }
    if (best && best.distance <= end) break;
  }

  // Terrain: march then refine with bisection.
  const limit = best ? best.distance : maxDist;
  const step = 0.75;
  let prevT = 0;
  if (oy + 0 >= world.terrain.heightAt(ox, oz)) {
    for (let t = step; t <= limit + step; t += step) {
      const tt = Math.min(t, limit);
      const px = ox + dx * tt, py = oy + dy * tt, pz = oz + dz * tt;
      if (py < world.terrain.heightAt(px, pz)) {
        let lo = prevT;
        let hi = tt;
        for (let k = 0; k < 10; k++) {
          const mid = (lo + hi) / 2;
          if (oy + dy * mid < world.terrain.heightAt(ox + dx * mid, oz + dz * mid)) hi = mid; else lo = mid;
        }
        return { distance: lo, type: 'terrain', boxIndex: -1 };
      }
      prevT = tt;
      if (tt >= limit) break;
    }
  }
  return best;
}
