import { PLAYER } from '../constants.ts';
import type { CharacterState, CollisionWorld } from '../physics/character.ts';
import { raycastWorld } from '../physics/raycast.ts';
import { PICKAXE } from './harvest.ts';

type V3 = { x: number; y: number; z: number };

/**
 * Which collision box a pickaxe swing hits, or -1. Shared so the server decides hits
 * exactly as the client predicts them.
 *
 * 1. A ray from the camera through the crosshair, counted if the hit is within reach of the chest.
 * 2. Otherwise a short ray from the chest in the same direction (the over-the-shoulder
 *    camera sits off to one side of the body).
 * 3. Otherwise a level ray at waist height, for low rocks and crates.
 */
export function pickaxeTarget(world: CollisionWorld, player: Readonly<CharacterState>, cam: V3, dir: V3): number {
  const chestY = player.y + (player.crouching ? 0.8 : 1.2);
  const hit = raycastWorld(world, cam.x, cam.y, cam.z, dir.x, dir.y, dir.z, 12);
  if (hit && hit.type === 'box') {
    const px = cam.x + dir.x * hit.distance;
    const py = cam.y + dir.y * hit.distance;
    const pz = cam.z + dir.z * hit.distance;
    if (Math.hypot(px - player.x, py - chestY, pz - player.z) <= PICKAXE.range) return hit.boxIndex;
  }
  const near = raycastWorld(world, player.x, chestY, player.z, dir.x, dir.y, dir.z, PICKAXE.range);
  if (near && near.type === 'box') return near.boxIndex;
  const h = Math.hypot(dir.x, dir.z) || 1;
  const low = raycastWorld(world, player.x, player.y + 0.5, player.z, dir.x / h, 0, dir.z / h, PICKAXE.range);
  if (low && low.type === 'box') return low.boxIndex;
  return -1;
}

/** Where the camera may be relative to the player for an aim ray to be believed (server check). */
export const MAX_AIM_ORIGIN_OFFSET = 6;

export function aimOriginOk(player: Readonly<CharacterState>, cam: V3): boolean {
  return Math.hypot(cam.x - player.x, cam.y - (player.y + PLAYER.eyeHeight), cam.z - player.z) <= MAX_AIM_ORIGIN_OFFSET;
}
