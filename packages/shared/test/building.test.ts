import { describe, expect, it } from 'vitest';
import {
  aabb, BUILD, BuildSystem, characterBox, chooseBuildTarget, ColliderGrid, createCharacter, createGameMap,
  EMPTY_INPUT, MATERIAL_STATS, PICKAXE, PLAYER, ResourceNodes, SIM_DT, stepCharacter,
  type CollisionWorld, type Materials, type MoveInput, type PieceSpec, type PlaceContext,
} from '../src/index.ts';

const H = BUILD.level;
const C = BUILD.cell;

/** Flat ground at y = 0 with a pre-existing static box far away, so staticCount = 1. */
function setup() {
  const world: CollisionWorld = { terrain: { heightAt: () => 0 }, grid: new ColliderGrid(8) };
  world.grid.add(aabb(400, 0, 400, 401, 1, 401));
  const build = new BuildSystem(world, 1);
  const materials: Materials = { wood: 500, stone: 500, metal: 500 };
  const ctx = (eye = { x: 2, y: 1.6, z: 2 }, bodies: ReturnType<typeof aabb>[] = []): PlaceContext => ({
    owner: 1, eye, materials, bodies,
  });
  return { world, build, materials, ctx };
}

const spec = (type: PieceSpec['type'], i: number, j: number, k: number, dir = 0): PieceSpec => ({ type, i, j, k, dir });

function run(world: CollisionWorld, s: ReturnType<typeof createCharacter>, input: Partial<MoveInput>, seconds: number) {
  const full = { ...EMPTY_INPUT, ...input };
  for (let i = 0, n = Math.round(seconds / SIM_DT); i < n; i++) stepCharacter(s, { ...full, jump: i === 0 && !!full.jump }, SIM_DT, world);
}

describe('building', () => {
  it('places a wall, charges materials and refuses the same slot twice', () => {
    const { build, materials, ctx } = setup();
    const p = build.place(spec('wall', 0, 0, 0, 0), 'wood', ctx());
    expect(typeof p).toBe('object');
    expect(materials.wood).toBe(500 - BUILD.cost);
    expect(build.place(spec('wall', 0, 0, 0, 0), 'stone', ctx())).toBe('occupied');
    // Same line, different direction is a different wall.
    expect(typeof build.place(spec('wall', 0, 0, 0, 1), 'stone', ctx())).toBe('object');
  });

  it('refuses pieces with no support, but allows them attached to a grounded piece', () => {
    const { build, ctx } = setup();
    expect(build.check(spec('floor', 0, 0, 2), 'wood', ctx({ x: 2, y: 6, z: 2 }))).toBe('unsupported');
    build.place(spec('wall', 0, 0, 0, 0), 'wood', ctx());
    build.place(spec('wall', 0, 0, 1, 0), 'wood', ctx());
    expect(build.check(spec('floor', 0, 0, 2), 'wood', ctx({ x: 2, y: 6, z: 2 }))).toBeNull();
  });

  it('a ramp and a roof cannot share a cell; reach, materials and bounds are enforced', () => {
    const { build, materials, ctx } = setup();
    build.place(spec('ramp', 0, 0, 0, 0), 'wood', ctx());
    expect(build.check(spec('roof', 0, 0, 0), 'wood', ctx())).toBe('occupied');
    expect(build.check(spec('floor', 10, 10, 0), 'wood', ctx())).toBe('too-far');
    materials.metal = 5;
    expect(build.check(spec('floor', 1, 0, 0), 'metal', ctx())).toBe('no-materials');
    expect(build.check(spec('floor', 130, 0, 0), 'wood', ctx({ x: 522, y: 1.6, z: 2 }))).toBe('out-of-bounds');
  });

  it('does not build through the map or trap a player, but a floor at their feet is fine', () => {
    const { world, build, ctx } = setup();
    world.grid.add(aabb(4.5, 0, 0.5, 5.5, 3, 1.5)); // a "tree" inside cell (1, 0); added after staticCount so mark it static:
    const b2 = new BuildSystem(world, world.grid.boxes.length);
    expect(b2.check(spec('ramp', 1, 0, 0), 'wood', ctx())).toBe('blocked');
    const body = characterBox(2, 0, 2, PLAYER.standHeight);
    expect(build.check(spec('wall', 0, 0, 0, 1), 'wood', ctx(undefined, [characterBox(0.1, 0, 2, PLAYER.standHeight)]))).toBe('blocked');
    expect(build.check(spec('floor', 0, 0, 0), 'wood', ctx(undefined, [body]))).toBeNull();
  });

  it('health grows while building, faster for wood than metal', () => {
    const { build, ctx } = setup();
    const w = build.place(spec('wall', 0, 0, 0, 0), 'wood', ctx());
    const m = build.place(spec('wall', 0, 1, 0, 0), 'metal', ctx());
    if (typeof w !== 'object' || typeof m !== 'object') throw new Error('placement failed');
    build.update(MATERIAL_STATS.wood.buildTime);
    expect(w.progress).toBeCloseTo(1);
    expect(w.health).toBeCloseTo(MATERIAL_STATS.wood.maxHealth);
    expect(m.progress).toBeLessThan(0.5);
    build.update(10);
    expect(m.health).toBeCloseTo(MATERIAL_STATS.metal.maxHealth);
  });

  it('destroying the base of a tower collapses everything it held up', () => {
    const { world, build, ctx } = setup();
    const base = build.place(spec('wall', 0, 0, 0, 0), 'wood', ctx());
    build.place(spec('wall', 0, 0, 1, 0), 'wood', ctx());
    build.place(spec('floor', 0, 0, 2), 'wood', ctx({ x: 2, y: 6, z: 2 }));
    const standalone = build.place(spec('wall', 1, 1, 0, 1), 'wood', ctx());
    if (typeof base !== 'object' || typeof standalone !== 'object') throw new Error('placement failed');
    build.drainEvents();
    const boxesBefore = world.grid.boxes.filter((_, i) => !world.grid.isRemoved(i)).length;
    expect(build.damage(base.id, 1000)).toBe(true);
    const ev = build.drainEvents();
    expect(ev.filter((e) => e.type === 'removed').map((e) => (e as { reason: string }).reason).sort())
      .toEqual(['collapsed', 'collapsed', 'destroyed']);
    expect(build.pieces.size).toBe(1);
    expect(build.pieces.has(standalone.id)).toBe(true);
    expect(world.grid.boxes.filter((_, i) => !world.grid.isRemoved(i)).length).toBe(boxesBefore - 3);
  });

  it('a player can run up a ramp onto a floor at the next level', () => {
    const { world, build, ctx } = setup();
    // Ramp in cell (0, 0) rising towards -Z, floor beyond it at level 1 in cell (0, -1).
    build.place(spec('ramp', 0, 0, 0, 0), 'wood', ctx());
    build.place(spec('floor', 0, -1, 1), 'wood', ctx({ x: 2, y: 2, z: 0 }));
    const s = createCharacter(2, 0, 5.5);
    s.grounded = true;
    run(world, s, { forward: 1 }, 1.45);
    expect(s.z).toBeLessThan(-1);
    expect(s.y).toBeCloseTo(H, 1);
    expect(s.grounded).toBe(true);
  });

  it('walls stop players; floors hold them up', () => {
    const { world, build, ctx } = setup();
    build.place(spec('wall', 0, 0, 0, 0), 'wood', ctx());
    const s = createCharacter(2, 0, 2);
    s.grounded = true;
    run(world, s, { forward: 1 }, 1.5);
    expect(s.z).toBeGreaterThan(0);
    expect(s.z).toBeLessThan(0.8);
  });

  it('targets walls on the faced edge, floors and ramps in front, roofs overhead', () => {
    const feet = { x: 2, y: 0, z: 2 };
    expect(chooseBuildTarget('wall', feet, 0, 0)).toEqual(spec('wall', 0, 0, 0, 0));
    expect(chooseBuildTarget('wall', feet, Math.PI, 0)).toEqual(spec('wall', 0, 1, 0, 0));
    expect(chooseBuildTarget('wall', feet, -Math.PI / 2, 0)).toEqual(spec('wall', 1, 0, 0, 1));
    expect(chooseBuildTarget('floor', feet, 0, 0)).toEqual(spec('floor', 0, -1, 0));
    expect(chooseBuildTarget('floor', feet, 0, -1)).toEqual(spec('floor', 0, 0, 0));
    expect(chooseBuildTarget('ramp', feet, 0, 0, 2)).toEqual(spec('ramp', 0, -1, 0, 2));
    expect(chooseBuildTarget('roof', feet, 0, 0)).toEqual(spec('roof', 0, 0, 1));
    expect(chooseBuildTarget('wall', { x: 2, y: H, z: 2 }, 0, 0.8).k).toBe(2);
    // Standing right against an edge: the wall goes on the next one out.
    expect(chooseBuildTarget('wall', { x: 2, y: 0, z: 0.3 }, 0, 0)).toEqual(spec('wall', 0, -1, 0, 0));
    // On a slope a floor that would be fully underground moves up a level.
    expect(chooseBuildTarget('floor', { x: 2, y: 0, z: 2 }, 0, 0, 0, 0.38, () => 2.5).k).toBe(1);
    expect(C).toBe(4);
  });
});

describe('building inside a box', () => {
  for (const ground of [0, 0.5, 1.4, 2.0, 2.7, 3.0, 5.9]) {
    it(`walls, roof and ramp all fit when standing on ground at ${ground} m`, () => {
      const world: CollisionWorld = { terrain: { heightAt: () => ground }, grid: new ColliderGrid(8) };
      world.grid.add(aabb(400, 0, 400, 401, 1, 401));
      const b = new BuildSystem(world, 1);
      const feet = { x: 2, y: ground, z: 2 };
      const ctx: PlaceContext = {
        owner: 1, eye: { x: 2, y: ground + 1.55, z: 2 }, materials: { wood: 500, stone: 500, metal: 500 },
        bodies: [characterBox(2, ground, 2, PLAYER.standHeight)],
      };
      const has = (k: string) => b.pieceInSlot(k) !== undefined;
      const target = (t: PieceSpec['type'], yaw: number) => chooseBuildTarget(t, feet, yaw, 0, 0, PLAYER.radius, () => ground, has);
      for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) expect(typeof b.place(target('wall', yaw), 'wood', ctx)).toBe('object');
      for (const p of b.pieces.values()) {
        // Every wall reaches at least 1.6 m above the player's feet and down to the ground.
        expect(p.bounds.maxY - ground).toBeGreaterThanOrEqual(1.6 - 1e-9);
        expect(Math.min(p.bounds.minY, p.skirt?.minY ?? Infinity)).toBeLessThanOrEqual(ground + 0.01);
      }
      expect(b.check(target('roof', 0), 'wood', ctx)).toBeNull();
      const ramp = target('ramp', 0);
      expect([ramp.i, ramp.j]).toEqual([0, 0]); // inside the box, not outside it
      const placed = b.place(ramp, 'wood', ctx);
      expect(typeof placed).toBe('object');
      expect(b.check(target('roof', 0), 'wood', ctx)).toBeNull(); // the roof sits on the walls, above the ramp
    });
  }
});

describe('harvesting', () => {
  it('trees give wood, then disappear from collision when used up', () => {
    const map = createGameMap();
    const nodes = new ResourceNodes(map, map.grid);
    const materials: Materials = { wood: 0, stone: 0, metal: 0 };
    const tree = map.firstTreePart;
    expect(nodes.kindOf(tree)).toBe('trunk');
    expect(nodes.kindOf(0)).toBeNull(); // building foundation
    let hits = 0;
    let r;
    do { r = nodes.hit(tree, PICKAXE.damage, materials); hits++; } while (r && !r.destroyed && hits < 50);
    expect(hits).toBe(4);
    expect(materials.wood).toBe(48);
    expect(map.grid.isRemoved(tree)).toBe(true);
    expect(nodes.drainRemoved()).toEqual([tree]);
    expect(nodes.hit(tree, PICKAXE.damage, materials)).toBeNull();
    expect(nodes.kindOf(map.firstRockPart)).toBe('rock');
    expect(nodes.kindOf(map.firstCratePart)).toBe('crate');
  });

  it('building walls give material by finish, can be knocked down, foundations and glass cannot', () => {
    const map = createGameMap();
    const nodes = new ResourceNodes(map, map.grid);
    const materials: Materials = { wood: 0, stone: 0, metal: 0 };
    const wallIdx = map.parts.findIndex((p) => p.kind === 'wall' && map.buildings[p.building!].wallSurface === 'metal_siding');
    expect(wallIdx).toBeGreaterThanOrEqual(0);
    expect(nodes.kindOf(map.parts.findIndex((p) => p.kind === 'foundation'))).toBeNull();
    expect(nodes.kindOf(map.parts.findIndex((p) => p.kind === 'glass'))).toBeNull();
    let r;
    let hits = 0;
    do { r = nodes.hit(wallIdx, PICKAXE.damage, materials); hits++; } while (r && !r.destroyed && hits < 50);
    expect(hits).toBe(4);
    expect(materials.metal).toBe(40);
    expect(map.grid.isRemoved(wallIdx)).toBe(true);
    const brick = map.parts.findIndex((p) => p.kind === 'wall' && map.buildings[p.building!].wallSurface === 'brick');
    expect(nodes.hit(brick, PICKAXE.damage, materials)?.material).toBe('stone');
  });

  it('caps materials at the carry limit', () => {
    const map = createGameMap();
    const nodes = new ResourceNodes(map, map.grid);
    const materials: Materials = { wood: BUILD.maxMaterial - 5, stone: 0, metal: 0 };
    expect(nodes.hit(map.firstTreePart, PICKAXE.damage, materials)?.gained).toBe(5);
    expect(materials.wood).toBe(BUILD.maxMaterial);
  });
});
