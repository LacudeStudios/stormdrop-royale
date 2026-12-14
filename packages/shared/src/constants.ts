/**
 * Global tuning values shared by client and server.
 * Units: metres, seconds, radians. +Y is up.
 */

/** Seed for the default island. Client and server must use the same seed to get the same map. */
export const DEFAULT_MAP_SEED = 20261214;

/** The world spans [-MAP_HALF_SIZE, MAP_HALF_SIZE] on X and Z. */
export const MAP_HALF_SIZE = 500;
/** Approximate radius of the land mass. */
export const ISLAND_RADIUS = 390;
/**
 * The spawn island: a small island out at sea where everyone waits for the match to
 * start. Nothing there can hurt anyone, and the bus picks everyone up from it.
 */
export const SPAWN_ISLAND = { x: 400, z: -400, r: 42, height: 3.5 } as const;
/** Heightmap resolution (vertices per side). 257 => ~3.9 m cells. */
export const TERRAIN_RESOLUTION = 257;
export const WATER_LEVEL = 0;
/** Players may not leave this square (keeps them near the island). */
export const PLAY_BOUNDS = MAP_HALF_SIZE - 10;

/** Fixed simulation step. The server will run the same step function. */
export const SIM_HZ = 60;
export const SIM_DT = 1 / SIM_HZ;

export const PLAYER = {
  radius: 0.38,
  standHeight: 1.8,
  crouchHeight: 1.15,
  eyeHeight: 1.55,
  /** Max ledge height the player walks up without jumping (stairs). */
  stepHeight: 0.45,
  /** How far below the feet we still snap to the ground when walking downhill. */
  groundSnap: 0.6,
  speed: {
    crouch: 2.4,
    run: 5.6,
    sprint: 7.9,
  },
  /** Fraction of speed while wading in shallow water. */
  waterSpeedFactor: 0.55,
  jumpVelocity: 8.2,
  gravity: 24,
  terminalVelocity: 55,
  /** Velocity smoothing rates (higher = snappier). */
  groundAccel: 14,
  airAccel: 2.5,
} as const;

export type MovementMode = 'idle' | 'run' | 'sprint' | 'crouch' | 'crouchWalk' | 'jump' | 'fall' | 'wade' | 'dive' | 'glide';
