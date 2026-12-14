/**
 * The account API (JSON over HTTP, same port as the game server). Every request that
 * touches an account carries `Authorization: Bearer <session token>`; the server works
 * out who you are from the token and never trusts ids, prices or amounts from the browser.
 */
import express, { type Application, type NextFunction, type Request, type Response } from 'express';
import { COSMETICS, PASS_REWARDS, SEASON, dayNumber, secondsToRotation, shopFor } from '@stormdrop/shared';
import { AccountError, type Accounts } from './Accounts.ts';

type Authed = Request & { accountId: string; token: string };

/** Tiny fixed-window rate limiter per IP and route group (sign-in endpoints). */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; until: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip ?? 'unknown';
    const now = Date.now();
    const h = hits.get(key);
    if (!h || h.until < now) hits.set(key, { n: 1, until: now + windowMs });
    else if (++h.n > max) {
      res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
      return;
    }
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
    next();
  };
}

export function mountAccountApi(app: Application, accounts: Accounts, opts: { allowOrigin?: string } = {}): void {
  const api = express.Router();
  api.use(express.json({ limit: '8kb' }));
  // Bearer tokens (no cookies), so cross-origin requests from the game page are safe to allow.
  api.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', opts.allowOrigin ?? '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  const signIn = limiter(30, 10 * 60_000);
  const auth = async (req: Request, res: Response, next: NextFunction) => {
    const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const id = await accounts.byToken(token).catch(() => null);
    if (!id) {
      res.status(401).json({ error: 'Please sign in again.' });
      return;
    }
    (req as Authed).accountId = id;
    (req as Authed).token = token;
    next();
  };
  const handle = (fn: (req: Authed, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
    try {
      res.json(await fn(req as Authed, res));
    } catch (e) {
      if (e instanceof AccountError) res.status(e.status).json({ error: e.message });
      else {
        console.error('[api]', e);
        res.status(500).json({ error: 'Something went wrong on the server.' });
      }
    }
  };
  const str = (v: unknown) => (typeof v === 'string' ? v : '');

  api.post('/guest', signIn, handle(async (req) => accounts.createGuest(str(req.body?.name))));
  api.post('/login', signIn, handle(async (req) => accounts.login(str(req.body?.username), str(req.body?.password))));
  api.post('/register', signIn, auth, handle(async (req) => ({ profile: await accounts.register(req.accountId, str(req.body?.username), str(req.body?.password)) })));
  api.post('/logout', auth, handle(async (req) => {
    await accounts.logout(req.token);
    return { ok: true };
  }));

  /** Everything the lobby shows, in one request. */
  api.get('/me', auth, handle(async (req) => {
    const day = dayNumber();
    const [profile, challenges, history, friends] = await Promise.all([
      accounts.profile(req.accountId), accounts.challenges(req.accountId, day),
      accounts.history(req.accountId), accounts.friends(req.accountId),
    ]);
    return {
      profile, challenges, history, friends,
      shop: { items: shopFor(day).map((c) => c.id), refreshIn: secondsToRotation() },
      pass: { season: SEASON, rewards: PASS_REWARDS },
    };
  }));
  api.get('/catalog', (_req, res) => {
    res.json({ items: COSMETICS });
  });
  api.post('/shop/buy', auth, handle(async (req) => ({ profile: await accounts.buy(req.accountId, str(req.body?.item)) })));
  // Same limiter as sign-in, so codes can't be guessed by hammering the endpoint.
  api.post('/redeem', signIn, auth, handle(async (req) => accounts.redeem(req.accountId, str(req.body?.code).slice(0, 80))));
  api.post('/locker/equip', auth, handle(async (req) => ({
    profile: await accounts.equip(req.accountId, str(req.body?.slot) as 'skin', str(req.body?.item)),
  })));
  api.post('/friends/add', auth, handle(async (req) => {
    await accounts.addFriend(req.accountId, str(req.body?.username));
    return { friends: await accounts.friends(req.accountId) };
  }));
  api.post('/friends/remove', auth, handle(async (req) => {
    await accounts.removeFriend(req.accountId, str(req.body?.id));
    return { friends: await accounts.friends(req.accountId) };
  }));
  api.get('/health', (_req, res) => {
    res.json({ ok: true, db: accounts.db.kind });
  });

  app.use('/api', api);
}
