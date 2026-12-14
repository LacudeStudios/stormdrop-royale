import { PLAY_BOUNDS, PLAYER, WATER_LEVEL, type MovementMode } from '../constants.ts';
import { aabb, overlaps, type AABB } from '../math/aabb.ts';
import { clamp } from '../math/util.ts';
import type { ColliderGrid } from './colliderGrid.ts';

/** What the physics needs to know about the static world. */
export interface CollisionWorld {
  terrain: { heightAt(x: number, z: number): number };
  grid: ColliderGrid;
}

/**
 * One tick of player intent. This is exactly what the client will send to the
 * server in Stage 3, so it contains intent only (never positions or speeds).
 */
export interface MoveInput {
  /** -1..1, +1 = forward (relative to yaw). */
  forward: number;
  /** -1..1, +1 = right. */
  right: number;
  /** Camera/aim yaw in radians. yaw = 0 faces -Z. */
  yaw: number;
  /** True only on the tick the jump key was pressed. */
  jump: boolean;
  sprint: boolean;
  crouch: boolean;
}

export interface CharacterState {
  /** Feet position. */
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  grounded: boolean;
  crouching: boolean;
  /** Seconds since the character last stood on something. */
  airTime: number;
  mode: MovementMode;
  /** Dropping in from the bus: 0 on foot, 1 skydiving, 2 gliding (opens itself near the ground). */
  dive: number;
}

/** Skydive and glider tuning (m, m/s). */
export const DIVE = {
  /** Free fall: fast down, steer across the island. */
  fallSpeed: 28,
  /** Holding forward dives steeper and faster. */
  diveSpeed: 40,
  airSpeed: 18,
  /** The glider opens this high above the ground. */
  glideHeight: 32,
  glideFall: 6.5,
  glideSpeed: 12,
} as const;

export function createCharacter(x: number, y: number, z: number): CharacterState {
  return { x, y, z, vx: 0, vy: 0, vz: 0, grounded: false, crouching: false, airTime: 0, mode: 'fall', dive: 0 };
}

export const EMPTY_INPUT: MoveInput = { forward: 0, right: 0, yaw: 0, jump: false, sprint: false, crouch: false };

const EPS = 0.001;
const candidates: number[] = [];

function bodyHeight(s: CharacterState): number {
  return s.crouching ? PLAYER.crouchHeight : PLAYER.standHeight;
}

export function characterBox(x: number, y: number, z: number, height: number): AABB {
  const r = PLAYER.radius;
  return aabb(x - r, y, z - r, x + r, y + height, z + r);
}

/**
 * Advance one character by `dt` seconds. Deterministic and side-effect free
 * apart from mutating `s`, so the server can run the identical code to
 * validate (and correct) client movement.
 */
export function stepCharacter(s: CharacterState, input: MoveInput, dt: number, world: CollisionWorld): void {
  if (s.dive > 0) {
    stepDive(s, input, dt, world);
    return;
  }
  const wasGrounded = s.grounded;

  // --- Crouch (can only stand up if there is headroom) ---
  // Something built over our head: crouch under it if that fits.
  if (!s.crouching && world.grid.overlapsAny(characterBox(s.x, s.y + 0.05, s.z, PLAYER.standHeight - 0.05))
    && !world.grid.overlapsAny(characterBox(s.x, s.y + 0.05, s.z, PLAYER.crouchHeight - 0.05))) {
    s.crouching = true;
  }
  if (input.crouch && !s.crouching) {
    s.crouching = true;
  } else if (!input.crouch && s.crouching) {
    if (!world.grid.overlapsAny(characterBox(s.x, s.y + EPS, s.z, PLAYER.standHeight))) s.crouching = false;
  }

  // --- Desired horizontal velocity ---
  let fwd = clamp(input.forward, -1, 1);
  let right = clamp(input.right, -1, 1);
  const len = Math.hypot(fwd, right);
  if (len > 1) { fwd /= len; right /= len; }
  const moving = len > 0.01;

  const inWater = s.y < WATER_LEVEL - 0.35;
  let speed: number = PLAYER.speed.run;
  if (s.crouching) speed = PLAYER.speed.crouch;
  else if (input.sprint && fwd > 0.3) speed = PLAYER.speed.sprint;
  if (inWater) speed *= PLAYER.waterSpeedFactor;

  const sin = Math.sin(input.yaw);
  const cos = Math.cos(input.yaw);
  // forward = (-sin, -cos), right = (cos, -sin)
  const targetVx = (-sin * fwd + cos * right) * speed;
  const targetVz = (-cos * fwd - sin * right) * speed;
  const rate = s.grounded ? PLAYER.groundAccel : PLAYER.airAccel;
  const k = 1 - Math.exp(-rate * dt);
  s.vx += (targetVx - s.vx) * k;
  s.vz += (targetVz - s.vz) * k;

  // --- Jump & gravity ---
  let jumped = false;
  if (input.jump && s.grounded && !s.crouching) {
    s.vy = PLAYER.jumpVelocity;
    s.grounded = false;
    jumped = true;
  }
  s.vy = Math.max(s.vy - PLAYER.gravity * dt, -PLAYER.terminalVelocity);

  // --- Horizontal collision, one axis at a time ---
  moveHorizontal(s, 'x', s.vx * dt, world);
  moveHorizontal(s, 'z', s.vz * dt, world);
  s.x = clamp(s.x, -PLAY_BOUNDS, PLAY_BOUNDS);
  s.z = clamp(s.z, -PLAY_BOUNDS, PLAY_BOUNDS);

  // --- Vertical collision ---
  s.grounded = false;
  const prevY = s.y;
  s.y += s.vy * dt;
  const h = bodyHeight(s);
  let box = characterBox(s.x, s.y, s.z, h);
  world.grid.query(box, candidates);
  for (let i = 0; i < candidates.length; i++) {
    const c = world.grid.boxes[candidates[i]];
    if (!overlaps(box, c)) continue;
    if (s.vy <= 0 && prevY >= c.maxY - PLAYER.stepHeight) {
      s.y = c.maxY;
      s.vy = 0;
      s.grounded = true;
    } else if (s.vy > 0 && prevY + h <= c.minY + EPS + 0.05) {
      s.y = c.minY - h - EPS;
      s.vy = 0;
    }
    box = characterBox(s.x, s.y, s.z, h);
  }
  const ground = world.terrain.heightAt(s.x, s.z);
  if (s.y <= ground) {
    s.y = ground;
    if (s.vy < 0) s.vy = 0;
    s.grounded = true;
  }

  // --- Stick to the ground when walking down slopes and stairs ---
  if (!s.grounded && wasGrounded && !jumped && s.vy <= 0) {
    const below = groundBelow(s.x, s.y, s.z, world);
    if (s.y - below <= PLAYER.groundSnap) {
      s.y = below;
      s.vy = 0;
      s.grounded = true;
    }
  }

  s.airTime = s.grounded ? 0 : s.airTime + dt;
  s.mode = resolveMode(s, moving, input, inWater);
}

/** Skydiving / gliding: steer with the movement keys, land on anything solid. */
function stepDive(s: CharacterState, input: MoveInput, dt: number, world: CollisionWorld): void {
  s.crouching = false;
  const ground = world.terrain.heightAt(s.x, s.z);
  if (s.dive === 1 && s.y - ground < DIVE.glideHeight) s.dive = 2;
  const glide = s.dive === 2;
  let fwd = clamp(input.forward, -1, 1);
  let right = clamp(input.right, -1, 1);
  const len = Math.hypot(fwd, right);
  if (len > 1) { fwd /= len; right /= len; }
  const sin = Math.sin(input.yaw);
  const cos = Math.cos(input.yaw);
  const sp = glide ? DIVE.glideSpeed : DIVE.airSpeed;
  const k = 1 - Math.exp(-(glide ? 2.5 : 1.8) * dt);
  s.vx += ((-sin * fwd + cos * right) * sp - s.vx) * k;
  s.vz += ((-cos * fwd - sin * right) * sp - s.vz) * k;
  const down = glide ? DIVE.glideFall : fwd > 0.3 ? DIVE.diveSpeed : DIVE.fallSpeed;
  s.vy += (-down - s.vy) * (1 - Math.exp(-3 * dt));
  moveHorizontal(s, 'x', s.vx * dt, world);
  moveHorizontal(s, 'z', s.vz * dt, world);
  s.x = clamp(s.x, -PLAY_BOUNDS, PLAY_BOUNDS);
  s.z = clamp(s.z, -PLAY_BOUNDS, PLAY_BOUNDS);
  const prevY = s.y;
  s.y += s.vy * dt;
  // Land on a roof or the ground.
  let landed = false;
  const box = characterBox(s.x, s.y, s.z, PLAYER.standHeight);
  world.grid.query(box, candidates);
  for (let i = 0; i < candidates.length; i++) {
    const c = world.grid.boxes[candidates[i]];
    if (overlaps(box, c) && prevY >= c.maxY - 0.5) {
      s.y = c.maxY;
      landed = true;
    }
  }
  const g = world.terrain.heightAt(s.x, s.z);
  if (s.y <= g) { s.y = g; landed = true; }
  s.airTime = landed ? 0 : s.airTime + dt;
  if (landed) {
    s.dive = 0;
    s.vy = 0;
    s.vx *= 0.3;
    s.vz *= 0.3;
    s.grounded = true;
    s.mode = 'idle';
  } else {
    s.grounded = false;
    s.mode = glide ? 'glide' : 'dive';
  }
}

function moveHorizontal(s: CharacterState, axis: 'x' | 'z', delta: number, world: CollisionWorld): void {
  if (delta === 0) return;
  const h = bodyHeight(s);
  if (axis === 'x') s.x += delta; else s.z += delta;
  let box = characterBox(s.x, s.y + EPS, s.z, h - EPS);
  world.grid.query(box, candidates);
  // Copy: overlapsAny() below reuses the shared scratch list.
  const list = candidates.slice();
  for (let i = 0; i < list.length; i++) {
    const c = world.grid.boxes[list[i]];
    if (!overlaps(box, c)) continue;
    // Walk up low ledges (stairs, kerbs) if there is room on top.
    const rise = c.maxY - s.y;
    if ((s.grounded || s.airTime < 0.1) && rise > 0 && rise <= PLAYER.stepHeight) {
      if (!blockedAbove(characterBox(s.x, c.maxY + EPS, s.z, h), c.maxY, world)) {
        s.y = c.maxY;
        box = characterBox(s.x, s.y + EPS, s.z, h - EPS);
        continue;
      }
    }
    const r = PLAYER.radius;
    if (axis === 'x') {
      s.x = delta > 0 ? c.minX - r - EPS : c.maxX + r + EPS;
      s.vx = 0;
    } else {
      s.z = delta > 0 ? c.minZ - r - EPS : c.maxZ + r + EPS;
      s.vz = 0;
    }
    box = characterBox(s.x, s.y + EPS, s.z, h - EPS);
  }
}

/**
 * Would a body box placed on a step at `stepTop` hit something solid? Boxes that are
 * themselves low enough to step onto from there (the next treads of a ramp or stair)
 * don't count: the vertical pass lifts the player onto them on the next tick.
 */
function blockedAbove(box: AABB, stepTop: number, world: CollisionWorld): boolean {
  const list = world.grid.query(box, aboveScratch);
  for (let i = 0; i < list.length; i++) {
    const c = world.grid.boxes[list[i]];
    if (overlaps(box, c) && c.maxY > stepTop + PLAYER.stepHeight) return true;
  }
  return false;
}
const aboveScratch: number[] = [];

/** Highest walkable surface at or below `y` under the character's footprint. */
export function groundBelow(x: number, y: number, z: number, world: CollisionWorld): number {
  let best = world.terrain.heightAt(x, z);
  const r = PLAYER.radius;
  const probe = aabb(x - r, y - PLAYER.groundSnap - 0.1, z - r, x + r, y + 0.05, z + r);
  world.grid.query(probe, candidates);
  for (let i = 0; i < candidates.length; i++) {
    const c = world.grid.boxes[candidates[i]];
    if (c.maxY <= y + 0.05 && c.maxY > best && overlaps(probe, c)) best = c.maxY;
  }
  return best;
}

function resolveMode(s: CharacterState, moving: boolean, input: MoveInput, inWater: boolean): MovementMode {
  if (!s.grounded) return s.vy > 0 ? 'jump' : 'fall';
  if (s.crouching) return moving ? 'crouchWalk' : 'crouch';
  if (!moving) return 'idle';
  if (inWater) return 'wade';
  if (input.sprint && input.forward > 0.3) return 'sprint';
  return 'run';
}

/** Find a free standing spot near (x, z) by spiralling outwards. */
export function findSafeSpot(x: number, z: number, world: CollisionWorld): { x: number; y: number; z: number } {
  for (let ring = 0; ring < 40; ring++) {
    const steps = Math.max(1, ring * 6);
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const px = x + Math.cos(a) * ring * 1.5;
      const pz = z + Math.sin(a) * ring * 1.5;
      // Try the ground, then every floor/roof surface in this column, lowest first.
      const ground = world.terrain.heightAt(px, pz);
      const r = PLAYER.radius;
      const column = aabb(px - r, ground - 1, pz - r, px + r, ground + 200, pz + r);
      const surfaces = [ground];
      for (const i of world.grid.query(column, candidates)) {
        const c = world.grid.boxes[i];
        if (c.maxY > ground && overlaps(column, c)) surfaces.push(c.maxY);
      }
      surfaces.sort((a, b) => a - b);
      for (const py of surfaces) {
        if (!world.grid.overlapsAny(characterBox(px, py + 0.05, pz, PLAYER.standHeight))) return { x: px, y: py, z: pz };
      }
    }
  }
  return { x, y: world.terrain.heightAt(x, z) + 30, z };
}
