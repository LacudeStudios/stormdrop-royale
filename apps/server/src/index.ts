/**
 * Stormdrop Royale game server: Colyseus over WebSockets, plus the account API on /api.
 *
 *   PORT              listen port (default 2567)
 *   DATABASE_URL      PostgreSQL connection string (e.g. Supabase). Without it, a local
 *                     PGlite database in apps/server/data/ is used (development).
 *   CLIENT_ORIGIN     the game page's origin, for the API's CORS header (default: any)
 *   STORMDROP_DEV=1   enable test helpers (fill materials, respawn, teleport, give weapons, start now)
 *   WARMUP_SECONDS    warm-up before the battle starts (default 30)
 */
import { DEFAULT_SERVER_PORT } from '@stormdrop/shared';
import { Accounts } from './accounts/Accounts.ts';
import { openDb } from './db/db.ts';
import { createGameServer } from './server.ts';

const port = Number(process.env.PORT ?? DEFAULT_SERVER_PORT);
const dev = process.env.STORMDROP_DEV === '1';
const warmupSeconds = Number(process.env.WARMUP_SECONDS ?? 30);
const db = await openDb({ url: process.env.DATABASE_URL });
console.log(`[server] database: ${db.kind}`);
const accounts = new Accounts(db);
const renamed = await accounts.renameOldGuests();
if (renamed) console.log(`[server] gave ${renamed} old guest accounts a random username`);
const server = createGameServer({ dev, warmupSeconds, accounts, allowOrigin: process.env.CLIENT_ORIGIN });
await server.listen(port);
console.log(`[server] listening on ws://localhost:${port}${dev ? ' (dev helpers on)' : ''}`);
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => void server.gracefullyShutdown(true).finally(() => db.close()));
}
