import { describe, expect, it } from 'vitest';
import {
  aabb, ColliderGrid, createCharacter, createGameMap, EMPTY_INPUT, FLOOR_HEIGHT, PLAYER, raycastWorld,
  SIM_DT, stepCharacter, type CollisionWorld, type MoveInput,
} from '../src/index.ts';

/** Flat ground at y = 0 plus whatever boxes the test adds. */
function flatWorld(): CollisionWorld {
  return { terrain: { heightAt: () => 0 }, grid: new ColliderGrid(8) };
}

function run(world: CollisionWorld, s: ReturnType<typeof createCharacter>, input: Partial<MoveInput>, seconds: number) {
  const full = { ...EMPTY_INPUT, ...input };
  const ticks = Math.round(seconds / SIM_DT);
  for (let i = 0; i < ticks; i++) stepCharacter(s, { ...full, jump: i === 0 && !!full.jump }, SIM_DT, world);
}

describe('character physics', () => {
  it('falls under gravity and lands on the ground', () => {
    const w = flatWorld();
    const s = createCharacter(0, 10, 0);
    run(w, s, {}, 2);
    expect(s.y).toBe(0);
    expect(s.grounded).toBe(true);
    expect(s.mode).toBe('idle');
  });

  it('moves forward (-Z at yaw 0) at run speed', () => {
    const w = flatWorld();
    const s = createCharacter(0, 0, 0);
    run(w, s, { forward: 1 }, 2);
    expect(s.z).toBeLessThan(-9);
    expect(Math.abs(s.x)).toBeLessThan(1e-6);
    expect(Math.hypot(s.vx, s.vz)).toBeCloseTo(PLAYER.speed.run, 1);
    expect(s.mode).toBe('run');
  });

  it('sprint is faster than run, crouch is slower', () => {
    const speeds: Record<string, number> = {};
    for (const [name, input] of Object.entries({
      sprint: { forward: 1, sprint: true }, run: { forward: 1 }, crouch: { forward: 1, crouch: true },
    })) {
      const s = createCharacter(0, 0, 0);
      run(flatWorld(), s, input, 1.5);
      speeds[name] = Math.hypot(s.vx, s.vz);
    }
    expect(speeds.sprint).toBeGreaterThan(speeds.run);
    expect(speeds.run).toBeGreaterThan(speeds.crouch);
  });

  it('jumps to roughly v^2 / 2g and comes back down', () => {
    const w = flatWorld();
    const s = createCharacter(0, 0, 0);
    s.grounded = true;
    let peak = 0;
    for (let i = 0; i < 120; i++) {
      stepCharacter(s, { ...EMPTY_INPUT, jump: i === 0 }, SIM_DT, w);
      peak = Math.max(peak, s.y);
    }
    const expected = (PLAYER.jumpVelocity ** 2) / (2 * PLAYER.gravity);
    expect(peak).toBeGreaterThan(expected * 0.9);
    expect(peak).toBeLessThan(expected * 1.05);
    expect(s.grounded).toBe(true);
  });

  it('is blocked by a wall', () => {
    const w = flatWorld();
    w.grid.add(aabb(-5, 0, -3.3, 5, 4, -3)); // wall across the path at z = -3
    const s = createCharacter(0, 0, 0);
    run(w, s, { forward: 1 }, 3);
    expect(s.z).toBeGreaterThan(-3 + PLAYER.radius - 0.01);
    expect(s.z).toBeLessThan(-2.5);
  });

  it('walks up a staircase without jumping', () => {
    const w = flatWorld();
    const rise = 0.29;
    for (let i = 0; i < 10; i++) w.grid.add(aabb(-1, 0, -2 - (i + 1) * 0.33, 1, (i + 1) * rise, -2 - i * 0.33));
    w.grid.add(aabb(-1, 0, -10, 1, 10 * rise, -2 - 10 * 0.33)); // landing
    const s = createCharacter(0, 0, 0);
    run(w, s, { forward: 1 }, 1.5);
    expect(s.y).toBeCloseTo(10 * rise, 2);
    expect(s.z).toBeLessThan(-6);
  });

  it('cannot walk up a ledge taller than the step height', () => {
    const w = flatWorld();
    w.grid.add(aabb(-5, 0, -10, 5, 1.0, -2));
    const s = createCharacter(0, 0, 0);
    run(w, s, { forward: 1 }, 2);
    expect(s.y).toBe(0);
    expect(s.z).toBeGreaterThan(-2);
  });

  it('cannot stand up under a low ceiling', () => {
    const w = flatWorld();
    w.grid.add(aabb(-2, 1.4, -2, 2, 2, 2));
    const s = createCharacter(0, 0, 0);
    s.grounded = true;
    run(w, s, { crouch: true }, 0.2);
    expect(s.crouching).toBe(true);
    run(w, s, { crouch: false }, 0.2);
    expect(s.crouching).toBe(true);
  });
});

describe('island map', () => {
  const map = createGameMap(); // the default island players actually get

  it('is deterministic for the same seed', () => {
    const again = createGameMap();
    expect(again.parts.length).toBe(map.parts.length);
    expect(again.trees.length).toBe(map.trees.length);
    expect(again.terrain.heightAt(37.2, -81.9)).toBe(map.terrain.heightAt(37.2, -81.9));
  });

  it('has land in the middle and sea at the edges', () => {
    expect(map.terrain.heightAt(0, 40)).toBeGreaterThan(1);
    expect(map.terrain.heightAt(480, 480)).toBeLessThan(-5);
  });

  it('places buildings in every named location, all above sea level', () => {
    for (const loc of map.locations) {
      const b = map.buildings.filter((x) => x.locationId === loc.id);
      expect(b.length, loc.name).toBeGreaterThan(0);
      for (const bb of b) expect(bb.baseY, bb.id).toBeGreaterThan(0.5);
    }
  });

  it('spawns the player in a free spot', () => {
    expect(map.spawn.y).toBeGreaterThan(0);
  });

  it('lets a player walk in through a door and climb to the upper floor', () => {
    const b = map.buildings.find((x) => x.floors >= 2 && x.doorSide === 2)!;
    expect(b).toBeDefined();
    const world = { terrain: map.terrain, grid: map.grid };
    // Start outside the south door and walk north (yaw 0 = -Z).
    const s = createCharacter(b.x, b.baseY + 0.01, b.z + b.d / 2 + 2);
    s.y = Math.max(s.y, map.terrain.heightAt(s.x, s.z));
    run(world, s, {}, 0.5);
    run(world, s, { forward: 1 }, 1.5);
    expect(s.z, 'passed through the door').toBeLessThan(b.z + b.d / 2 - 0.5);
    // Walk to the stairs (west side, north end) and climb them southwards.
    const stairX = b.x - b.w / 2 + 0.3 + 0.7;
    s.x = stairX;
    s.z = b.z - b.d / 2 + 0.4 + PLAYER.radius;
    s.y = b.baseY;
    run(world, s, { forward: -1 }, 3); // backwards = +Z
    expect(s.y).toBeCloseTo(b.baseY + FLOOR_HEIGHT, 1);
  });

  it('every staircase in every building can be climbed', () => {
    const world = { terrain: map.terrain, grid: map.grid };
    let flights = 0;
    for (const b of map.buildings) {
      const firstWest = b.doorSide !== 3;
      for (let f = 0; f < b.floors - 1; f++) {
        const west = f % 2 === 0 ? firstWest : !firstWest;
        const x = west ? b.x - b.w / 2 + 0.3 + 0.7 : b.x + b.w / 2 - 0.3 - 0.7;
        const s = createCharacter(x, b.baseY + f * FLOOR_HEIGHT, b.z - b.d / 2 + 0.4 + PLAYER.radius);
        run(world, s, { forward: -1 }, 2);
        expect(s.y, `${b.id} floor ${f}`).toBeCloseTo(b.baseY + (f + 1) * FLOOR_HEIGHT, 1);
        flights++;
      }
    }
    expect(flights).toBeGreaterThan(10);
  });

  it('raycasts hit walls and terrain', () => {
    const b = map.buildings[0];
    const world = { terrain: map.terrain, grid: map.grid };
    const hit = raycastWorld(world, b.x - b.w / 2 - 10, b.baseY + 2.8, b.z + 2, 1, 0, 0, 30);
    expect(hit?.type).toBe('box');
    expect(hit!.distance).toBeGreaterThan(0);
    expect(hit!.distance).toBeLessThan(10.5);
    const down = raycastWorld(world, 200, 100, 200, 0, -1, 0, 300);
    expect(down?.type).toBeDefined();
  });
});
