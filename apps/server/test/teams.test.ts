import { describe, expect, it } from 'vitest';
import { capacity, planTeams } from '../src/matchmaking/teams.ts';

const g = (id: string, n: number, since = 0) => ({ id, members: Array.from({ length: n }, (_, i) => `${id}${i}`), since });

describe('matchmaking team plans', () => {
  it('solo: one player per team, bots fill to 50', () => {
    const p = planTeams([g('a', 1), g('b', 1)], 'solo');
    expect(p.teams).toEqual([['a0'], ['b0']]);
    expect(p.bots.reduce((a, b) => a + b, 0)).toBe(48);
    expect(p.bots.length).toBe(50);
  });

  it('never splits a party and fills incomplete teams with other groups', () => {
    const p = planTeams([g('solo1', 1, 1), g('party3', 3, 2), g('duo', 2, 3), g('solo2', 1, 4)], 'squads');
    for (const id of ['party3', 'duo']) {
      const team = p.teams.findIndex((t) => t.includes(`${id}0`));
      expect(p.teams[team]).toEqual(expect.arrayContaining(p.teams[team].filter((m) => m.startsWith(id))));
      expect(p.teams.filter((t) => t.some((m) => m.startsWith(id))).length).toBe(1);
    }
    // 3 + 1 and 2 + 1 make two teams; bots fill the rest (12 squads = 48 seats).
    expect(p.teams.length).toBe(2);
    expect(p.teams.map((t) => t.length).sort()).toEqual([3, 4]);
    expect(p.teams.flat().length + p.bots.reduce((a, b) => a + b, 0)).toBe(48);
  });

  it('trios hold 48 (whole teams), extra groups wait for the next match', () => {
    expect(capacity('trios')).toBe(48);
    const many = Array.from({ length: 20 }, (_, i) => g(`t${i}`, 3, i));
    const p = planTeams(many, 'trios');
    expect(p.teams.length).toBe(16);
    expect(p.leftover.map((x) => x.id)).toEqual(['t16', 't17', 't18', 't19']);
    expect(p.bots.every((b) => b === 0)).toBe(true);
  });

  it('rejects groups bigger than the team size', () => {
    const p = planTeams([g('big', 3)], 'duos');
    expect(p.teams).toEqual([]);
    expect(p.leftover[0].id).toBe('big');
  });
  it('no fill: a party keeps its team to itself (no strangers, no bots)', () => {
    const duo = { ...g('duo', 2, 1), fill: false };
    const p = planTeams([duo, g('solo', 1, 2), g('solo2', 1, 3)], 'squads');
    const mine = p.teams.findIndex((t) => t.includes('duo0'));
    expect(p.teams[mine]).toEqual(['duo0', 'duo1']);
    expect(p.bots[mine]).toBe(0);
    // Others still share a team and get bots.
    const other = p.teams.findIndex((t) => t.includes('solo0'));
    expect(p.teams[other]).toContain('solo20');
    expect(p.bots[other]).toBe(2);
  });
});
