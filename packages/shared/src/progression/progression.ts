/**
 * XP, levels, the Season 1 Battle Pass, the Item Shop rotation and challenges. Pure
 * functions shared by server (which decides and saves everything) and client (which
 * shows it). Unit-tested in packages/shared/test/progression.test.ts.
 */
import { COSMETICS, type Cosmetic } from './catalog.ts';
import { Rng } from '../math/rng.ts';

/** A deterministic shuffle (Fisher-Yates), so every player sees the same rotation. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const rng = new Rng(seed);
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** XP for one level (flat, so progress is easy to read). */
export const XP_PER_LEVEL = 1000;
export const MAX_LEVEL = 200;

export function levelFor(xp: number): { level: number; into: number; need: number } {
  const level = Math.min(MAX_LEVEL, Math.floor(Math.max(0, xp) / XP_PER_LEVEL) + 1);
  return { level, into: level === MAX_LEVEL ? XP_PER_LEVEL : Math.max(0, xp) % XP_PER_LEVEL, need: XP_PER_LEVEL };
}

/** What a player did in one match (from the server's match result). */
export interface MatchPerformance {
  mode: string;
  placement: number;
  /** Teams (or players in solo) that started. */
  teams: number;
  eliminations: number;
  damage: number;
  /** Seconds survived. */
  survived: number;
  won: boolean;
}

export interface MatchReward {
  xp: number;
  bolts: number;
  breakdown: [label: string, xp: number][];
}

/** XP and currency for a match. */
export function matchReward(p: MatchPerformance): MatchReward {
  const b: [string, number][] = [['Match played', 150]];
  if (p.eliminations) b.push([`Eliminations ×${p.eliminations}`, 60 * p.eliminations]);
  const survival = Math.min(300, Math.floor(p.survived / 4));
  if (survival) b.push(['Survival', survival]);
  const top = p.teams > 1 ? p.placement / p.teams : 1;
  if (p.won) b.push(['Victory Royale', 600]);
  else if (p.placement <= 5 || top <= 0.1) b.push(['Top 5', 250]);
  else if (p.placement <= 10 || top <= 0.25) b.push(['Top 10', 120]);
  const dmg = Math.min(200, Math.floor(p.damage / 5));
  if (dmg) b.push(['Damage dealt', dmg]);
  const xp = b.reduce((n, [, v]) => n + v, 0);
  const bolts = 20 + 10 * p.eliminations + (p.won ? 150 : p.placement <= 10 ? 30 : 0);
  return { xp, bolts, breakdown: b };
}

// ---------------------------------------------------------------- Battle Pass

export const SEASON = { id: 's1', name: 'Season 1: First Drop', tiers: 30, xpPerTier: 800 };

export interface PassReward {
  tier: number;
  /** A cosmetic id, or Bolts. */
  item?: string;
  bolts?: number;
}

const PASS_ITEMS: Record<number, string> = {
  3: 'wrap_rose', 5: 'skin_bp_drifter', 8: 'emote_punch', 12: 'skin_bp_ember',
  16: 'emote_spell', 20: 'skin_bp_stormchaser', 25: 'wrap_gold', 30: 'skin_bp_sovereign',
};

/** Every tier gives something: a cosmetic on the big tiers, Bolts on the rest. */
export const PASS_REWARDS: PassReward[] = Array.from({ length: SEASON.tiers }, (_, i) => {
  const tier = i + 1;
  return PASS_ITEMS[tier] ? { tier, item: PASS_ITEMS[tier] } : { tier, bolts: tier % 2 === 0 ? 100 : 50 };
});

export function passTier(seasonXp: number): { tier: number; into: number; need: number } {
  const tier = Math.min(SEASON.tiers, Math.floor(Math.max(0, seasonXp) / SEASON.xpPerTier));
  return { tier, into: tier === SEASON.tiers ? SEASON.xpPerTier : Math.max(0, seasonXp) % SEASON.xpPerTier, need: SEASON.xpPerTier };
}

/** Rewards unlocked by going from `fromXp` to `toXp` season XP. */
export function passRewardsBetween(fromXp: number, toXp: number): PassReward[] {
  const a = passTier(fromXp).tier;
  const b = passTier(toXp).tier;
  return PASS_REWARDS.filter((r) => r.tier > a && r.tier <= b);
}

// ---------------------------------------------------------------- Item Shop

/** The UTC day number (the shop and daily challenges rotate at 00:00 UTC). */
export const dayNumber = (ms = Date.now()) => Math.floor(ms / 86_400_000);

/** Today's shop: 8 items picked from everything with a price, the same for every player. */
export function shopFor(day: number): Cosmetic[] {
  const pool = COSMETICS.filter((c) => c.price !== undefined);
  const picks = shuffled(pool, day * 7919 + 17);
  // Always at least three skins.
  const skins = picks.filter((c) => c.kind === 'skin').slice(0, 3);
  const rest = picks.filter((c) => !skins.includes(c)).slice(0, 5);
  return [...skins, ...rest];
}

/** Seconds until the next shop / challenge rotation. */
export const secondsToRotation = (ms = Date.now()) => Math.ceil(((dayNumber(ms) + 1) * 86_400_000 - ms) / 1000);

// ---------------------------------------------------------------- Challenges

export type ChallengeStat = 'matches' | 'eliminations' | 'damage' | 'top10' | 'survived';

export interface Challenge {
  id: string;
  text: string;
  stat: ChallengeStat;
  goal: number;
  xp: number;
  bolts: number;
}

export const CHALLENGE_POOL: Challenge[] = [
  { id: 'play2', text: 'Play 2 matches', stat: 'matches', goal: 2, xp: 400, bolts: 40 },
  { id: 'play4', text: 'Play 4 matches', stat: 'matches', goal: 4, xp: 700, bolts: 60 },
  { id: 'elim3', text: 'Eliminate 3 opponents', stat: 'eliminations', goal: 3, xp: 500, bolts: 50 },
  { id: 'elim8', text: 'Eliminate 8 opponents', stat: 'eliminations', goal: 8, xp: 900, bolts: 80 },
  { id: 'dmg500', text: 'Deal 500 damage', stat: 'damage', goal: 500, xp: 500, bolts: 50 },
  { id: 'dmg1500', text: 'Deal 1,500 damage', stat: 'damage', goal: 1500, xp: 900, bolts: 80 },
  { id: 'top10', text: 'Finish in the top 10', stat: 'top10', goal: 1, xp: 500, bolts: 50 },
  { id: 'top10x3', text: 'Finish in the top 10 three times', stat: 'top10', goal: 3, xp: 900, bolts: 80 },
  { id: 'survive600', text: 'Survive 10 minutes in total', stat: 'survived', goal: 600, xp: 400, bolts: 40 },
];

/** Today's 3 challenges, the same for everyone. */
export function challengesFor(day: number): Challenge[] {
  const picks: Challenge[] = [];
  const stats = new Set<ChallengeStat>();
  for (const c of shuffled(CHALLENGE_POOL, day * 104729 + 3)) {
    if (stats.has(c.stat)) continue;
    stats.add(c.stat);
    picks.push(c);
    if (picks.length === 3) break;
  }
  return picks;
}

/** How much a match moves a challenge forward. */
export function challengeProgress(c: Challenge, p: MatchPerformance): number {
  switch (c.stat) {
    case 'matches': return 1;
    case 'eliminations': return p.eliminations;
    case 'damage': return Math.round(p.damage);
    case 'top10': return p.placement <= 10 ? 1 : 0;
    case 'survived': return Math.round(p.survived);
  }
}

// ---------------------------------------------------------------- Names

/** Usernames: 3-16 letters, digits, _ or -. */
export const USERNAME_RE = /^[A-Za-z0-9_-]{3,16}$/;
