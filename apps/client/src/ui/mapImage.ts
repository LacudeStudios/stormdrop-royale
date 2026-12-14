import { MAP_HALF_SIZE, WATER_LEVEL, type GameMap } from '@stormdrop/shared';
import { makeMapColorFn } from '../game/world/splat.ts';

/** Render the island to a data URL once, for the minimap. */
export function renderMapImage(map: GameMap, size = 256): string {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d')!;
  const img = g.createImageData(size, size);
  const colorAt = makeMapColorFn(map.terrain, map.seed);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const x = -MAP_HALF_SIZE + ((px + 0.5) / size) * MAP_HALF_SIZE * 2;
      const z = -MAP_HALF_SIZE + ((py + 0.5) / size) * MAP_HALF_SIZE * 2;
      const h = map.terrain.heightAt(x, z);
      const i = (py * size + px) * 4;
      if (h < WATER_LEVEL) {
        const d = Math.max(0, Math.min(1, -h / 12));
        img.data[i] = 46 - d * 26; img.data[i + 1] = 118 - d * 50; img.data[i + 2] = 132 - d * 40;
      } else {
        const c = colorAt(x, z);
        const shade = 0.9 + Math.min(0.25, h / 160);
        img.data[i] = Math.min(255, c[0] * 255 * shade);
        img.data[i + 1] = Math.min(255, c[1] * 255 * shade);
        img.data[i + 2] = Math.min(255, c[2] * 255 * shade);
      }
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  // Building footprints.
  g.fillStyle = 'rgba(52,48,44,0.9)';
  const k = size / (MAP_HALF_SIZE * 2);
  for (const b of map.buildings) {
    g.fillRect((b.x - b.w / 2 + MAP_HALF_SIZE) * k, (b.z - b.d / 2 + MAP_HALF_SIZE) * k, Math.max(1, b.w * k), Math.max(1, b.d * k));
  }
  return canvas.toDataURL();
}
