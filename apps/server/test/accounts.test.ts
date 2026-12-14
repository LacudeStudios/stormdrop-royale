import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASS_REWARDS, SEASON, dayNumber, shopFor, type MatchPerformance } from '@stormdrop/shared';
import { Accounts, AccountError } from '../src/accounts/Accounts.ts';
import { openDb, type Db } from '../src/db/db.ts';

const perf = (o: Partial<MatchPerformance> = {}): MatchPerformance => ({
  mode: 'solo', placement: 20, teams: 50, eliminations: 0, damage: 0, survived: 120, won: false, ...o,
});

const TEST_CODE = 'TEST-ONLY-CODE-1234-ABCD';

describe('accounts, economy and progression (in-memory Postgres)', () => {
  let db: Db;
  let acc: Accounts;
  beforeAll(async () => {
    db = await openDb({ dir: null });
    // A throwaway code for the tests (the real codes are only stored as fingerprints).
    acc = new Accounts(db, [{ id: 'test', hash: createHash('sha256').update(TEST_CODE).digest('hex'), bolts: 10_000 }]);
  });
  afterAll(async () => { await db.close(); });

  it('secret code: 10,000 Bolts once per account; wrong codes refused', async () => {
    const g = await acc.createGuest('CodeTester');
    const before = g.profile.bolts;
    await expect(acc.redeem(g.profile.id, 'NOT-THE-CODE')).rejects.toThrow('not valid');
    // Case and spaces don't matter.
    const r = await acc.redeem(g.profile.id, ` ${TEST_CODE.toLowerCase()} `);
    expect(r.bolts).toBe(10_000);
    expect(r.profile.bolts).toBe(before + 10_000);
    await expect(acc.redeem(g.profile.id, TEST_CODE)).rejects.toThrow('already used');
    // Two at once still pay out only once.
    const h = await acc.createGuest('CodeTester2');
    const both = await Promise.allSettled([1, 2].map(() => acc.redeem(h.profile.id, TEST_CODE)));
    expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
  });

  it('guest accounts, registering, logging in, tokens', async () => {
    const g = await acc.createGuest('Alice');
    expect(g.profile.username).toBe('Alice');
    expect(g.profile.guest).toBe(true);
    expect(g.profile.owned).toEqual(expect.arrayContaining(['emote_dance', 'wrap_default']));
    expect(await acc.byToken(g.token)).toBe(g.profile.id);
    expect(await acc.byToken('not-a-real-token-at-all-xxxxxxxx')).toBeNull();

    // A second guest asking for the same name gets a different one.
    const g2 = await acc.createGuest('Alice');
    expect(g2.profile.username).not.toBe('Alice');

    await expect(acc.register(g.profile.id, 'x', 'password1')).rejects.toThrow(AccountError);
    await expect(acc.register(g.profile.id, 'AliceR', 'short')).rejects.toThrow(/8 characters/);
    await expect(acc.register(g.profile.id, g2.profile.username, 'password123')).rejects.toThrow(/taken/);
    const reg = await acc.register(g.profile.id, 'AliceR', 'password123');
    expect(reg.guest).toBe(false);
    await expect(acc.register(g.profile.id, 'AliceR2', 'password123')).rejects.toThrow(/already/);

    await expect(acc.login('alicer', 'wrong-password')).rejects.toThrow(/Wrong/);
    await expect(acc.login('nobody', 'password123')).rejects.toThrow(/Wrong/);
    const li = await acc.login('ALICER', 'password123');
    expect(li.profile.id).toBe(g.profile.id);
    await acc.logout(li.token);
    expect(await acc.byToken(li.token)).toBeNull();
    expect(await acc.byToken(g.token)).toBe(g.profile.id); // other sessions stay
  });

  it('match rewards: XP, Bolts, stats, history, once per match', async () => {
    const { profile } = await acc.createGuest('Bob');
    const r = await acc.recordMatch(profile.id, 'm1', perf({ eliminations: 3, damage: 400, placement: 1, won: true }));
    expect(r).not.toBeNull();
    expect(r!.xp).toBeGreaterThan(1000);
    expect(r!.bolts).toBeGreaterThan(150);
    expect(r!.levelAfter).toBeGreaterThan(r!.levelBefore);
    expect(await acc.recordMatch(profile.id, 'm1', perf())).toBeNull(); // same match again: nothing
    const p = await acc.profile(profile.id);
    expect(p.xp).toBe(r!.xp);
    expect(p.bolts).toBe(r!.bolts);
    expect(p.stats).toEqual({ matches: 1, wins: 1, eliminations: 3, damage: 400 });
    expect((await acc.history(profile.id)).length).toBe(1);
  });

  it('Battle Pass tiers unlock their rewards', async () => {
    const { profile } = await acc.createGuest('Cara');
    // Enough season XP for tier 5 (the first skin).
    for (let i = 0; i < 4; i++) await acc.recordMatch(profile.id, `bp${i}`, perf({ eliminations: 4, placement: 1, won: true, damage: 1000 }));
    const p = await acc.profile(profile.id);
    const tier = Math.floor(p.seasonXp / SEASON.xpPerTier);
    expect(tier).toBeGreaterThanOrEqual(5);
    const unlocked = PASS_REWARDS.filter((r) => r.tier <= tier && r.item).map((r) => r.item);
    expect(p.owned).toEqual(expect.arrayContaining(unlocked as string[]));
  });

  it('shop: only today’s items, enough Bolts, no duplicates; locker: only owned items', async () => {
    const { profile } = await acc.createGuest('Dan');
    const item = shopFor(dayNumber())[0];
    await expect(acc.buy(profile.id, item.id)).rejects.toThrow(/Not enough/);
    await expect(acc.buy(profile.id, 'skin_bp_sovereign')).rejects.toThrow(/not in the shop/);
    await expect(acc.equip(profile.id, 'skin', item.id)).rejects.toThrow(/do not own/);
    await db.query('UPDATE accounts SET bolts = $2 WHERE id = $1', [profile.id, item.price! + 5]);
    const after = await acc.buy(profile.id, item.id);
    expect(after.bolts).toBe(5);
    expect(after.owned).toContain(item.id);
    await expect(acc.buy(profile.id, item.id)).rejects.toThrow(/already own/);
    const eq = await acc.equip(profile.id, item.kind, item.id);
    expect(eq.loadout[item.kind]).toBe(item.id);
    await expect(acc.equip(profile.id, 'emote', 'wrap_default')).rejects.toThrow(/slot/);
    // Two purchases racing for the last Bolts: at most one goes through.
    const two = shopFor(dayNumber()).filter((c) => c.id !== item.id).slice(0, 2);
    await db.query('UPDATE accounts SET bolts = $2 WHERE id = $1', [profile.id, Math.max(two[0].price!, two[1].price!)]);
    const results = await Promise.allSettled(two.map((c) => acc.buy(profile.id, c.id)));
    const p = await acc.profile(profile.id);
    expect(p.bolts).toBeGreaterThanOrEqual(0);
    if (two[0].price! + two[1].price! > Math.max(two[0].price!, two[1].price!)) {
      expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
    }
  });

  it('skins show in matches; friends are mutual', async () => {
    const a = (await acc.createGuest('Eve')).profile;
    const b = (await acc.createGuest('Finn')).profile;
    await db.query('INSERT INTO owned (account_id, item_id, source) VALUES ($1, $2, $3)', [a.id, 'skin_bp_ember', 'test']);
    await acc.equip(a.id, 'skin', 'skin_bp_ember');
    const look = await acc.matchLook(a.id);
    expect(look).toMatchObject({ body: 'f', skin: 3, outfit: 4 });

    await acc.addFriend(a.id, 'Finn');
    expect(await acc.areFriends(a.id, b.id)).toBe(false);
    expect((await acc.friends(a.id))[0]).toMatchObject({ username: 'Finn', mutual: false });
    await acc.addFriend(b.id, 'eve');
    expect(await acc.areFriends(a.id, b.id)).toBe(true);
    await expect(acc.addFriend(a.id, 'Eve')).rejects.toThrow(/yourself/);
  });
});
