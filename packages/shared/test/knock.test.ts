import { describe, expect, it } from 'vitest';
import { AMMO_MAX, DOWNED, Match, SIM_DT, type MatchPlayer } from '../src/index.ts';

/** Team 0: one player. Team 1: two players standing together. */
function setup() {
  const m = new Match({ dev: true, warmupSeconds: null, seed: 11 });
  const a = m.addPlayer('a', 'A', { team: 0 });
  const b = m.addPlayer('b', 'B', { team: 1 });
  const c = m.addPlayer('c', 'C', { team: 1 });
  m.startBattle();
  m.devCommand('a', { op: 'teleport', x: -230, z: 20 });
  m.devCommand('b', { op: 'teleport', x: -220, z: 26 });
  m.devCommand('c', { op: 'teleport', x: -219, z: 26 });
  for (let i = 0; i < 40; i++) m.tick();
  m.drainEvents();
  const hit = (q: MatchPlayer, amount: number) =>
    (m as unknown as { applyDamage(q: MatchPlayer, by: MatchPlayer, n: number, head: boolean, cause: string, at: number[]): void })
      .applyDamage(q, a, amount, false, 'ar', [0, 0, 0]);
  return { m, a, b, c, hit };
}

describe('knocked and revive (team modes)', () => {
  it('a player with a standing teammate is knocked, not eliminated', () => {
    const { m, b, hit } = setup();
    hit(b, 500);
    expect(b.alive).toBe(true);
    expect(b.downed).toBe(true);
    expect(b.health).toBe(DOWNED.health);
    expect(m.drainEvents().some((e) => e.type === 'knock' && e.victim === 'b')).toBe(true);
    // Knocked players can't fight.
    expect(m.requestBuild('b', { spec: { type: 'wall', i: 0, j: 0, k: 0, dir: 0 }, material: 'wood' } as never)).toBe('You are knocked');
  });

  it('a teammate next to them revives them in 5 s', () => {
    const { m, b, c, hit } = setup();
    hit(b, 500);
    expect(m.requestInteract('c')).toBeNull();
    expect(c.reviving).toBe('b');
    for (let t = 0; t < (DOWNED.reviveSeconds - 0.5) / SIM_DT; t++) m.tick();
    expect(b.downed).toBe(true);
    expect(m.reviveProgress('b')).toBeGreaterThan(0.8);
    for (let t = 0; t < 1 / SIM_DT; t++) m.tick();
    expect(b.downed).toBe(false);
    expect(b.health).toBe(DOWNED.revivedHealth);
  });

  it('knocked players bleed out, credited to whoever knocked them', () => {
    const { m, a, b, hit } = setup();
    hit(b, 500);
    for (let t = 0; t < (DOWNED.health / DOWNED.bleedPerSecond + 1) / SIM_DT; t++) m.tick();
    expect(b.alive).toBe(false);
    expect(a.eliminations).toBe(1);
  });

  it('when the last teammate standing goes down, the whole team is out', () => {
    const { m, b, c, hit } = setup();
    hit(b, 500);
    hit(c, 500);
    expect(b.alive).toBe(false);
    expect(c.alive).toBe(false);
    expect(m.phase).toBe('ended');
  });

  it('solo players are eliminated straight away', () => {
    const { a, hit } = setup();
    hit(a, 500);
    expect(a.alive).toBe(false);
  });
});

describe('chests', () => {
  it('opening a chest spills a weapon, ammo, a heal and materials, once', () => {
    const m = new Match({ dev: true, warmupSeconds: null, seed: 11 });
    const a = m.addPlayer('a', 'A');
    m.startBattle();
    expect(m.chests.size).toBeGreaterThan(20);
    const c = [...m.chests.values()][0];
    a.state.x = c.x + 1; a.state.y = c.y; a.state.z = c.z;
    const before = m.pickups.size;
    expect(m.requestInteract('a')).toBeNull();
    expect(c.open).toBe(true);
    expect(m.pickups.size).toBe(before + 4);
    expect(m.drainEvents().some((e) => e.type === 'chest')).toBe(true);
    // Already open: E now picks up the loot instead of opening it again.
    expect(m.chestNear(a)).toBeNull();
  });
});

describe('dropping', () => {
  it('drops a slot, ammo and materials on the floor, and refuses junk', () => {
    const m = new Match({ dev: true, warmupSeconds: null, seed: 3 });
    const a = m.addPlayer('a', 'A');
    m.devCommand('a', { op: 'arm' });
    m.devCommand('a', { op: 'fill' });
    const slot = a.slots.findIndex((s) => s && s.id === 'ar');
    expect(slot).toBeGreaterThanOrEqual(0);
    const mag = a.slots[slot]!.mag;
    const ammo = a.ammo.medium;
    const before = m.pickups.size;
    m.requestDrop('a', { slot });
    expect(a.slots[slot]).toBeNull();
    expect(a.ammo.medium).toBe(Math.min(ammo + mag, AMMO_MAX.medium));
    m.requestDrop('a', { ammo: 'shells' });
    expect(a.ammo.shells).toBe(0);
    const wood = a.materials.wood;
    m.requestDrop('a', { material: 'wood' });
    expect(a.materials.wood).toBe(wood - 30);
    expect(m.pickups.size).toBe(before + 3);
    // Nonsense requests change nothing.
    m.requestDrop('a', { slot: 99 });
    m.requestDrop('a', { ammo: 'plasma' });
    m.requestDrop('a', 'hello');
    expect(m.pickups.size).toBe(before + 3);
  });
});
