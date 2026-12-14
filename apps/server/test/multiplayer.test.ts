import { Client, CloseCode } from '@colyseus/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chooseBuildTarget, EMPTY_INPUT, MSG, packInput, ROOM_NAME, type InputFrame, type SelfUpdate } from '@stormdrop/shared';
import { createGameServer } from '../src/server.ts';

const PORT = 25670 + Math.floor(Math.random() * 200);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await sleep(20);
  return cond();
};

describe('multiplayer over real WebSockets', () => {
  const server = createGameServer({ dev: true, warmupSeconds: null });
  beforeAll(async () => { await server.listen(PORT); });
  afterAll(async () => { await server.gracefullyShutdown(false); });

  it('two clients share one room, see each other move, build and break', async () => {
    const url = `ws://localhost:${PORT}`;
    const a = await new Client(url).joinOrCreate(ROOM_NAME, { name: 'Alice' });
    const b = await new Client(url).joinOrCreate(ROOM_NAME, { name: 'Bob' });
    expect(a.roomId).toBe(b.roomId);
    expect(await until(() => a.state.players?.size === 2 && b.state.players?.size === 2)).toBe(true);
    const names = [...b.state.players.values()].map((p: { name: string }) => p.name).sort();
    expect(names).toEqual(['Alice', 'Bob']);

    let selfA: SelfUpdate | null = null;
    a.onMessage(MSG.self, (m: SelfUpdate) => { selfA = m; });
    a.send(MSG.dev, { op: 'teleport', x: -210, z: 26 });
    await sleep(300);

    // Alice runs for 0.5 s; Bob sees her move, and Alice gets her inputs acknowledged.
    const aliceOnB = () => b.state.players.get(a.sessionId);
    const x0 = aliceOnB().x, z0 = aliceOnB().z;
    for (let seq = 1; seq <= 30; seq += 3) {
      const frames: InputFrame[] = [];
      for (let k = 0; k < 3; k++) frames.push(packInput(seq + k, { ...EMPTY_INPUT, forward: 1, yaw: 0 }, 0));
      a.send(MSG.input, frames);
      await sleep(50);
    }
    expect(await until(() => selfA?.ack === 30)).toBe(true);
    await sleep(150);
    const moved = Math.hypot(aliceOnB().x - x0, aliceOnB().z - z0);
    expect(moved).toBeGreaterThan(2);
    expect(aliceOnB().z).toBeLessThan(z0); // yaw 0 runs toward -Z

    // Alice builds a wall: refused without materials, then placed and replicated to Bob.
    const denied: string[] = [];
    a.onMessage(MSG.hit, (h: { kind: string; reason?: string }) => { if (h.kind === 'denied') denied.push(h.reason!); });
    const me = selfA!.s;
    const spec = chooseBuildTarget('wall', { x: me[0], y: me[1], z: me[2] }, 0, 0);
    a.send(MSG.build, { ...spec, material: 'wood' });
    expect(await until(() => denied.length === 1)).toBe(true);
    expect(denied[0]).toBe('Not enough materials');
    a.send(MSG.dev, { op: 'fill' });
    await sleep(100);
    a.send(MSG.build, { ...spec, material: 'wood' });
    expect(await until(() => b.state.pieces.size === 1)).toBe(true);
    expect(await until(() => selfA!.mat[0] === 490)).toBe(true);

    // Bob can't fake a build from across the map: reach is checked from his server position.
    b.send(MSG.build, { ...spec, k: spec.k + 1, material: 'wood' });
    await sleep(200);
    expect(b.state.pieces.size).toBe(1);

    // Malformed messages are ignored and don't disconnect anyone or crash the room.
    a.send(MSG.build, { type: 'nuke', i: 'x' });
    a.send(MSG.input, [[1, 2, 3]]);
    a.send(MSG.swing, { ox: NaN });
    await sleep(150);
    expect(a.connection.isOpen).toBe(true);

    // Alice breaks her wall with the pickaxe; Bob sees it disappear.
    const [, piece] = [...b.state.pieces.entries()][0] as [string, { i: number; j: number; dir: number }];
    const wallX = piece.dir === 0 ? (piece.i + 0.5) * 4 : piece.i * 4;
    const wallZ = piece.dir === 0 ? piece.j * 4 : (piece.j + 0.5) * 4;
    for (let n = 0; n < 6 && b.state.pieces.size > 0; n++) {
      const s = selfA!.s;
      const eye = { x: s[0], y: s[1] + 1.2, z: s[2] };
      a.send(MSG.swing, { ox: eye.x, oy: eye.y, oz: eye.z, dx: wallX - eye.x, dy: 0, dz: wallZ - eye.z });
      await sleep(520);
    }
    expect(await until(() => b.state.pieces.size === 0)).toBe(true);

    await b.leave();
    expect(await until(() => a.state.players.size === 1)).toBe(true);
    await a.leave();
  }, 20000);

  it('a dropped client reconnects automatically to the same character', async () => {
    const url = `ws://localhost:${PORT}`;
    const c = await new Client(url).joinOrCreate(ROOM_NAME, { name: 'Carol' });
    const id = c.sessionId;
    const watcher = await new Client(url).joinOrCreate(ROOM_NAME, { name: 'Dave' });
    c.reconnection.minUptime = 0; // the SDK normally waits 5 s after joining before it will auto-reconnect
    let dropped = false, back = false;
    c.onDrop(() => { dropped = true; });
    c.onReconnect(() => { back = true; });
    // Simulate a network failure: close the socket without leaving the room.
    c.connection.close(CloseCode.MAY_TRY_RECONNECT, 'network test');
    expect(await until(() => dropped)).toBe(true);
    expect(await until(() => watcher.state.players?.get(id)?.connected === false, 2000)).toBe(true);
    expect(await until(() => back, 8000)).toBe(true);
    expect(c.sessionId).toBe(id);
    expect(await until(() => watcher.state.players?.get(id)?.connected === true)).toBe(true);
    expect(watcher.state.players.size).toBe(2); // same character, not a new one
    await c.leave();
    await watcher.leave();
  }, 15000);

  it('a reloaded page rejoins its character with the saved reconnection token', async () => {
    const url = `ws://localhost:${PORT}`;
    const e = await new Client(url).joinOrCreate(ROOM_NAME, { name: 'Erin' });
    const id = e.sessionId;
    const token = e.reconnectionToken;
    e.reconnection.enabled = false; // the old page is gone: nothing retries on its own
    e.connection.close(CloseCode.MAY_TRY_RECONNECT, 'page closed');
    await sleep(300);
    const again = await new Client(url).reconnect(token);
    expect(again.sessionId).toBe(id);
    expect(await until(() => again.state.players?.get(id)?.connected === true)).toBe(true);
    await again.leave();
  }, 10000);

  it('a full fight over the network: damage, feed, elimination, results', async () => {
    const url = `ws://localhost:${PORT}`;
    const a = await new Client(url).joinOrCreate(ROOM_NAME, { name: 'Ann' });
    const b = await new Client(url).joinOrCreate(ROOM_NAME, { name: 'Ben' });
    expect(a.roomId).toBe(b.roomId);
    let selfA: SelfUpdate | null = null, selfB: SelfUpdate | null = null;
    a.onMessage(MSG.self, (m: SelfUpdate) => { selfA = m; });
    b.onMessage(MSG.self, (m: SelfUpdate) => { selfB = m; });
    const hitsA: { kind: string; amount?: number }[] = [];
    a.onMessage(MSG.hit, (h: { kind: string; amount?: number }) => hitsA.push(h));
    const feed: { victim: string; killer: string | null }[] = [];
    b.onMessage(MSG.feed, (f: { victim: string; killer: string | null }) => feed.push(f));
    let result: { winnerTeam: number; players: { name: string; placement: number; eliminations: number }[] } | null = null;
    b.onMessage(MSG.over, (r: typeof result) => { result = r; });
    a.onMessage(MSG.shot, () => { throw new Error('shooter should not get its own tracer'); });
    const shots: unknown[] = [];
    b.onMessage(MSG.shot, (m: unknown) => shots.push(m));

    a.send(MSG.dev, { op: 'start' });
    expect(await until(() => a.state.phase === 'battle')).toBe(true);
    a.send(MSG.dev, { op: 'teleport', x: -230, z: 26 });
    b.send(MSG.dev, { op: 'teleport', x: -222, z: 26 });
    a.send(MSG.dev, { op: 'arm' });
    await sleep(600);
    expect(selfA!.inv[0]?.[0]).toBe('ar');
    expect(selfA!.sel).toBe(0);

    const fire = () => {
      const s = selfA!.s, t = selfB!.s;
      const o = { x: s[0], y: s[1] + 1.75, z: s[2] };
      a.send(MSG.fire, { ox: o.x, oy: o.y, oz: o.z, dx: t[0] - o.x, dy: t[1] + 1.0 - o.y, dz: t[2] - o.z, lag: 0 });
    };
    fire();
    expect(await until(() => hitsA.some((h) => h.kind === 'damage'))).toBe(true);
    expect(await until(() => selfB!.hp[0] < 100)).toBe(true);
    expect(await until(() => shots.length >= 1)).toBe(true);
    for (let n = 0; n < 12 && !result; n++) { fire(); await sleep(220); }
    expect(await until(() => result !== null, 4000)).toBe(true);
    expect(feed[0]).toMatchObject({ victim: 'Ben', killer: 'Ann' });
    expect(result!.players[0]).toMatchObject({ name: 'Ann', placement: 1, eliminations: 1 });
    expect(selfB!.alive).toBe(false);
    await a.leave();
    await b.leave();
  }, 20000);
});
