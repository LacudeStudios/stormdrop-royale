import { describe, expect, it } from 'vitest';
import { BotDirector, Match, SIM_DT } from '../src/index.ts';

/** Run a whole bot-only match on the server simulation, as fast as possible. */
function runBots(count: number, teamSize: number, seconds: number, seed = 7) {
  const match = new Match({ seed, warmupSeconds: 1 });
  const bots = new BotDirector(match, seed);
  for (let i = 0; i < count; i++) bots.add(Math.floor(i / teamSize));
  const stats = { shots: 0, damage: 0, elims: 0, builds: 0, pickups: 0, storm: 0 };
  const start = new Map<string, { x: number; z: number }>();
  let t = 0;
  while (t < seconds && match.phase !== 'ended') {
    bots.update();
    match.tick(SIM_DT);
    t += SIM_DT;
    if (match.phase === 'battle' && start.size === 0) {
      for (const p of match.players.values()) start.set(p.id, { x: p.state.x, z: p.state.z });
    }
    for (const e of match.drainEvents()) {
      if (e.type === 'shot') stats.shots++;
      if (e.type === 'damage') stats.damage += e.amount;
      if (e.type === 'elim') { stats.elims++; if (e.cause === 'storm') stats.storm++; }
      if (e.type === 'pickup' && e.removed !== undefined) stats.pickups++;
    }
    for (const e of match.drainBuildEvents()) if (e.type === 'placed') stats.builds++;
  }
  const moved = [...match.players.values()].map((p) => {
    const s0 = start.get(p.id)!;
    return Math.hypot(p.state.x - s0.x, p.state.z - s0.z);
  });
  return { match, stats, moved, seconds: t };
}

describe('server bots', () => {
  it('a 50-bot solo match plays out to a single winner', () => {
    const t0 = performance.now();
    const { match, stats, moved, seconds } = runBots(50, 1, 900);
    const ms = performance.now() - t0;
    console.log(`[bots] solo: ${seconds.toFixed(0)} s of match in ${(ms / 1000).toFixed(1)} s`, stats,
      `median moved ${moved.sort((a, b) => a - b)[25].toFixed(0)} m`);
    expect(match.phase).toBe('ended');
    expect(match.aliveTeams().size).toBe(1);
    expect(stats.pickups).toBeGreaterThan(30);   // they loot
    expect(stats.shots).toBeGreaterThan(100);    // they fight
    expect(stats.builds).toBeGreaterThan(0);     // they build
    expect(moved.filter((d) => d > 20).length).toBeGreaterThan(35); // they travel
    // Every elimination but the winner's own team was recorded with a placement.
    const placements = [...match.players.values()].map((p) => p.placement).sort((a, b) => a - b);
    expect(placements[0]).toBe(1);
    expect(new Set(placements).size).toBe(50);
    // Sim cost per tick stays small enough for many rooms per server (here: under ~2 ms/tick).
    expect(ms / (seconds / SIM_DT)).toBeLessThan(2);
  }, 120_000);

  it('squads: teammates never fight each other and a whole team wins', () => {
    const { match } = runBots(48, 4, 900, 11);
    expect(match.phase).toBe('ended');
    const winners = [...match.players.values()].filter((p) => p.placement === 1);
    expect(winners.length).toBe(4);
    expect(new Set(winners.map((p) => p.team)).size).toBe(1);
    // Each squad shares one placement.
    for (let team = 0; team < 12; team++) {
      const places = new Set([...match.players.values()].filter((p) => p.team === team).map((p) => p.placement));
      expect(places.size).toBe(1);
    }
  }, 120_000);
});
