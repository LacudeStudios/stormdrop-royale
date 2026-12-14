import { locationAt, Noise2D, WATER_LEVEL, type Terrain } from '@stormdrop/shared';

/**
 * Ground-material weights for any point on the island: grass, dirt, rock, sand, paving.
 * One function drives the terrain shader, grass placement and the minimap, so they always agree.
 */
export const SPLAT_LAYERS = ['grass', 'dirt', 'rock', 'sand', 'paving'] as const;
export type SplatWeights = Float32Array; // length 5, sums to 1

/** Representative sRGB colours of each layer (for the minimap). */
const LAYER_COLORS: [number, number, number][] = [
  [0.36, 0.44, 0.2], [0.42, 0.34, 0.24], [0.48, 0.46, 0.42], [0.79, 0.71, 0.55], [0.58, 0.56, 0.52],
];

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

export function makeSplatFn(terrain: Terrain, seed: number) {
  const patches = new Noise2D(seed ^ 0x5a1a7);
  const shore = new Noise2D(seed ^ 0x51043);
  return (x: number, z: number, out: SplatWeights = new Float32Array(5)): SplatWeights => {
    const y = terrain.heightAt(x, z);
    const slope = terrain.slopeAt(x, z);
    const n = shore.fbm(x * 0.03, z * 0.03, 2);
    let sand = 1 - smooth(1.0 + n * 0.8, 2.6 + n * 0.8, y);
    if (y < WATER_LEVEL) sand = 1;
    let rock = smooth(0.48, 0.8, slope);
    rock = Math.max(rock, smooth(34, 44, y + patches.fbm(x * 0.05, z * 0.05, 2) * 6) * 0.7);
    let dirt = smooth(0.25, 0.55, patches.fbm(x * 0.012, z * 0.012, 3)) * 0.65;
    let paving = 0;

    const loc = locationAt(x, z, 4);
    if (loc) {
      const d = Math.hypot(x - loc.x, z - loc.z) / (loc.radius + 4);
      const inside = clamp01((1 - d) * 4);
      switch (loc.kind) {
        case 'farm': {
          // Ploughed furrows alternating with grass strips.
          const furrow = Math.sin((x + z * 0.3) * 0.45) > -0.1 ? 1 : 0.15;
          dirt = Math.max(dirt, inside * furrow * 0.9);
          break;
        }
        case 'village':
        case 'cove':
        case 'lookout':
          dirt = Math.max(dirt, inside * 0.75);
          break;
        default:
          paving = inside * 0.95;
      }
    }
    sand = clamp01(sand);
    rock = clamp01(rock * (1 - sand));
    paving = clamp01(paving * (1 - sand));
    dirt = clamp01(dirt * (1 - rock) * (1 - sand) * (1 - paving));
    const grass = Math.max(0, 1 - sand - rock - dirt - paving);
    const sum = grass + dirt + rock + sand + paving || 1;
    out[0] = grass / sum;
    out[1] = dirt / sum;
    out[2] = rock / sum;
    out[3] = sand / sum;
    out[4] = paving / sum;
    return out;
  };
}

/** Low-frequency brightness/hue variation so large fields don't look uniform. Returns linear RGB multipliers. */
export function makeTintFn(seed: number) {
  const n = new Noise2D(seed ^ 0x71e7);
  return (x: number, z: number, out: number[] = [1, 1, 1]): number[] => {
    const v = n.fbm(x * 0.008, z * 0.008, 3);
    const w = n.fbm(x * 0.03 + 50, z * 0.03 - 20, 2);
    const b = 0.9 + v * 0.18 + w * 0.06;
    out[0] = b * (1 + v * 0.06);
    out[1] = b;
    out[2] = b * (1 - v * 0.05);
    return out;
  };
}

/** sRGB 0..1 colour of the ground for the minimap. */
export function makeMapColorFn(terrain: Terrain, seed: number) {
  const splat = makeSplatFn(terrain, seed);
  const tint = makeTintFn(seed);
  const w = new Float32Array(5);
  const t = [1, 1, 1];
  const out = [0, 0, 0];
  return (x: number, z: number): number[] => {
    splat(x, z, w);
    tint(x, z, t);
    out[0] = out[1] = out[2] = 0;
    for (let i = 0; i < 5; i++) {
      out[0] += LAYER_COLORS[i][0] * w[i];
      out[1] += LAYER_COLORS[i][1] * w[i];
      out[2] += LAYER_COLORS[i][2] * w[i];
    }
    out[0] *= t[0]; out[1] *= t[1]; out[2] *= t[2];
    return out;
  };
}
