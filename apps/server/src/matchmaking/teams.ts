/**
 * Team building for matchmaking (pure functions, unit-tested).
 *
 * Rules (from the design):
 *  - a group (a party, or one player) is never split across teams;
 *  - a group bigger than the mode's team size can't queue for it;
 *  - incomplete teams are filled with other queued groups where they fit, then with bots;
 *  - a match holds at most 50 players (whole teams only: 48 in trios).
 */
export const MODES = { solo: 1, duos: 2, trios: 3, squads: 4 } as const;
export type Mode = keyof typeof MODES;
export const MATCH_CAPACITY = 50;

export const isMode = (v: unknown): v is Mode => typeof v === 'string' && v in MODES;

/** Players in a full match of this mode (whole teams). */
export const capacity = (mode: Mode) => Math.floor(MATCH_CAPACITY / MODES[mode]) * MODES[mode];

export interface QueuedGroup<M = string> {
  id: string;
  members: M[];
  /** When the group started searching (ms). */
  since: number;
}

export interface TeamPlan<M = string> {
  /** Real players per team; every team's members come from whole groups. */
  teams: M[][];
  /** Groups that didn't fit this match (stay queued). */
  leftover: QueuedGroup<M>[];
  /** Bots needed per team index (fill human teams first, then whole bot teams). */
  bots: number[];
}

/**
 * Pack groups into teams of `size` without splitting any group (first-fit decreasing,
 * oldest first among equal sizes), up to the match capacity, then plan bots for every
 * empty seat.
 */
export function planTeams<M>(groups: QueuedGroup<M>[], mode: Mode, fillBots = true): TeamPlan<M> {
  const size = MODES[mode];
  const maxTeams = capacity(mode) / size;
  const sorted = [...groups].sort((a, b) => b.members.length - a.members.length || a.since - b.since);
  const teams: M[][] = [];
  const leftover: QueuedGroup<M>[] = [];
  for (const g of sorted) {
    if (g.members.length > size || g.members.length === 0) {
      leftover.push(g);
      continue;
    }
    const team = teams.find((t) => t.length + g.members.length <= size);
    if (team) team.push(...g.members);
    else if (teams.length < maxTeams) teams.push([...g.members]);
    else leftover.push(g);
  }
  const bots = teams.map((t) => (fillBots ? size - t.length : 0));
  if (fillBots) for (let i = teams.length; i < maxTeams; i++) bots.push(size);
  return { teams, leftover, bots };
}
