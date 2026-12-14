import type { AABB } from '../math/aabb.ts';
import { overlaps } from '../math/aabb.ts';

/**
 * Uniform spatial hash over the XZ plane so collision queries only look at
 * boxes near the player instead of every box on the map.
 */
export class ColliderGrid {
  readonly boxes: AABB[] = [];
  private readonly cells = new Map<number, number[]>();
  private marks: number[] = [];
  private markId = 0;

  constructor(readonly cellSize = 8) {}

  private key(cx: number, cz: number): number {
    return (cx + 32768) * 65536 + (cz + 32768);
  }

  /** Take a box out of collision (a destroyed structure or a harvested tree). Its index is never reused. */
  remove(index: number): void {
    const box = this.boxes[index];
    if (!box || box === REMOVED) return;
    this.forEachCell(box, (k) => {
      const list = this.cells.get(k);
      if (!list) return;
      const at = list.indexOf(index);
      if (at >= 0) list.splice(at, 1);
    });
    this.boxes[index] = REMOVED;
  }

  isRemoved(index: number): boolean {
    return this.boxes[index] === REMOVED;
  }

  private forEachCell(box: AABB, fn: (key: number) => void): void {
    const cs = this.cellSize;
    for (let cx = Math.floor(box.minX / cs); cx <= Math.floor(box.maxX / cs); cx++) {
      for (let cz = Math.floor(box.minZ / cs); cz <= Math.floor(box.maxZ / cs); cz++) fn(this.key(cx, cz));
    }
  }

  add(box: AABB): number {
    const index = this.boxes.length;
    this.boxes.push(box);
    this.marks.push(0);
    const cs = this.cellSize;
    for (let cx = Math.floor(box.minX / cs); cx <= Math.floor(box.maxX / cs); cx++) {
      for (let cz = Math.floor(box.minZ / cs); cz <= Math.floor(box.maxZ / cs); cz++) {
        const k = this.key(cx, cz);
        let list = this.cells.get(k);
        if (!list) {
          list = [];
          this.cells.set(k, list);
        }
        list.push(index);
      }
    }
    return index;
  }

  /** Indices of boxes whose grid cells touch `area` (a broad-phase candidate list). */
  query(area: AABB, out: number[] = []): number[] {
    out.length = 0;
    const id = ++this.markId;
    const cs = this.cellSize;
    const cx0 = Math.floor(area.minX / cs);
    const cx1 = Math.floor(area.maxX / cs);
    const cz0 = Math.floor(area.minZ / cs);
    const cz1 = Math.floor(area.maxZ / cs);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const list = this.cells.get(this.key(cx, cz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const idx = list[i];
          if (this.marks[idx] === id) continue;
          this.marks[idx] = id;
          out.push(idx);
        }
      }
    }
    return out;
  }

  overlapsAny(box: AABB): boolean {
    const candidates = this.query(box, scratch);
    for (let i = 0; i < candidates.length; i++) {
      if (overlaps(box, this.boxes[candidates[i]])) return true;
    }
    return false;
  }
}

const scratch: number[] = [];
/** Stand-in for removed boxes: zero-sized and far away, so nothing overlaps or hits it. */
const REMOVED: AABB = { minX: 1e9, minY: 1e9, minZ: 1e9, maxX: 1e9, maxY: 1e9, maxZ: 1e9 };
