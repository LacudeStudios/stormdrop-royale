/**
 * Load test: N real WebSocket clients search for a Solo match through the normal queue,
 * land in the same match, then run around, jump and swing for a while, like players.
 *
 *   npx tsx apps/server/scripts/loadtest.ts [ws://localhost:2567] [players=50] [seconds=60]
 *
 * Reports how long matchmaking took, download per player and the server's update time
 * (the server also logs "[room …] update avg … ms" every 10 s).
 */
import { Client, type Room } from '@colyseus/sdk';
import { MSG, QUEUE_ROOM, packInput } from '@stormdrop/shared';

const url = process.argv[2] ?? 'ws://localhost:2567';
const N = Number(process.argv[3] ?? 50);
const SECONDS = Number(process.argv[4] ?? 60);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Bot { name: string; match: Room | null; bytes: number; msgs: number; foundMs: number; ping: number[] }

async function player(i: number): Promise<Bot> {
  const b: Bot = { name: `load${i}`, match: null, bytes: 0, msgs: 0, foundMs: -1, ping: [] };
  const client = new Client(url);
  const t0 = Date.now();
  const q = await client.joinOrCreate(QUEUE_ROOM, { mode: 'solo', name: b.name });
  q.onMessage(MSG.queue, (s: { state: string; seat?: unknown }) => {
    if (s.state === 'found' && s.seat) {
      b.foundMs = Date.now() - t0;
      void client.consumeSeatReservation(s.seat as never).then((r) => {
        b.match = r;
        // Count everything the server sends (state patches + messages).
        const ws = (r as unknown as { connection: { transport: { ws: WebSocket } } }).connection.transport.ws;
        ws.addEventListener('message', (e: MessageEvent) => {
          b.bytes += (e.data as ArrayBuffer).byteLength ?? 0;
          b.msgs++;
        });
        r.onMessage('*', () => {});
        r.onMessage(MSG.pong, (t: number) => b.ping.push(Date.now() - t));
      });
    }
  });
  return b;
}

async function main() {
  console.log(`${N} players → ${url}`);
  const bots = await Promise.all(Array.from({ length: N }, (_, i) => player(i)));
  const end = Date.now() + 30_000;
  while (bots.some((b) => !b.match) && Date.now() < end) await sleep(100);
  const joined = bots.filter((b) => b.match);
  const rooms = new Set(joined.map((b) => b.match!.roomId));
  const found = joined.map((b) => b.foundMs).sort((a, b) => a - b);
  console.log(`joined ${joined.length}/${N} in ${rooms.size} match(es); matchmaking ${found[0]}–${found[found.length - 1]} ms`);

  // Play: 60 input frames a second, sent in batches of 3 (like the browser), random wandering.
  let seq = 0;
  const start = Date.now();
  for (const b of joined) b.bytes = b.msgs = 0;
  const yaw = joined.map(() => Math.random() * Math.PI * 2);
  const timer = setInterval(() => {
    seq += 3;
    joined.forEach((b, i) => {
      if (Math.random() < 0.02) yaw[i] += (Math.random() - 0.5) * 2;
      const frames = [0, 1, 2].map((k) => packInput(seq + k, { forward: 1, right: 0, yaw: yaw[i], jump: Math.random() < 0.01, sprint: true, crouch: false }, yaw[i]));
      b.match!.send(MSG.input, frames);
      if (Math.random() < 0.01) b.match!.send(MSG.ping, Date.now());
    });
  }, 50);
  // Start the battle straight away (dev servers only) so the storm and pickups run too.
  joined[0].match!.send(MSG.dev, { op: 'start' });
  await sleep(SECONDS * 1000);
  clearInterval(timer);

  const secs = (Date.now() - start) / 1000;
  const kbps = joined.map((b) => b.bytes / 1024 / secs).sort((a, b) => a - b);
  const pings = joined.flatMap((b) => b.ping).sort((a, b) => a - b);
  console.log(`download per player: median ${kbps[Math.floor(kbps.length / 2)].toFixed(1)} KB/s, max ${kbps[kbps.length - 1].toFixed(1)} KB/s; ${(joined.reduce((n, b) => n + b.msgs, 0) / joined.length / secs).toFixed(1)} messages/s each`);
  if (pings.length) console.log(`round trip (ping): median ${pings[Math.floor(pings.length / 2)]} ms, 95th ${pings[Math.floor(pings.length * 0.95)]} ms`);
  console.log(`server upload total ≈ ${(kbps.reduce((a, b) => a + b, 0) / 1024).toFixed(2)} MB/s`);
  for (const b of joined) await b.match!.leave();
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
