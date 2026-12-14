import { describe, expect, it } from 'vitest';
import { chooseBuildTarget, EMPTY_INPUT, INPUT_BURST, Match, packInput, PICKAXE, SIM_DT, type InputFrame } from '../src/index.ts';

const run = (seq: number, yaw = 0): InputFrame => packInput(seq, { ...EMPTY_INPUT, forward: 1, yaw }, yaw);

describe('authoritative match', () => {
  const match = new Match({ dev: true });

  it('moves a player only as fast as server ticks allow (no speed hack)', () => {
    const p = match.addPlayer('a', 'A');
    for (let t = 0; t < 30; t++) match.tick(); // settle on the ground
    const x0 = p.state.x, z0 = p.state.z;
    // A cheating client sends 2 s of input at once, then the server runs 0.5 s.
    const frames: InputFrame[] = [];
    for (let i = 1; i <= 30; i++) frames.push(run(i));
    match.queueInputs('a', frames);
    for (let t = 0; t < 10; t++) match.tick();
    const moved = Math.hypot(p.state.x - x0, p.state.z - z0);
    // 10 ticks + the burst allowance, never all 30 frames.
    expect(p.ack).toBeLessThanOrEqual(10 + INPUT_BURST);
    expect(moved).toBeLessThan((10 + INPUT_BURST) * SIM_DT * 8.5);
  });

  it('ignores resent and out-of-order frames', () => {
    const p = match.players.get('a')!;
    const ack = p.ack;
    match.queueInputs('a', [run(ack), run(ack - 3)]);
    expect(p.queue.every((f) => f[0] > ack)).toBe(true);
  });

  it('keeps applying gravity when a client stops sending input', () => {
    const p = match.players.get('a')!;
    match.devCommand('a', { op: 'teleport', x: p.state.x, z: p.state.z });
    p.state.y += 5;
    p.queue.length = 0;
    for (let t = 0; t < 120; t++) match.tick();
    expect(p.state.grounded).toBe(true);
  });

  it('validates building on the server: materials, reach, support', () => {
    match.devCommand('a', { op: 'teleport', x: -210, z: 26 }); // open grass
    for (let t = 0; t < 30; t++) match.tick();
    const p = match.players.get('a')!;
    const s = p.state;
    const spec = chooseBuildTarget('wall', s, 0, 0, 0, 0.38, (x, z) => match.world.terrain.heightAt(x, z));
    expect(match.requestBuild('a', { spec, material: 'wood' })).toBe('Not enough materials');
    match.devCommand('a', { op: 'fill' });
    expect(match.requestBuild('a', { spec: { ...spec, i: spec.i + 40 }, material: 'wood' })).toBe('Too far away');
    expect(match.requestBuild('a', { spec, material: 'wood' })).toBeNull();
    expect(p.materials.wood).toBe(490);
    expect(match.drainBuildEvents().map((e) => e.type)).toEqual(['placed']);
    // Same slot again (after the rate limit) is occupied.
    for (let t = 0; t < 10; t++) match.tick();
    expect(match.requestBuild('a', { spec, material: 'stone' })).toBe('Something is already built here');
  });

  it('pickaxe swings are rate limited and damage what the aim ray hits', () => {
    const p = match.players.get('a')!;
    const piece = [...match.build.pieces.values()][0];
    const c = { x: (piece.bounds.minX + piece.bounds.maxX) / 2, z: (piece.bounds.minZ + piece.bounds.maxZ) / 2 };
    const s = p.state;
    const eye = { x: s.x, y: s.y + 1.2, z: s.z };
    const d = { x: c.x - eye.x, y: 0, z: c.z - eye.z };
    const aim = { ox: eye.x, oy: eye.y, oz: eye.z, dx: d.x, dy: d.y, dz: d.z };
    const before = piece.health;
    expect(match.requestSwing('a', aim)?.kind).toBe('piece');
    expect(match.requestSwing('a', aim)).toBeNull(); // too soon
    expect(piece.health).toBeCloseTo(before - PICKAXE.damage, 5);
    // A ray claimed from far away is refused.
    for (let t = 0; t < 40; t++) match.tick();
    expect(match.requestSwing('a', { ...aim, ox: aim.ox + 50 })).toBeNull();
  });

  it('dev commands do nothing on a public match', () => {
    const pub = new Match();
    const q = pub.addPlayer('x', 'X');
    pub.devCommand('x', { op: 'fill' });
    expect(q.materials.wood).toBe(0);
  });
});
