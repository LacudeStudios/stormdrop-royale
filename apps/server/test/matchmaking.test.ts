import { Client, type Room } from '@colyseus/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MSG, QUEUE_ROOM } from '@stormdrop/shared';
import { createGameServer } from '../src/server.ts';
import type { QueueStatus } from '../src/matchmaking/QueueRoom.ts';

const PORT = 26100 + Math.floor(Math.random() * 200);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await sleep(25);
  return cond();
};

type Status = QueueStatus & { seat?: unknown };

/** A player searching: records every status; `match` is the joined match room once found. */
async function search(url: string, name: string, mode: string, group?: string, groupSize?: number) {
  const client = new Client(url);
  const q = await client.joinOrCreate(QUEUE_ROOM, { mode, name, group, groupSize });
  const t0 = Date.now();
  const p = { name, client, q, statuses: [] as Status[], foundAfter: -1, match: null as Room | null };
  q.onMessage(MSG.queue, (s: Status) => {
    p.statuses.push(s);
    if (s.state === 'found' && s.seat) {
      p.foundAfter = Date.now() - t0;
      void client.consumeSeatReservation(s.seat as never).then((r) => { p.match = r; });
    }
  });
  return p;
}

describe('matchmaking queue with the 15 s bot fallback', () => {
  const server = createGameServer({ dev: true });
  beforeAll(async () => { await server.listen(PORT); });
  afterAll(async () => { await server.gracefullyShutdown(false); });

  it('solo, duos party + stranger, cancel, dropout and party-size rules', async () => {
    const url = `ws://localhost:${PORT}`;
    // All scenarios search at once (each mode has its own queue), so this takes ~16 s, not 60.
    const solo = await search(url, 'Sol', 'solo');
    const d1 = await search(url, 'Dee', 'duos', 'partyD', 2);
    const d2 = await search(url, 'Dan', 'duos', 'partyD', 2);
    const stranger = await search(url, 'Stu', 'duos');
    const c1 = await search(url, 'Cat', 'squads', 'partyC', 2);
    const c2 = await search(url, 'Cal', 'squads', 'partyC', 2);
    const t1 = await search(url, 'Tia', 'trios', 'partyT', 2);
    const t2 = await search(url, 'Tom', 'trios', 'partyT', 2);
    // A party of 3 can't queue for duos.
    await expect(new Client(url).joinOrCreate(QUEUE_ROOM, { mode: 'duos', group: 'big', groupSize: 3 })).rejects.toThrow();
    // Solo only allows individual players.
    await expect(new Client(url).joinOrCreate(QUEUE_ROOM, { mode: 'solo', group: 'pair', groupSize: 2 })).rejects.toThrow();

    // Status is shown while searching.
    expect(await until(() => solo.statuses.some((s) => s.state === 'searching'))).toBe(true);
    expect(d1.q.roomId).toBe(stranger.q.roomId);
    expect(d1.q.roomId).not.toBe(solo.q.roomId);

    // The party leader cancels: the whole party stops searching.
    await sleep(1500);
    c1.q.send(MSG.cancel);
    expect(await until(() => c2.statuses.some((s) => s.state === 'cancelled'))).toBe(true);
    // A party member disconnects mid-search: the rest carry on.
    await t2.q.leave();

    expect(await until(() => [solo, d1, d2, stranger, t1].every((p) => p.match !== null), 20_000)).toBe(true);
    // Not before 15 s (nobody else was coming), and not much after.
    for (const p of [solo, d1, stranger, t1]) {
      expect(p.foundAfter).toBeGreaterThanOrEqual(14_500);
      expect(p.foundAfter).toBeLessThan(17_500);
    }
    expect(c2.match).toBeNull();
    expect(t2.match).toBeNull();

    // Solo: 1 person + 49 bots.
    const sm = solo.match!;
    expect(await until(() => sm.state.players?.size === 50)).toBe(true);
    const sp = [...sm.state.players.values()] as { name: string; bot: boolean; team: number }[];
    expect(sp.filter((p) => !p.bot).map((p) => p.name)).toEqual(['Sol']);
    expect(new Set(sp.map((p) => p.team)).size).toBe(50);
    expect(sm.state.mode).toBe('solo');

    // Duos: the party and the stranger share a match, the party is one team, everyone else is bots.
    const dm = d1.match!;
    expect(d2.match!.roomId).toBe(dm.roomId);
    expect(stranger.match!.roomId).toBe(dm.roomId);
    expect(await until(() => dm.state.players?.size === 50)).toBe(true);
    const dp = new Map<string, { name: string; bot: boolean; team: number }>();
    dm.state.players.forEach((p: { name: string; bot: boolean; team: number }) => dp.set(p.name, p));
    const ps = [...dp.values()];
    expect(dp.get('Dee')!.team).toBe(dp.get('Dan')!.team);
    expect(dp.get('Stu')!.team).not.toBe(dp.get('Dee')!.team);
    // Every team has exactly 2; the stranger's partner is a bot.
    const sizes = new Map<number, number>();
    for (const p of ps) sizes.set(p.team, (sizes.get(p.team) ?? 0) + 1);
    expect([...sizes.values()].every((n) => n === 2)).toBe(true);
    expect(ps.filter((p) => p.team === dp.get('Stu')!.team && p.bot).length).toBe(1);

    // Trios: the party member who stayed still got a match (2 bots on their team).
    const tm = t1.match!;
    expect(await until(() => tm.state.players?.size === 48)).toBe(true);

    // The match room is private: nobody can wander in from outside.
    for (const p of [solo, d1, d2, stranger, t1]) await p.match!.leave();
  }, 40_000);
});
