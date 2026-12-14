import { describe, expect, it } from 'vitest';
import { Match, MAX_HEALTH, PLAYER, SIM_DT, STORM_PHASES, WEAPONS, type MatchPlayer } from '../src/index.ts';

/** Two players `dist` metres apart on open ground, facing each other along X. */
function duel(dist = 10) {
  const m = new Match({ dev: true, warmupSeconds: null, seed: 7 });
  const a = m.addPlayer('a', 'A');
  const b = m.addPlayer('b', 'B');
  m.startBattle();
  const place = (p: MatchPlayer, x: number) => {
    m.devCommand(p.id, { op: 'teleport', x, z: 26 });
  };
  place(a, -230);
  place(b, -230 + dist);
  for (let i = 0; i < 40; i++) m.tick();
  m.devCommand('a', { op: 'arm' });
  m.drainEvents();
  return { m, a, b };
}

/** Aim from A's camera (behind its head) at a point on B. */
function aimAt(a: MatchPlayer, b: MatchPlayer, heightOnB: number) {
  const ox = a.state.x, oy = a.state.y + PLAYER.eyeHeight + 0.2, oz = a.state.z;
  const tx = b.state.x, ty = b.state.y + heightOnB, tz = b.state.z;
  return { ox, oy, oz, dx: tx - ox, dy: ty - oy, dz: tz - oz };
}

const norm = (r: ReturnType<typeof aimAt>) => {
  const l = Math.hypot(r.dx, r.dy, r.dz);
  return { ...r, dx: r.dx / l, dy: r.dy / l, dz: r.dz / l };
};

describe('combat', () => {
  it('a rifle body shot does its damage; a headshot does more', () => {
    const { m, a, b } = duel(10);
    const r = m.requestFire('a', norm(aimAt(a, b, 1.0)));
    expect(r?.kind).toBe('player');
    expect(b.health).toBe(MAX_HEALTH - WEAPONS.ar.damage);
    for (let i = 0; i < 20; i++) m.tick();
    m.requestFire('a', norm(aimAt(a, b, 1.7)));
    expect(MAX_HEALTH - WEAPONS.ar.damage - b.health).toBe(Math.round(WEAPONS.ar.damage * WEAPONS.ar.headMultiplier));
  });

  it('shields absorb damage first', () => {
    const { m, a, b } = duel(10);
    b.shield = 50;
    m.requestFire('a', norm(aimAt(a, b, 1.0)));
    expect(b.shield).toBe(50 - WEAPONS.ar.damage);
    expect(b.health).toBe(MAX_HEALTH);
  });

  it('enforces fire rate, magazine size and reload', () => {
    const { m, a, b } = duel(10);
    const aim = norm(aimAt(a, b, 1.0));
    expect(m.requestFire('a', aim)).not.toBeNull();
    expect(m.requestFire('a', aim)).toBeNull(); // same tick: too fast
    const ar = a.slots[0]!;
    expect(ar.mag).toBe(WEAPONS.ar.magazine - 1);
    ar.mag = 0;
    for (let i = 0; i < 30; i++) m.tick();
    expect(m.requestFire('a', aim)).toBeNull(); // empty: starts reloading
    expect(a.reloadUntil).toBeGreaterThan(0);
    for (let i = 0; i < Math.ceil(WEAPONS.ar.reloadTime / SIM_DT) + 2; i++) m.tick();
    expect(ar.mag).toBe(WEAPONS.ar.magazine);
  });

  it('a built wall between players stops bullets and takes the damage', () => {
    const { m, a, b } = duel(10);
    m.devCommand('a', { op: 'fill' });
    // A wall across X halfway: dir 1 runs along Z at x = i * 4.
    const midX = (a.state.x + b.state.x) / 2;
    const i = Math.round(midX / 4);
    const k = Math.floor((a.state.y + 1.6) / 3.2);
    const err = m.requestBuild('a', { spec: { type: 'wall', i, j: Math.floor(a.state.z / 4), k, dir: 1 }, material: 'metal' });
    expect(err).toBeNull();
    expect(i * 4).toBeGreaterThan(a.state.x);
    expect(i * 4).toBeLessThan(b.state.x);
    for (let t = 0; t < 30; t++) m.tick();
    const r = m.requestFire('a', norm(aimAt(a, b, 1.0)));
    expect(r?.kind).toBe('piece');
    expect(b.health).toBe(MAX_HEALTH);
  });

  it('lag compensation: hits where the shooter saw the target', () => {
    const { m, a, b } = duel(12);
    // B was standing still for a while, then moves 3 m sideways in one go (as seen 200 ms later).
    const aim = norm(aimAt(a, b, 1.0));
    b.state.z += 3;
    m.tick();
    // Without rewind it misses; with 200 ms of lag compensation it hits.
    expect(m.requestFire('a', aim, 0)?.kind).not.toBe('player');
    for (let i = 0; i < 12; i++) m.tick();
    // Re-place B's history so 200 ms ago it was at the aimed spot.
    const before = b.health;
    b.history.forEach((h) => { h.z = aim.oz + aim.dz * 12; });
    expect(m.requestFire('a', aim, 200)?.kind).toBe('player');
    expect(b.health).toBeLessThan(before);
  });

  it('elimination drops loot, credits the shooter and ends the match', () => {
    const { m, a, b } = duel(6);
    b.health = 10;
    m.requestFire('a', norm(aimAt(a, b, 1.0)));
    expect(b.alive).toBe(false);
    expect(b.placement).toBe(2);
    expect(a.eliminations).toBe(1);
    expect(m.phase).toBe('ended');
    expect(a.placement).toBe(1);
    const ev = m.drainEvents();
    expect(ev.find((e) => e.type === 'elim')).toMatchObject({ victim: 'b', killer: 'a', placement: 2 });
    expect(ev.find((e) => e.type === 'over')).toMatchObject({ winnerTeam: a.team });
  });

  it('teammates cannot hurt each other and a team wins together', () => {
    const m = new Match({ dev: true, warmupSeconds: null, seed: 3 });
    const a = m.addPlayer('a', 'A', { team: 1 });
    const b = m.addPlayer('b', 'B', { team: 1 });
    const c = m.addPlayer('c', 'C', { team: 2 });
    m.startBattle();
    m.devCommand('a', { op: 'teleport', x: -230, z: 26 });
    m.devCommand('b', { op: 'teleport', x: -222, z: 26 });
    for (let i = 0; i < 40; i++) m.tick();
    m.devCommand('a', { op: 'arm' });
    m.requestFire('a', norm(aimAt(a, b, 1.0)));
    expect(b.health).toBe(MAX_HEALTH);
    m.removePlayer('c'); // last enemy leaves mid-battle: counts as eliminated
    expect(c.placement).toBe(2);
    expect(m.phase).toBe('ended');
    expect(m.winnerTeam).toBe(1);
  });

  it('the storm hurts players outside the circle once a second', () => {
    const { m, b } = duel(10);
    // Fast-forward into the first shrink, then put B far outside.
    m.battleStart = m.time - (STORM_PHASES[0].wait + STORM_PHASES[0].shrink + 1);
    const st = m.stormState();
    const far = { x: st.current.x + st.current.r + 30, z: st.current.z };
    m.devCommand('b', { op: 'teleport', x: Math.max(-380, Math.min(380, far.x)), z: far.z });
    const h0 = b.health;
    for (let i = 0; i < 125; i++) m.tick(); // ~2 s
    expect(h0 - b.health).toBeGreaterThanOrEqual(STORM_PHASES[1].dps);
  });

  it('loot: items need E, ammo is picked up by walking over it', () => {
    const m = new Match({ dev: true, warmupSeconds: null, seed: 5 });
    expect(m.pickups.size).toBeGreaterThan(60);
    const p = m.addPlayer('a', 'A');
    m.startBattle();
    m.devCommand('a', { op: 'teleport', x: -230, z: 26 });
    for (let i = 0; i < 40; i++) m.tick();
    const s = p.state;
    m.addPickup({ item: 'shotgun', count: 1 }, s.x + 0.8, s.y, s.z);
    m.addPickup({ ammo: 'shells', count: 8 }, s.x - 0.5, s.y, s.z);
    m.tick();
    expect(p.ammo.shells).toBe(8);
    expect(p.slots[0]).toBeNull();
    expect(m.requestInteract('a')).toBeNull();
    expect(p.slots[0]?.id).toBe('shotgun');
    expect(p.slots[0]?.mag).toBe(WEAPONS.shotgun.magazine);
    expect(p.selected).toBe(0);
  });

  it('consumables heal over time, capped', () => {
    const m = new Match({ dev: true, warmupSeconds: null, seed: 5 });
    const p = m.addPlayer('a', 'A');
    m.startBattle();
    p.health = 40;
    p.slots[1] = { id: 'bandage', count: 2, mag: 0 };
    m.requestEquip('a', 1);
    for (let i = 0; i < 20; i++) m.tick();
    m.requestFire('a', { ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: -1 });
    expect(p.useUntil).toBeGreaterThan(0);
    for (let i = 0; i < 4 * 60; i++) m.tick();
    expect(p.health).toBe(55);
    expect(p.slots[1]?.count).toBe(1);
  });

  it('players who join after the drop only watch', () => {
    const m = new Match({ warmupSeconds: null, seed: 1 });
    m.addPlayer('a', 'A');
    m.addPlayer('b', 'B');
    m.startBattle();
    const late = m.addPlayer('c', 'C');
    expect(late.alive).toBe(false);
    expect(late.placement).toBe(-1);
  });
});
