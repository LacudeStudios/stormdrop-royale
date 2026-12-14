/**
 * Database access. Production uses PostgreSQL (any host, e.g. Supabase) through
 * DATABASE_URL. Without it, development uses PGlite: real Postgres compiled to
 * WebAssembly, stored in apps/server/data/ (nothing to install). Tests use an
 * in-memory PGlite. Same SQL everywhere.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCHEMA } from './schema.ts';

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface Db extends Queryable {
  /** Run fn in one transaction (all or nothing). */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  readonly kind: 'postgres' | 'pglite';
}

export async function openDb(opts: { url?: string; dir?: string | null } = {}): Promise<Db> {
  const db = opts.url ? await openPostgres(opts.url) : await openPglite(opts.dir === undefined ? defaultDir() : opts.dir);
  await db.query(SCHEMA);
  return db;
}

function defaultDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data/pglite');
}

async function openPostgres(url: string): Promise<Db> {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    // Hosted Postgres (Supabase etc.) requires TLS; local servers usually don't.
    // Hosted Postgres usually wants TLS; local and private-network ones usually don't. DATABASE_SSL=false/true overrides.
    ssl: (process.env.DATABASE_SSL ?? (/localhost|127\.0\.0\.1/.test(url) ? 'false' : 'true')) === 'false' ? undefined : { rejectUnauthorized: false },
  });
  return {
    kind: 'postgres',
    query: async (sql, params) => {
      const r = await pool.query(sql, params as unknown[]);
      return { rows: r.rows };
    },
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const out = await fn({ query: async (sql, params) => ({ rows: (await c.query(sql, params as unknown[])).rows }) });
        await c.query('COMMIT');
        return out;
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      } finally {
        c.release();
      }
    },
    close: () => pool.end(),
  };
}

async function openPglite(dir: string | null): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const pg = dir ? new PGlite(dir) : new PGlite();
  await pg.waitReady;
  // PGlite runs one query at a time; transactions are serialised through this chain.
  let chain: Promise<unknown> = Promise.resolve();
  const run = <T>(f: () => Promise<T>): Promise<T> => {
    const next = chain.then(f, f);
    chain = next.catch(() => undefined);
    return next;
  };
  const q = async <T>(sql: string, params?: unknown[]) => {
    if (params?.length) return { rows: (await pg.query<T>(sql, params)).rows };
    // Multi-statement SQL (the schema) needs exec.
    const res = await pg.exec(sql);
    return { rows: (res[res.length - 1]?.rows ?? []) as T[] };
  };
  return {
    kind: 'pglite',
    query: (sql, params) => run(() => q(sql, params)),
    tx: (fn) => run(() => pg.transaction((t) => fn({
      query: async (sql, params) => ({ rows: (await t.query(sql, params as unknown[])).rows as never[] }),
    }))),
    close: () => pg.close(),
  };
}
