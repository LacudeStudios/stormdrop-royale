import { ISLAND_RADIUS } from '../constants.ts';
import { Rng } from '../math/rng.ts';

export interface StormPhase {
  /** Seconds the circle holds before it starts closing. */
  wait: number;
  /** Seconds it takes to close to the next circle. */
  shrink: number;
  /** Radius of the circle it closes to. */
  radius: number;
  /** Damage per second outside the circle during this phase. */
  dps: number;
}

/** About 8 minutes from drop to the final circle. */
export const STORM_PHASES: StormPhase[] = [
  { wait: 60, shrink: 45, radius: 250, dps: 1 },
  { wait: 45, shrink: 40, radius: 150, dps: 2 },
  { wait: 35, shrink: 35, radius: 85, dps: 4 },
  { wait: 30, shrink: 30, radius: 45, dps: 7 },
  { wait: 25, shrink: 25, radius: 18, dps: 10 },
  { wait: 20, shrink: 25, radius: 0, dps: 15 },
];

export const STORM_START_RADIUS = ISLAND_RADIUS + 60;

export interface Circle { x: number; z: number; r: number }

/** Where the storm is at a moment, and where it's going next (for the map). */
export interface StormState {
  current: Circle;
  next: Circle;
  phase: number;
  /** 'wait' (holding) or 'shrink' (closing). */
  stage: 'wait' | 'shrink' | 'done';
  /** Seconds until the stage changes. */
  remaining: number;
  dps: number;
}

/**
 * The whole storm path, decided at the start of the match from its seed. Each circle
 * lies entirely inside the one before (so it never jumps onto you) and is biased toward
 * land.
 */
export class Storm {
  readonly circles: Circle[];

  constructor(seed: number, isLand: (x: number, z: number) => boolean) {
    const rng = new Rng(seed);
    this.circles = [{ x: 0, z: 0, r: STORM_START_RADIUS }];
    for (const ph of STORM_PHASES) {
      const prev = this.circles[this.circles.length - 1];
      let best: Circle = { x: prev.x, z: prev.z, r: ph.radius };
      const slack = Math.max(0, Math.min(prev.r, ISLAND_RADIUS) - ph.radius);
      for (let t = 0; t < 30; t++) {
        const a = rng.next() * Math.PI * 2;
        const d = Math.sqrt(rng.next()) * slack;
        const c = { x: prev.x + Math.cos(a) * d, z: prev.z + Math.sin(a) * d, r: ph.radius };
        if (isLand(c.x, c.z)) {
          best = c;
          break;
        }
      }
      this.circles.push(best);
    }
  }

  /** State `t` seconds after the battle started. */
  at(t: number): StormState {
    let start = 0;
    for (let i = 0; i < STORM_PHASES.length; i++) {
      const ph = STORM_PHASES[i];
      const from = this.circles[i];
      const to = this.circles[i + 1];
      if (t < start + ph.wait) {
        return { current: from, next: to, phase: i, stage: 'wait', remaining: start + ph.wait - t, dps: ph.dps };
      }
      if (t < start + ph.wait + ph.shrink) {
        const f = (t - start - ph.wait) / ph.shrink;
        const current = { x: from.x + (to.x - from.x) * f, z: from.z + (to.z - from.z) * f, r: from.r + (to.r - from.r) * f };
        return { current, next: to, phase: i, stage: 'shrink', remaining: start + ph.wait + ph.shrink - t, dps: ph.dps };
      }
      start += ph.wait + ph.shrink;
    }
    const last = this.circles[this.circles.length - 1];
    return { current: last, next: last, phase: STORM_PHASES.length, stage: 'done', remaining: 0, dps: STORM_PHASES[STORM_PHASES.length - 1].dps };
  }
}

/**
 * You only take storm damage once you are this far past the wall (m): the wall players
 * see is a little behind the server's (network delay), so standing right at it is safe.
 */
export const STORM_GRACE = 1.5;

export function insideCircle(c: Circle, x: number, z: number): boolean {
  return Math.hypot(x - c.x, z - c.z) <= c.r;
}
