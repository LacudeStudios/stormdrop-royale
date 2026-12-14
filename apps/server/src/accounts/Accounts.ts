/**
 * Accounts, progression and the economy. The only place that changes XP, Bolts,
 * ownership or loadouts, always inside a transaction, after checking the rules.
 * Called by the HTTP API (http.ts) and by match rooms when a match ends.
 */
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import {
  COSMETIC, STARTER_ITEMS, randomUsername, USERNAME_RE, WRAP_IDS,
  challengeProgress, challengesFor, dayNumber, encodeLook, levelFor, matchReward,
  passRewardsBetween, randomLook, shopFor,
  type Look, type MatchPerformance, type PassReward,
} from '@stormdrop/shared';
import type { Db, Queryable } from '../db/db.ts';

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export class AccountError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

interface AccountRow {
  id: string; username: string; pass_hash: string | null;
  xp: number; season_xp: number; bolts: number;
  skin: string; emote: string; wrap: string;
  matches: number; wins: number; eliminations: number; damage: number;
}

export interface Profile {
  id: string;
  username: string;
  guest: boolean;
  xp: number;
  level: number;
  seasonXp: number;
  bolts: number;
  loadout: { skin: string; emote: string; wrap: string };
  owned: string[];
  stats: { matches: number; wins: number; eliminations: number; damage: number };
}

export interface MatchRewardResult {
  accountId: string;
  xp: number;
  bolts: number;
  breakdown: [string, number][];
  levelBefore: number;
  levelAfter: number;
  passRewards: PassReward[];
  challengesDone: string[];
}

const hashToken = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
const newId = () => crypto.randomUUID();

/** Secret codes, by SHA-256 of the upper-case code with spaces removed. */
export interface RedeemCode { id: string; hash: string; bolts: number }
const REDEEM_CODES: RedeemCode[] = [
  { id: 'founder-bolts', hash: '8acbf01dd97157874ccfc685f110f0b7ff0dde35d7d24cefdca091e33617aaf9', bolts: 10_000 },
];

export class Accounts {
  /** codes: the secret codes (tests pass their own). */
  constructor(readonly db: Db, private readonly codes: readonly RedeemCode[] = REDEEM_CODES) {}

  // ------------------------------------------------------------------ sign-in

  /** A new guest account (playable straight away; a username/password can be set later). */
  async createGuest(name?: string): Promise<{ token: string; profile: Profile }> {
    const base = typeof name === 'string' && USERNAME_RE.test(name) ? name : '';
    return this.db.tx(async (q) => {
      const username = await this.freeName(q, base);
      const id = newId();
      await q.query('INSERT INTO accounts (id, username, username_lc) VALUES ($1, $2, $3)', [id, username, username.toLowerCase()]);
      for (const item of STARTER_ITEMS) await q.query('INSERT INTO owned (account_id, item_id, source) VALUES ($1, $2, $3)', [id, item, 'starter']);
      const token = await this.newSession(q, id);
      return { token, profile: await this.profileOf(q, id) };
    });
  }

  /** Turn a guest into a full account (username + password), keeping all progress. */
  async register(accountId: string, username: string, password: string): Promise<Profile> {
    if (!USERNAME_RE.test(username)) throw new AccountError('Usernames are 3-16 letters, numbers, _ or -.');
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw new AccountError('Passwords need at least 8 characters.');
    return this.db.tx(async (q) => {
      const me = await this.row(q, accountId);
      if (me.pass_hash) throw new AccountError('This account already has a password.');
      const taken = await q.query('SELECT 1 FROM accounts WHERE username_lc = $1 AND id <> $2', [username.toLowerCase(), accountId]);
      if (taken.rows.length) throw new AccountError('That username is taken.', 409);
      await q.query('UPDATE accounts SET username = $2, username_lc = $3, pass_hash = $4 WHERE id = $1',
        [accountId, username, username.toLowerCase(), await hashPassword(password)]);
      return this.profileOf(q, accountId);
    });
  }

  async login(username: string, password: string): Promise<{ token: string; profile: Profile }> {
    const r = await this.db.query<AccountRow>('SELECT * FROM accounts WHERE username_lc = $1', [String(username).toLowerCase()]);
    const a = r.rows[0];
    // Same message (and the same hashing work) whether the name exists or not.
    const ok = await verifyPassword(String(password), a?.pass_hash ?? null);
    if (!a || !ok) throw new AccountError('Wrong username or password.', 401);
    return this.db.tx(async (q) => ({ token: await this.newSession(q, a.id), profile: await this.profileOf(q, a.id) }));
  }

  async logout(token: string): Promise<void> {
    await this.db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
  }

  /** The account a session token belongs to, or null. */
  async byToken(token: unknown): Promise<string | null> {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    const r = await this.db.query<{ account_id: string }>(
      'UPDATE sessions SET last_seen = now() WHERE token_hash = $1 RETURNING account_id', [hashToken(token)]);
    return r.rows[0]?.account_id ?? null;
  }

  private async newSession(q: Queryable, accountId: string): Promise<string> {
    const token = crypto.randomBytes(32).toString('base64url');
    await q.query('INSERT INTO sessions (token_hash, account_id) VALUES ($1, $2)', [hashToken(token), accountId]);
    return token;
  }

  private async freeName(q: Queryable, base: string): Promise<string> {
    for (let i = 0; i < 20; i++) {
      // Asked-for name first; otherwise (or if taken) a random gamer-style username.
      const name = i === 0 && base ? base : i < 15 ? randomUsername(() => crypto.randomInt(0, 1e9) / 1e9) : `${randomUsername(() => crypto.randomInt(0, 1e9) / 1e9).slice(0, 11)}${crypto.randomInt(1000, 99999)}`;
      const r = await q.query('SELECT 1 FROM accounts WHERE username_lc = $1', [name.toLowerCase()]);
      if (!r.rows.length) return name;
    }
    return `Player${crypto.randomInt(1e6, 1e7)}`;
  }

  /** Give guests still called "Player1234" (the old automatic name) a random username. Saved accounts keep theirs. */
  async renameOldGuests(): Promise<number> {
    const r = await this.db.query<{ id: string }>("SELECT id FROM accounts WHERE pass_hash IS NULL AND username ~ '^Player[0-9]+$'");
    for (const { id } of r.rows) {
      await this.db.tx(async (q) => {
        const name = await this.freeName(q, '');
        await q.query('UPDATE accounts SET username = $2, username_lc = $3 WHERE id = $1', [id, name, name.toLowerCase()]);
      });
    }
    return r.rows.length;
  }

  // ------------------------------------------------------------------ profile

  async profile(accountId: string): Promise<Profile> {
    return this.profileOf(this.db, accountId);
  }

  private async row(q: Queryable, id: string): Promise<AccountRow> {
    const r = await q.query<AccountRow>('SELECT * FROM accounts WHERE id = $1', [id]);
    if (!r.rows[0]) throw new AccountError('Account not found.', 404);
    return r.rows[0];
  }

  private async profileOf(q: Queryable, id: string): Promise<Profile> {
    const a = await this.row(q, id);
    const owned = await q.query<{ item_id: string }>('SELECT item_id FROM owned WHERE account_id = $1 ORDER BY at', [id]);
    return {
      id: a.id, username: a.username, guest: !a.pass_hash,
      xp: a.xp, level: levelFor(a.xp).level, seasonXp: a.season_xp, bolts: a.bolts,
      loadout: { skin: a.skin, emote: a.emote, wrap: a.wrap },
      owned: owned.rows.map((r) => r.item_id),
      stats: { matches: a.matches, wins: a.wins, eliminations: a.eliminations, damage: a.damage },
    };
  }

  async history(accountId: string, limit = 20) {
    const r = await this.db.query(
      'SELECT mode, placement, teams, eliminations, damage, survived, xp, bolts, at FROM match_history WHERE account_id = $1 ORDER BY at DESC LIMIT $2',
      [accountId, Math.min(50, limit)]);
    return r.rows;
  }

  async challenges(accountId: string, day = dayNumber()) {
    const r = await this.db.query<{ challenge: string; progress: number; done: boolean }>(
      'SELECT challenge, progress, done FROM challenge_progress WHERE account_id = $1 AND day = $2', [accountId, day]);
    const got = new Map(r.rows.map((x) => [x.challenge, x]));
    return challengesFor(day).map((c) => ({ ...c, progress: Math.min(c.goal, got.get(c.id)?.progress ?? 0), done: got.get(c.id)?.done ?? false }));
  }

  /** The look a player shows in matches: their equipped skin, or a random default. */
  async matchLook(accountId: string | null): Promise<Look> {
    if (!accountId) return randomLook();
    const a = await this.row(this.db, accountId).catch(() => null);
    if (!a) return randomLook();
    const skin = COSMETIC.get(a.skin);
    const base = skin?.look ? { ...skin.look, wrap: 0 } : randomLook();
    return { ...base, wrap: Math.max(0, WRAP_IDS.indexOf(a.wrap)) };
  }

  /** For the lobby lineup: equipped skin, or a stable default per account. */
  async lobbyLook(accountId: string): Promise<string> {
    const a = await this.row(this.db, accountId);
    const skin = COSMETIC.get(a.skin);
    let seed = 0;
    for (const ch of a.id) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const base = skin?.look ? { ...skin.look, wrap: 0 } : randomLook(rand);
    return encodeLook({ ...base, wrap: Math.max(0, WRAP_IDS.indexOf(a.wrap)) });
  }

  // ------------------------------------------------------------------ shop and locker

  /** Buy an item from today's shop with Bolts. */
  async buy(accountId: string, itemId: string): Promise<Profile> {
    return this.db.tx(async (q) => {
      const today = shopFor(dayNumber());
      const item = today.find((c) => c.id === itemId);
      if (!item || item.price === undefined) throw new AccountError('That item is not in the shop today.');
      const owned = await q.query('SELECT 1 FROM owned WHERE account_id = $1 AND item_id = $2', [accountId, itemId]);
      if (owned.rows.length) throw new AccountError('You already own this.', 409);
      // Conditional update: never goes below zero even with two purchases at once.
      const paid = await q.query('UPDATE accounts SET bolts = bolts - $2 WHERE id = $1 AND bolts >= $2 RETURNING bolts', [accountId, item.price]);
      if (!paid.rows.length) throw new AccountError('Not enough Bolts.', 402);
      await q.query('INSERT INTO owned (account_id, item_id, source) VALUES ($1, $2, $3)', [accountId, itemId, 'shop']);
      await q.query('INSERT INTO ledger (account_id, delta, reason) VALUES ($1, $2, $3)', [accountId, -item.price, `shop:${itemId}`]);
      return this.profileOf(q, accountId);
    });
  }

  /**
   * Redeem a secret code. Only a SHA-256 fingerprint of each code is stored here (the
   * repository is public), and each account can use each code once.
   */
  async redeem(accountId: string, code: string): Promise<{ profile: Profile; bolts: number }> {
    const clean = code.toUpperCase().replace(/\s+/g, '');
    const hash = crypto.createHash('sha256').update(clean).digest('hex');
    const found = this.codes.find((c) => c.hash === hash);
    if (!found) throw new AccountError('That code is not valid.', 404);
    return this.db.tx(async (q) => {
      const fresh = await q.query('INSERT INTO redeemed (account_id, code_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING 1', [accountId, found.id]);
      if (!fresh.rows.length) throw new AccountError('You have already used this code.', 409);
      await q.query('UPDATE accounts SET bolts = bolts + $2 WHERE id = $1', [accountId, found.bolts]);
      await q.query('INSERT INTO ledger (account_id, delta, reason) VALUES ($1, $2, $3)', [accountId, found.bolts, `code:${found.id}`]);
      return { profile: await this.profileOf(q, accountId), bolts: found.bolts };
    });
  }

  /** Equip an owned item ('' skin = the random default look). */
  async equip(accountId: string, slot: 'skin' | 'emote' | 'wrap', itemId: string): Promise<Profile> {
    if (!['skin', 'emote', 'wrap'].includes(slot)) throw new AccountError('Unknown slot.');
    return this.db.tx(async (q) => {
      if (!(slot === 'skin' && itemId === '')) {
        const item = COSMETIC.get(itemId);
        if (!item || item.kind !== slot) throw new AccountError('That item does not go in this slot.');
        const owned = await q.query('SELECT 1 FROM owned WHERE account_id = $1 AND item_id = $2', [accountId, itemId]);
        if (!owned.rows.length) throw new AccountError('You do not own that item.', 403);
      }
      await q.query(`UPDATE accounts SET ${slot} = $2 WHERE id = $1`, [accountId, itemId]);
      return this.profileOf(q, accountId);
    });
  }

  // ------------------------------------------------------------------ friends

  /** Add someone as a friend by username. You're friends once they add you too. */
  async addFriend(accountId: string, username: string): Promise<void> {
    const r = await this.db.query<{ id: string }>('SELECT id FROM accounts WHERE username_lc = $1', [String(username).toLowerCase()]);
    const other = r.rows[0];
    if (!other) throw new AccountError('No player with that username.', 404);
    if (other.id === accountId) throw new AccountError("You can't add yourself.");
    await this.db.query('INSERT INTO friends (account_id, friend_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [accountId, other.id]);
  }

  async removeFriend(accountId: string, friendId: string): Promise<void> {
    await this.db.query('DELETE FROM friends WHERE account_id = $1 AND friend_id = $2', [accountId, friendId]);
  }

  /** Your friends list: mutual friends, and people you've added who haven't added you back. */
  async friends(accountId: string) {
    const r = await this.db.query<{ id: string; username: string; xp: number; mutual: boolean }>(
      `SELECT a.id, a.username, a.xp,
              EXISTS (SELECT 1 FROM friends b WHERE b.account_id = f.friend_id AND b.friend_id = f.account_id) AS mutual
         FROM friends f JOIN accounts a ON a.id = f.friend_id WHERE f.account_id = $1 ORDER BY a.username_lc`, [accountId]);
    return r.rows.map((x) => ({ id: x.id, username: x.username, level: levelFor(x.xp).level, mutual: x.mutual }));
  }

  async areFriends(a: string, b: string): Promise<boolean> {
    const r = await this.db.query('SELECT count(*)::int AS n FROM friends WHERE (account_id = $1 AND friend_id = $2) OR (account_id = $2 AND friend_id = $1)', [a, b]);
    return (r.rows[0] as { n: number }).n === 2;
  }

  // ------------------------------------------------------------------ match results

  /**
   * Award a match: XP, Bolts, stats, history, challenges and Battle Pass tiers, once per
   * account per match (a repeat for the same match id changes nothing).
   */
  async recordMatch(accountId: string, matchId: string, p: MatchPerformance): Promise<MatchRewardResult | null> {
    return this.db.tx(async (q) => {
      const dup = await q.query('SELECT 1 FROM match_history WHERE account_id = $1 AND match_id = $2', [accountId, matchId]);
      if (dup.rows.length) return null;
      const before = await this.row(q, accountId);
      const reward = matchReward(p);
      let xp = reward.xp;
      let bolts = reward.bolts;
      const breakdown = [...reward.breakdown];

      // Today's challenges.
      const day = dayNumber();
      const challengesDone: string[] = [];
      for (const c of challengesFor(day)) {
        const add = challengeProgress(c, p);
        if (!add) continue;
        const r = await q.query<{ progress: number; done: boolean }>(
          `INSERT INTO challenge_progress (account_id, day, challenge, progress) VALUES ($1, $2, $3, $4)
           ON CONFLICT (account_id, day, challenge) DO UPDATE SET progress = challenge_progress.progress + EXCLUDED.progress
           RETURNING progress, done`, [accountId, day, c.id, add]);
        const row = r.rows[0];
        if (!row.done && row.progress >= c.goal) {
          await q.query('UPDATE challenge_progress SET done = true WHERE account_id = $1 AND day = $2 AND challenge = $3', [accountId, day, c.id]);
          xp += c.xp;
          bolts += c.bolts;
          breakdown.push([`Challenge: ${c.text}`, c.xp]);
          challengesDone.push(c.text);
        }
      }

      // Battle Pass tiers reached with this XP.
      const passRewards = passRewardsBetween(before.season_xp, before.season_xp + xp);
      for (const r of passRewards) {
        if (r.bolts) bolts += r.bolts;
        if (r.item) await q.query('INSERT INTO owned (account_id, item_id, source) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [accountId, r.item, `pass:${r.tier}`]);
      }

      await q.query(
        `UPDATE accounts SET xp = xp + $2, season_xp = season_xp + $2, bolts = bolts + $3,
           matches = matches + 1, wins = wins + $4, eliminations = eliminations + $5, damage = damage + $6 WHERE id = $1`,
        [accountId, xp, bolts, p.won ? 1 : 0, p.eliminations, Math.round(p.damage)]);
      await q.query('INSERT INTO ledger (account_id, delta, reason) VALUES ($1, $2, $3)', [accountId, bolts, `match:${matchId}`]);
      await q.query(
        `INSERT INTO match_history (account_id, match_id, mode, placement, teams, eliminations, damage, survived, xp, bolts)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [accountId, matchId, p.mode, p.placement, p.teams, p.eliminations, Math.round(p.damage), Math.round(p.survived), xp, bolts]);
      return {
        accountId, xp, bolts, breakdown, passRewards, challengesDone,
        levelBefore: levelFor(before.xp).level, levelAfter: levelFor(before.xp + xp).level,
      };
    });
  }
}

async function hashPassword(pw: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(pw, salt, 32);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

async function verifyPassword(pw: string, stored: string | null): Promise<boolean> {
  const [, s, h] = (stored ?? 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$').split('$');
  const hash = await scrypt(pw, Buffer.from(s, 'base64'), 32);
  return !!stored && crypto.timingSafeEqual(hash, Buffer.from(h, 'base64'));
}

