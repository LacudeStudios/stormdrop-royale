/**
 * Lobby protocol: the LobbyRoom (server) holds every party; clients send these messages
 * and receive the party they're in plus, on request, the parties they may join.
 * The server validates everything (who leads, sizes, privacy, friendship).
 */
export const LOBBY_ROOM = 'lobby';

export const LOBBY = {
  /** server -> client: your party (PartyView). */
  party: 'party',
  /** server -> client: joinable parties (PartySummary[]). */
  list: 'parties',
  /** server -> client: { text } a refusal or notice. */
  notice: 'notice',
  /** server -> client: start matchmaking { mode, group, size } / stop it {}. */
  queue: 'queue',
  stopQueue: 'unqueue',

  create: 'create',
  join: 'join',
  leave: 'leave',
  kick: 'kick',
  privacy: 'privacy',
  mode: 'mode',
  /** leader: fill empty team places with other players (and bots) or not. */
  fill: 'fill',
  ready: 'ready',
  play: 'play',
  cancel: 'cancel',
  browse: 'browse',
  /** client -> server: my profile changed (equipped a skin): refresh my lineup entry. */
  refresh: 'refresh',
  /** leader: friendly game on/off ({ on }): a private match for just the party. */
  friendly: 'friendly',
  /** Friendly game team pick ({ id, team }): the leader moves anyone, others only themselves. */
  team: 'team',
  /** server -> client: your seat in a friendly game ({ seat }). */
  seat: 'seat',
  /** leader: how many teams the friendly game has ({ count }, 2-8). */
  teams: 'teams',
  /** client -> server: matchmaking outcome for the party ({ state }). */
  searchState: 'search',
} as const;

export type PartyPrivacy = 'public' | 'friends' | 'private';
export const PARTY_PRIVACY: PartyPrivacy[] = ['public', 'friends', 'private'];
/** Biggest party. Parties above QUEUE_PARTY_MAX can only play friendly games. */
export const PARTY_MAX = 16;
/** Biggest party that can queue for a battle royale (a squad). */
export const QUEUE_PARTY_MAX = 4;
/** Most teams in a friendly game. */
export const FRIENDLY_TEAMS = 8;

export interface PartyMemberView {
  id: string;
  name: string;
  level: number;
  /** Look string of their equipped (or default) character for the lobby lineup. */
  look: string;
  ready: boolean;
  leader: boolean;
  connected: boolean;
  /** Team in a friendly game (0-3). */
  team: number;
}

export interface PartyView {
  id: string;
  code: string;
  privacy: PartyPrivacy;
  mode: 'solo' | 'duos' | 'trios' | 'squads';
  /** Fill empty team places with other players or bots (false: play short-handed). */
  fill: boolean;
  /** Friendly game: the party plays its own private match with its own teams, no bots, no XP. */
  friendly: boolean;
  /** Teams in the friendly game (2-8). */
  teams: number;
  members: PartyMemberView[];
  /** 'idle' | 'searching' (matchmaking) | 'playing' (in a match). */
  status: 'idle' | 'searching' | 'playing';
}

export interface PartySummary {
  id: string;
  leader: string;
  privacy: PartyPrivacy;
  mode: PartyView['mode'];
  size: number;
  /** Members' names. */
  names: string[];
}
