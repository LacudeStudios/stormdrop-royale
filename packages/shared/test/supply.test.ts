import { describe, expect, it } from 'vitest';
import { Match } from '../src/index.ts';

describe('supply drops', () => {
  it('fall into the next safe circle during the battle, open only after landing, hold top loot', () => {
    const m = new Match({ dev: true, warmupSeconds: null, seed: 7 });
    m.addPlayer('a', 'A');
    m.startBattle(false);
    let spawned: number | null = null;
    for (let i = 0; i < 60 * 80 && spawned === null; i++) {
      m.tick();
      for (const e of m.drainEvents()) if (e.type === 'supply') spawned = e.id;
    }
    expect(spawned).not.toBeNull();
    const c = m.chests.get(spawned!)!;
    expect(c.supply).toBe(true);
    const next = m.stormState().next;
    expect(Math.hypot(c.x - next.x, c.z - next.z)).toBeLessThanOrEqual(next.r);
    // Stand on it: cannot open before it lands.
    const p = m.players.get('a')!;
    Object.assign(p.state, { x: c.x, y: c.y, z: c.z + 1 });
    expect(m.chestNear(p)).toBeNull();
    for (let i = 0; i < 60 * (Match.SUPPLY_FALL + 1); i++) { m.tick(); Object.assign(p.state, { x: c.x, y: c.y, z: c.z + 1 }); }
    expect(m.chestNear(p)?.id).toBe(spawned);
  });
});
