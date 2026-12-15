import { Client, type Room } from '@colyseus/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LOBBY, LOBBY_ROOM, type PartySummary, type PartyView } from '@stormdrop/shared';
import { Accounts } from '../src/accounts/Accounts.ts';
import { openDb, type Db } from '../src/db/db.ts';
import { createGameServer } from '../src/server.ts';

const PORT = 26070 + Math.floor(Math.random() * 200);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await sleep(20);
  return cond();
};

interface Player {
  room: Room;
  id: string;
  party: () => PartyView | null;
  notices: string[];
  queued: { mode: string; group: string; size: number }[];
  list: () => PartySummary[];
}

describe('parties in the lobby (real WebSockets + in-memory Postgres)', () => {
  let db: Db;
  let accounts: Accounts;
  let server: ReturnType<typeof createGameServer>;
  beforeAll(async () => {
    db = await openDb({ dir: null });
    accounts = new Accounts(db);
    server = createGameServer({ dev: true, warmupSeconds: null, accounts });
    await server.listen(PORT);
  });
  afterAll(async () => {
    await server.gracefullyShutdown(false);
    await db.close();
  });

  async function join(name: string, token?: string): Promise<Player & { token: string }> {
    const g = token ? { token, profile: await accounts.profile((await accounts.byToken(token))!) } : await accounts.createGuest(name);
    const room = await new Client(`ws://localhost:${PORT}`).joinOrCreate(LOBBY_ROOM, { token: g.token });
    let party: PartyView | null = null;
    let list: PartySummary[] = [];
    const notices: string[] = [];
    const queued: Player['queued'] = [];
    room.onMessage(LOBBY.party, (p: PartyView) => { party = p; });
    room.onMessage(LOBBY.list, (l: PartySummary[]) => { list = l; });
    room.onMessage(LOBBY.notice, (n: { text: string }) => notices.push(n.text));
    room.onMessage(LOBBY.queue, (q: Player['queued'][0]) => queued.push(q));
    room.onMessage(LOBBY.stopQueue, () => {});
    await until(() => party !== null);
    return { room, id: g.profile.id, party: () => party, notices, queued, list: () => list, token: g.token };
  }

  it('friendly game: the leader sets teams and the party gets its own match', async () => {
    const a = await join('FrLead');
    const b = await join('FrBee');
    const seats: unknown[] = [];
    b.room.onMessage(LOBBY.seat, (m: { seat: unknown }) => seats.push(m.seat));
    a.room.onMessage(LOBBY.seat, (m: { seat: unknown }) => seats.push(m.seat));
    b.room.send(LOBBY.join, { code: a.party()!.code });
    await until(() => a.party()!.members.length === 2);
    // Only the leader can switch it on; then the two start on different teams.
    b.room.send(LOBBY.friendly, { on: true });
    await sleep(150);
    expect(a.party()!.friendly).toBe(false);
    a.room.send(LOBBY.friendly, { on: true });
    await until(() => a.party()!.friendly);
    expect(new Set(a.party()!.members.map((m) => m.team)).size).toBe(2);
    // Same team: refused (it needs two teams).
    a.room.send(LOBBY.team, { id: b.id, team: a.party()!.members.find((m) => m.leader)!.team });
    await until(() => new Set(a.party()!.members.map((m) => m.team)).size === 1);
    b.room.send(LOBBY.ready, { ready: true });
    await sleep(100);
    a.room.send(LOBBY.play);
    await until(() => a.notices.some((n) => /two teams/.test(n)));
    expect(seats.length).toBe(0);
    // Back on separate teams: both get a seat in a new match.
    // Team 4 doesn't exist until the leader adds teams.
    b.room.send(LOBBY.team, { id: b.id, team: 3 });
    await sleep(150);
    expect(new Set(a.party()!.members.map((m) => m.team)).size).toBe(1);
    a.room.send(LOBBY.teams, { count: 4 });
    await until(() => a.party()!.teams === 4);
    // A member can't move the leader, but can pick their own team.
    b.room.send(LOBBY.team, { id: a.id, team: 2 });
    await until(() => b.notices.some((n) => /Only the party leader/.test(n)));
    b.room.send(LOBBY.team, { id: b.id, team: 3 });
    await until(() => new Set(a.party()!.members.map((m) => m.team)).size === 2);
    expect(a.party()!.members.find((m) => m.id === b.id)!.team).toBe(3);
    a.room.send(LOBBY.play);
    expect(await until(() => seats.length === 2, 5000)).toBe(true);
    expect(a.queued.length).toBe(0);
    await a.room.leave();
    await b.room.leave();
  });

  it('parties above 4 can only play friendly games', async () => {
    const ps = [await join('Big0')];
    for (let i = 1; i < 6; i++) {
      const p = await join(`Big${i}`);
      p.room.send(LOBBY.join, { code: ps[0].party()!.code });
      ps.push(p);
      await until(() => ps[0].party()!.members.length === i + 1);
      if (i === 3) expect(ps[0].party()!.friendly).toBe(false);
    }
    expect(ps[0].party()!.members.length).toBe(6);
    expect(ps[0].party()!.friendly).toBe(true);
    ps[0].room.send(LOBBY.friendly, { on: false });
    await until(() => ps[0].notices.some((n) => /only play friendly/.test(n)));
    expect(ps[0].party()!.friendly).toBe(true);
    for (const p of ps) await p.room.leave();
  });

  it('rejects clients that are not signed in', async () => {
    await expect(new Client(`ws://localhost:${PORT}`).joinOrCreate(LOBBY_ROOM, {})).rejects.toBeTruthy();
  });

  it('create, codes, privacy, ready, play, leader hand-over, kick, reconnect', async () => {
    const a = await join('Lead');
    const b = await join('Bee');
    const c = await join('Cee');
    // Everyone starts in their own private party of one.
    expect(a.party()!.members.length).toBe(1);
    expect(a.party()!.privacy).toBe('private');

    // Private: not listed, can't join by id, can join by code.
    b.room.send(LOBBY.browse);
    await sleep(150);
    expect(b.list().find((p) => p.id === a.party()!.id)).toBeUndefined();
    b.room.send(LOBBY.join, { id: a.party()!.id });
    expect(await until(() => b.notices.some((n) => /private/.test(n)))).toBe(true);
    b.room.send(LOBBY.join, { code: a.party()!.code.toLowerCase() });
    expect(await until(() => a.party()!.members.length === 2)).toBe(true);
    expect(b.party()!.id).toBe(a.party()!.id);

    // Public: listed and joinable by id.
    a.room.send(LOBBY.privacy, { privacy: 'public' });
    await until(() => a.party()!.privacy === 'public');
    c.room.send(LOBBY.browse);
    expect(await until(() => c.list().some((p) => p.id === a.party()!.id))).toBe(true);
    // Only the leader changes settings.
    b.room.send(LOBBY.mode, { mode: 'squads' });
    expect(await until(() => b.notices.some((n) => /leader/.test(n)))).toBe(true);
    c.room.send(LOBBY.join, { id: a.party()!.id });
    expect(await until(() => a.party()!.members.length === 3)).toBe(true);

    // Play: too big for solo, then waits for ready members, then queues everyone together.
    a.room.send(LOBBY.play);
    expect(await until(() => a.notices.some((n) => /too big/.test(n)))).toBe(true);
    a.room.send(LOBBY.mode, { mode: 'squads' });
    await until(() => a.party()!.mode === 'squads');
    a.room.send(LOBBY.play);
    expect(await until(() => a.notices.some((n) => /ready up/.test(n)))).toBe(true);
    b.room.send(LOBBY.ready, { ready: true });
    c.room.send(LOBBY.ready, { ready: true });
    await until(() => a.party()!.members.every((m) => m.ready));
    a.room.send(LOBBY.play);
    expect(await until(() => a.queued.length === 1 && b.queued.length === 1 && c.queued.length === 1)).toBe(true);
    expect(new Set([a, b, c].map((p) => p.queued[0].group)).size).toBe(1);
    expect(a.queued[0]).toMatchObject({ mode: 'squads', size: 3 });
    expect(a.party()!.status).toBe('searching');
    a.room.send(LOBBY.cancel);
    expect(await until(() => a.party()!.status === 'idle')).toBe(true);

    // The leader leaves: the next member leads.
    const partyId = a.party()!.id;
    a.room.send(LOBBY.leave);
    expect(await until(() => b.party()!.members.length === 2 && b.party()!.members.find((m) => m.id === b.id)!.leader)).toBe(true);
    expect(await until(() => a.party()!.id !== partyId)).toBe(true);

    // The new leader kicks Cee, who gets a party of their own.
    b.room.send(LOBBY.kick, { id: c.id });
    expect(await until(() => b.party()!.members.length === 1)).toBe(true);
    expect(await until(() => c.notices.some((n) => /removed/.test(n)) && c.party()!.id !== partyId)).toBe(true);

    // A dropped connection keeps the place; coming back rejoins the same party.
    const d = await join('Dee');
    d.room.send(LOBBY.join, { code: b.party()!.code });
    expect(await until(() => b.party()!.members.length === 2)).toBe(true);
    await d.room.leave();
    expect(await until(() => b.party()!.members.some((m) => m.id === d.id && !m.connected))).toBe(true);
    const d2 = await join('Dee', d.token);
    expect(d2.party()!.id).toBe(partyId);
    expect(await until(() => b.party()!.members.every((m) => m.connected))).toBe(true);
  });

  it('friends-only parties: friends can join, others cannot', async () => {
    const a = await join('Host');
    const f = await join('Pal');
    const s = await join('Stranger');
    await accounts.addFriend(a.id, (await accounts.profile(f.id)).username);
    await accounts.addFriend(f.id, (await accounts.profile(a.id)).username);
    a.room.send(LOBBY.privacy, { privacy: 'friends' });
    await until(() => a.party()!.privacy === 'friends');
    s.room.send(LOBBY.browse);
    f.room.send(LOBBY.browse);
    expect(await until(() => f.list().some((p) => p.id === a.party()!.id))).toBe(true);
    expect(s.list().some((p) => p.id === a.party()!.id)).toBe(false);
    s.room.send(LOBBY.join, { id: a.party()!.id });
    expect(await until(() => s.notices.some((n) => /friends only/.test(n)))).toBe(true);
    f.room.send(LOBBY.join, { id: a.party()!.id });
    expect(await until(() => a.party()!.members.length === 2)).toBe(true);
  });
});
