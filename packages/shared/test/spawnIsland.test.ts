import { describe, expect, it } from 'vitest';
import { Match, MAX_HEALTH, PLAYER, SPAWN_ISLAND, onSpawnIsland } from '../src/index.ts';

describe('spawn island', () => {
  it('players wait on the island, warm-up guns do no damage, and the island is cleared at the drop', () => {
    const m = new Match({ dev: true, warmupSeconds: null, seed: 4 });
    const a = m.addPlayer('a', 'A');
    const b = m.addPlayer('b', 'B');
    expect(onSpawnIsland(a.state.x, a.state.z)).toBe(true);
    expect(m.map.terrain.heightAt(SPAWN_ISLAND.x, SPAWN_ISLAND.z)).toBeGreaterThan(2);
    for (let i = 0; i < 30; i++) m.tick();
    const rack = [...m.pickups.values()].filter((pk) => onSpawnIsland(pk.x, pk.z));
    expect(rack.length).toBeGreaterThanOrEqual(9);

    // A warm-up shot that hits does nothing.
    m.devCommand('a', { op: 'arm' });
    m.devCommand('b', { op: 'teleport', x: a.state.x + 6, z: a.state.z });
    for (let i = 0; i < 20; i++) m.tick();
    const ox = a.state.x, oy = a.state.y + PLAYER.eyeHeight + 0.2, oz = a.state.z;
    const dx = b.state.x - ox, dy = b.state.y + 1 - oy, dz = b.state.z - oz, l = Math.hypot(dx, dy, dz);
    m.requestFire('a', { ox, oy, oz, dx: dx / l, dy: dy / l, dz: dz / l });
    expect(b.health).toBe(MAX_HEALTH);

    m.startBattle(true);
    expect([...m.pickups.values()].some((pk) => onSpawnIsland(pk.x, pk.z, 25))).toBe(false);
    expect(a.slots.every((s) => s === null)).toBe(true);
    expect(a.inBus).toBe(true);
  });
});
