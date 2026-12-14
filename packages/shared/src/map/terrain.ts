import { ISLAND_RADIUS, MAP_HALF_SIZE, TERRAIN_RESOLUTION, SPAWN_ISLAND } from '../constants.ts';
import { Noise2D } from '../math/noise.ts';
import { lerp, smoothstep } from '../math/util.ts';
import { LOCATIONS, MOUNTAIN } from './locations.ts';

/**
 * Island heightfield.
 *
 * Heights are evaluated once on a regular grid, then queried with the SAME
 * triangle interpolation the client uses to build the terrain mesh, so the
 * ground the player stands on matches what they see exactly. The server
 * builds the identical grid from the same seed for movement validation.
 */
export class Terrain {
  readonly resolution = TERRAIN_RESOLUTION;
  readonly size = MAP_HALF_SIZE * 2;
  readonly cellSize: number;
  readonly heights: Float32Array;
  private readonly noise: Noise2D;
  private readonly flatHeights: number[];

  constructor(readonly seed: number) {
    this.noise = new Noise2D(seed);
    this.cellSize = this.size / (this.resolution - 1);
    this.flatHeights = LOCATIONS.map((l) => Math.max(this.rawHeight(l.x, l.z), 2.5));
    this.heights = new Float32Array(this.resolution * this.resolution);
    for (let iz = 0; iz < this.resolution; iz++) {
      for (let ix = 0; ix < this.resolution; ix++) {
        const x = -MAP_HALF_SIZE + ix * this.cellSize;
        const z = -MAP_HALF_SIZE + iz * this.cellSize;
        this.heights[iz * this.resolution + ix] = this.shapedHeight(x, z);
      }
    }
  }

  /** Natural terrain before towns are flattened. */
  rawHeight(x: number, z: number): number {
    const n = this.noise;
    const r = Math.hypot(x, z);
    const coastWarp = n.fbm(x * 0.0045 + 11.3, z * 0.0045 - 7.1, 3) * 0.2;
    const d = r / ISLAND_RADIUS + coastWarp;
    const land = smoothstep(1.0, 0.76, d);
    const hills = n.fbm(x * 0.0055, z * 0.0055, 4) * 0.5 + 0.5;
    const base = 2.5 + Math.pow(Math.max(hills, 0), 1.6) * 24;
    const mdx = x - MOUNTAIN.x;
    const mdz = z - MOUNTAIN.z;
    const mountain = MOUNTAIN.height * Math.exp(-(mdx * mdx + mdz * mdz) / (2 * MOUNTAIN.sigma * MOUNTAIN.sigma));
    return lerp(-14, base + mountain, land);
  }

  /** Raw terrain with each named location blended to a flat plateau. */
  private shapedHeight(x: number, z: number): number {
    let h = this.rawHeight(x, z);
    for (let i = 0; i < LOCATIONS.length; i++) {
      const loc = LOCATIONS[i];
      const dist = Math.hypot(x - loc.x, z - loc.z);
      const t = smoothstep(loc.radius + 32, loc.radius, dist);
      if (t > 0) h = lerp(h, this.flatHeights[i], t);
    }
    // The spawn island: a low, flat round island with a sloping beach.
    const sd = Math.hypot(x - SPAWN_ISLAND.x, z - SPAWN_ISLAND.z);
    const st = smoothstep(SPAWN_ISLAND.r + 18, SPAWN_ISLAND.r, sd);
    if (st > 0) h = lerp(h, SPAWN_ISLAND.height, st);
    return h;
  }

  /** Height of the plateau at a named location. */
  locationHeight(index: number): number {
    return this.flatHeights[index];
  }

  private gridHeight(ix: number, iz: number): number {
    const r = this.resolution;
    ix = ix < 0 ? 0 : ix >= r ? r - 1 : ix;
    iz = iz < 0 ? 0 : iz >= r ? r - 1 : iz;
    return this.heights[iz * r + ix];
  }

  /**
   * Ground height at (x, z). Each grid cell is split into two triangles along
   * the diagonal from (ix, iz+1) to (ix+1, iz); the client mesh uses the same split.
   */
  heightAt(x: number, z: number): number {
    const gx = (x + MAP_HALF_SIZE) / this.cellSize;
    const gz = (z + MAP_HALF_SIZE) / this.cellSize;
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const fx = gx - ix;
    const fz = gz - iz;
    const h00 = this.gridHeight(ix, iz);
    const h10 = this.gridHeight(ix + 1, iz);
    const h01 = this.gridHeight(ix, iz + 1);
    const h11 = this.gridHeight(ix + 1, iz + 1);
    if (fx + fz <= 1) return h00 + (h10 - h00) * fx + (h01 - h00) * fz;
    return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
  }

  /** Approximate slope (0 = flat, 1 = 45 degrees). */
  slopeAt(x: number, z: number): number {
    const e = 1.5;
    const dx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
    const dz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
    return Math.hypot(dx, dz) / (2 * e);
  }
}
