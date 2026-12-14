import type { Challenge, Cosmetic, PassReward } from '@stormdrop/shared';
import { serverUrl } from './NetSession.ts';

/**
 * The player's account, from the server's /api. A first visit makes a guest account
 * (playable at once); "Save account" later gives it a username and password. The
 * browser keeps only a session token; everything else is the server's.
 */
const TOKEN_KEY = 'stormdrop.account';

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

export interface ChallengeState extends Challenge { progress: number; done: boolean }
export interface HistoryRow { mode: string; placement: number; teams: number; eliminations: number; damage: number; survived: number; xp: number; bolts: number; at: string }
export interface Friend { id: string; username: string; level: number; mutual: boolean }

export interface LobbyData {
  profile: Profile;
  challenges: ChallengeState[];
  history: HistoryRow[];
  friends: Friend[];
  shop: { items: string[]; refreshIn: number };
  pass: { season: { name: string; tiers: number; xpPerTier: number }; rewards: PassReward[] };
}

export type { Cosmetic };

export function apiBase(): string {
  const env = import.meta.env.VITE_API_URL as string | undefined;
  if (env) return env;
  return `${serverUrl().replace(/^ws/, 'http')}/api`;
}

export const token = (): string | null => localStorage.getItem(TOKEN_KEY);

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const t = token();
  let res: Response;
  try {
    res = await fetch(`${apiBase()}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Could not reach the game server.', 0);
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(data.error ?? `Server error ${res.status}`, res.status);
  return data;
}

/** Signed in (making a guest account on the first visit). */
export async function ensureAccount(): Promise<LobbyData> {
  if (token()) {
    try {
      return await call<LobbyData>('/me');
    } catch (e) {
      // A token the server no longer knows: start a fresh guest. Anything else: report it.
      if (!(e instanceof ApiError && e.status === 401)) throw e;
      localStorage.removeItem(TOKEN_KEY);
    }
  }
  const g = await call<{ token: string }>('/guest', {});
  localStorage.setItem(TOKEN_KEY, g.token);
  return call<LobbyData>('/me');
}

export const api = {
  me: () => call<LobbyData>('/me'),
  catalog: () => call<{ items: Cosmetic[] }>('/catalog'),
  buy: (item: string) => call<{ profile: Profile }>('/shop/buy', { item }),
  redeem: (code: string) => call<{ profile: Profile; bolts: number }>('/redeem', { code }),
  equip: (slot: 'skin' | 'emote' | 'wrap', item: string) => call<{ profile: Profile }>('/locker/equip', { slot, item }),
  register: (username: string, password: string) => call<{ profile: Profile }>('/register', { username, password }),
  async login(username: string, password: string): Promise<void> {
    const r = await call<{ token: string }>('/login', { username, password });
    localStorage.setItem(TOKEN_KEY, r.token);
  },
  async logout(): Promise<void> {
    await call('/logout', {}).catch(() => {});
    localStorage.removeItem(TOKEN_KEY);
  },
  addFriend: (username: string) => call<{ friends: Friend[] }>('/friends/add', { username }),
  removeFriend: (id: string) => call<{ friends: Friend[] }>('/friends/remove', { id }),
};
