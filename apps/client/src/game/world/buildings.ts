import * as THREE from 'three';
import {
  buildingOpenings, FLOOR_HEIGHT, hashString, Rng,
  type AABB, type BuildingDef, type GameMap, type StaticPart, type WallSurface,
} from '@stormdrop/shared';
import type { GameAssets, ModelPart } from '../assets.ts';
import type { QualitySettings } from '../quality.ts';

/**
 * Buildings are drawn from the same collision boxes the server uses, so what you
 * see is exactly what blocks you. Each box face is assigned a surface (exterior
 * finish, interior plaster, wooden floor, ceiling, roof...) and box-mapped in
 * world space, then all faces sharing a surface are merged into one mesh.
 * Window/door frames, glass, pitched roofs and rooftop clutter are added on top.
 */

const WALL_T = 0.3;
const PITCHED: ReadonlySet<string> = new Set(['village', 'farm', 'cove']);

type Surface =
  | `ext_${WallSurface}` | 'interior' | 'ceiling' | 'floor' | 'stair' | 'concrete'
  | 'roof_flat' | 'fascia' | 'shingles' | 'coping';

class FaceBatch {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  colors: number[] = [];
  indices: number[] = [];
  /** Static part index that the next faces belong to (-1 = none), and where each part's vertices are. */
  static owner = -1;
  readonly ranges = new Map<number, [number, number][]>();

  private record(start: number): void {
    const o = FaceBatch.owner;
    if (o < 0) return;
    let list = this.ranges.get(o);
    if (!list) this.ranges.set(o, (list = []));
    list.push([start, this.positions.length / 3]);
  }

  /** Quad from four corners (counter-clockwise seen from outside). */
  quad(c: number[][], n: number[], tile: number, axis: 'x' | 'y' | 'z', color: number[] | number[][]): void {
    const base = this.positions.length / 3;
    for (let i = 0; i < 4; i++) {
      const [x, y, z] = c[i];
      this.positions.push(x, y, z);
      this.normals.push(n[0], n[1], n[2]);
      const u = axis === 'x' ? z : x;
      const v = axis === 'y' ? z : y;
      this.uvs.push(u / tile, v / tile);
      const col = (Array.isArray(color[0]) ? (color as number[][])[i] : color) as number[];
      this.colors.push(col[0], col[1], col[2]);
    }
    this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    this.record(base);
  }

  /** Arbitrary triangle/quad with explicit UVs. */
  poly(c: number[][], n: number[], uv: number[][], color: number[]): void {
    const base = this.positions.length / 3;
    for (let i = 0; i < c.length; i++) {
      this.positions.push(...c[i]);
      this.normals.push(...n);
      this.uvs.push(...uv[i]);
      this.colors.push(...color);
    }
    for (let i = 1; i < c.length - 1; i++) this.indices.push(base, base + i, base + i + 1);
    this.record(base);
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    g.setIndex(this.indices);
    g.computeBoundingSphere();
    return g;
  }
}

const FACE_DIRS: [number, number, number][] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

function faceCorners(b: AABB, nx: number, ny: number, nz: number): number[][] {
  const { minX: x0, minY: y0, minZ: z0, maxX: x1, maxY: y1, maxZ: z1 } = b;
  if (nx > 0) return [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]];
  if (nx < 0) return [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]];
  if (ny > 0) return [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]];
  if (ny < 0) return [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]];
  if (nz > 0) return [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  return [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]];
}

const lin = (hex: number) => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};
const scale = (c: number[], k: number) => [c[0] * k, c[1] * k, c[2] * k];
const WHITE = [1, 1, 1];
const INTERIOR = lin(0xefe8dc);

export function buildBuildings(map: GameMap, assets: GameAssets, q: QualitySettings): THREE.Group {
  materialCache.clear();
  kitMaterials.clear();
  const batches = new Map<Surface, FaceBatch>();
  const batch = (s: Surface) => {
    let b = batches.get(s);
    if (!b) batches.set(s, (b = new FaceBatch()));
    return b;
  };
  const tile = (s: Surface): number => {
    const tex = surfaceTexture(s);
    return assets.surfaces[tex]?.info.tile ?? 3;
  };

  map.parts.forEach((p, partIndex) => {
    FaceBatch.owner = partIndex;
    if (p.building === undefined) return;
    const b = map.buildings[p.building];
    if (p.kind === 'glass') return;
    for (const [nx, ny, nz] of FACE_DIRS) {
      const corners = faceCorners(p.box, nx, ny, nz);
      const axis = nx !== 0 ? 'x' : ny !== 0 ? 'y' : 'z';
      const { surface, color } = classify(p, b, nx, ny, nz, corners);
      if (!surface) continue;
      batch(surface).quad(corners, [nx, ny, nz], tile(surface), axis, color);
    }
  });
  FaceBatch.owner = -1;
  // The decorative roof (pitched or parapet) disappears with the building's roof part.
  const roofPart = new Map<number, number>();
  map.parts.forEach((p, i) => { if (p.kind === 'roof' && p.building !== undefined) roofPart.set(p.building, i); });

  map.buildings.forEach((b, bi) => {
    // Wooden floor just above the foundation, inside the walls.
    const x0 = b.x - b.w / 2 + WALL_T, x1 = b.x + b.w / 2 - WALL_T;
    const z0 = b.z - b.d / 2 + WALL_T, z1 = b.z + b.d / 2 - WALL_T;
    const y = b.baseY + 0.004;
    batch('floor').quad([[x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0]], [0, 1, 0], tile('floor'), 'y', WHITE);
    const loc = map.locations.find((l) => l.id === b.locationId);
    FaceBatch.owner = roofPart.get(bi) ?? -1;
    if (loc && PITCHED.has(loc.kind)) pitchedRoof(b, batch, tile);
    else parapet(b, batch, tile);
    FaceBatch.owner = -1;
  });

  const group = new THREE.Group();
  group.name = 'buildings';
  const owned: { fb: FaceBatch; geo: THREE.BufferGeometry }[] = [];
  for (const [surface, fb] of batches) {
    const geo = fb.geometry();
    owned.push({ fb, geo });
    const mesh = new THREE.Mesh(geo, surfaceMaterial(surface, assets));
    mesh.castShadow = q.shadows;
    mesh.receiveShadow = q.shadows;
    mesh.name = `buildings:${surface}`;
    group.add(mesh);
  }
  group.add(...buildKits(map, assets, q));
  // Destroyed building parts: collapse their vertices to a point (no triangles left).
  group.userData.hidePart = (partIndex: number) => {
    for (const { fb, geo } of owned) {
      const ranges = fb.ranges.get(partIndex);
      if (!ranges) continue;
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      // Upload only the changed vertices, not the whole island-wide buffer.
      pos.clearUpdateRanges();
      for (const [a, b] of ranges) {
        for (let v = a; v < b; v++) pos.setXYZ(v, 0, -1000, 0);
        pos.addUpdateRange(a * 3, (b - a) * 3);
      }
      pos.needsUpdate = true;
    }
  };
  return group;
}

/** Decide which surface (and vertex colour) a box face gets. */
function classify(
  p: StaticPart, b: BuildingDef, nx: number, ny: number, nz: number, c: number[][],
): { surface: Surface | null; color: number[] | number[][] } {
  const ext: Surface = `ext_${b.wallSurface}`;
  const tinted = b.wallSurface !== 'brick' && b.wallSurface !== 'concrete';
  const wallCol = tinted ? lin(b.wallColor) : WHITE;
  // Exterior: a little darker near the ground (grime), brighter higher up.
  const extCol = (pts: number[][]) => pts.map(([, y]) => scale(wallCol, 0.82 + 0.18 * Math.min(1, (y - b.baseY) / 2.5)));
  // Interior: soft fake ambient occlusion toward floor and ceiling of each storey.
  const intCol = (pts: number[][]) => pts.map(([, y]) => {
    const t = (((y - b.baseY) % FLOOR_HEIGHT) + FLOOR_HEIGHT) % FLOOR_HEIGHT / FLOOR_HEIGHT;
    const k = y - b.baseY > 0.01 && t < 0.01 ? 0.86 : 0.74 + 0.24 * Math.sin(Math.PI * Math.min(1, t * 1.15));
    return scale(INTERIOR, k);
  });

  switch (p.kind) {
    case 'wall': {
      if (ny !== 0) return { surface: ext, color: extCol(c) };
      const fx = (c[0][0] + c[2][0]) / 2;
      const fz = (c[0][2] + c[2][2]) / 2;
      const span = Math.max(Math.abs(c[0][0] - c[2][0]), Math.abs(c[0][2] - c[2][2]));
      // Thin faces are the reveals of doors and windows: same finish as the outside.
      if (span <= WALL_T + 0.01) return { surface: ext, color: extCol(c) };
      const inward = nx * (b.x - fx) + nz * (b.z - fz) > 0;
      return inward ? { surface: 'interior', color: intCol(c) } : { surface: ext, color: extCol(c) };
    }
    case 'floor':
      if (ny > 0) return { surface: 'floor', color: WHITE };
      if (ny < 0) return { surface: 'ceiling', color: scale(INTERIOR, 0.95) };
      return { surface: 'interior', color: scale(INTERIOR, 0.9) };
    case 'stair':
      if (ny < 0) return { surface: null, color: WHITE };
      return { surface: 'stair', color: ny > 0 ? WHITE : scale(WHITE, 0.85) };
    case 'foundation':
      if (ny < 0) return { surface: null, color: WHITE };
      return { surface: 'concrete', color: ny > 0 ? WHITE : scale(WHITE, 0.9) };
    case 'roof': {
      if (ny > 0) return { surface: 'roof_flat', color: WHITE };
      if (ny < 0) return { surface: 'ceiling', color: scale(INTERIOR, 0.95) };
      return { surface: 'fascia', color: lin(b.roofColor) };
    }
    default:
      return { surface: null, color: WHITE };
  }
}

function surfaceTexture(s: Surface): string {
  switch (s) {
    case 'interior': case 'ceiling': return 'plaster';
    case 'floor': case 'stair': return 'wood_floor';
    case 'concrete': case 'coping': return 'concrete';
    case 'roof_flat': return 'roof_gravel';
    case 'shingles': return 'roof_shingles';
    case 'fascia': return 'plaster';
    default: return s.slice(4); // ext_<surface>
  }
}

const materialCache = new Map<Surface, THREE.MeshStandardMaterial>();

function surfaceMaterial(s: Surface, assets: GameAssets): THREE.MeshStandardMaterial {
  const cached = materialCache.get(s);
  if (cached) return cached;
  const tex = assets.surfaces[surfaceTexture(s)];
  const metal = s === 'ext_metal_siding';
  const m = new THREE.MeshStandardMaterial({
    map: tex?.map ?? null,
    normalMap: tex?.normalMap ?? null,
    vertexColors: true,
    roughness: metal ? 0.62 : s === 'floor' || s === 'stair' ? 0.6 : 0.92,
    metalness: metal ? 0.12 : 0,
  });
  if (s === 'shingles') m.side = THREE.DoubleSide;
  materialCache.set(s, m);
  return m;
}

/** Low wall around a flat roof, with a concrete coping on top. Visual only. */
function parapet(b: BuildingDef, batch: (s: Surface) => FaceBatch, tile: (s: Surface) => number): void {
  const roofTop = b.baseY + b.floors * FLOOR_HEIGHT + 0.4;
  const o = 0.45;
  const x0 = b.x - b.w / 2 - o, x1 = b.x + b.w / 2 + o;
  const z0 = b.z - b.d / 2 - o, z1 = b.z + b.d / 2 + o;
  const t = 0.22;
  const h = 0.55;
  const ext: Surface = `ext_${b.wallSurface}`;
  const tinted = b.wallSurface !== 'brick' && b.wallSurface !== 'concrete';
  const col = tinted ? lin(b.wallColor) : WHITE;
  const boxes: AABB[] = [
    { minX: x0, minY: roofTop, minZ: z0, maxX: x1, maxY: roofTop + h, maxZ: z0 + t },
    { minX: x0, minY: roofTop, minZ: z1 - t, maxX: x1, maxY: roofTop + h, maxZ: z1 },
    { minX: x0, minY: roofTop, minZ: z0 + t, maxX: x0 + t, maxY: roofTop + h, maxZ: z1 - t },
    { minX: x1 - t, minY: roofTop, minZ: z0 + t, maxX: x1, maxY: roofTop + h, maxZ: z1 - t },
  ];
  for (const box of boxes) {
    for (const [nx, ny, nz] of FACE_DIRS) {
      if (ny < 0) continue;
      const c = faceCorners(box, nx, ny, nz);
      const axis = nx !== 0 ? 'x' : ny !== 0 ? 'y' : 'z';
      if (ny > 0) {
        const cap = { ...box, minY: box.maxY, maxY: box.maxY + 0.06, minX: box.minX - 0.04, maxX: box.maxX + 0.04, minZ: box.minZ - 0.04, maxZ: box.maxZ + 0.04 };
        for (const [cx, cy, cz] of FACE_DIRS) {
          const cc = faceCorners(cap, cx, cy, cz);
          batch('coping').quad(cc, [cx, cy, cz], tile('coping'), cx !== 0 ? 'x' : cy !== 0 ? 'y' : 'z', WHITE);
        }
        continue;
      }
      batch(ext).quad(c, [nx, ny, nz], tile(ext), axis, col);
    }
  }
}

/** Gable roof over the flat roof slab, ridge along the longer side. Visual only (no one can reach roofs yet). */
function pitchedRoof(b: BuildingDef, batch: (s: Surface) => FaceBatch, tile: (s: Surface) => number): void {
  const base = b.baseY + b.floors * FLOOR_HEIGHT + 0.4;
  const o = 0.45;
  const alongX = b.w >= b.d;
  const halfSpan = (alongX ? b.d : b.w) / 2 + o;
  const halfLen = (alongX ? b.w : b.d) / 2 + o;
  const pitch = Math.tan(THREE.MathUtils.degToRad(30));
  const rise = halfSpan * pitch;
  const slopeLen = Math.hypot(halfSpan, rise);
  const roofCol = lin(b.roofColor);
  const shingleCol = [0.18 + roofCol[0] * 0.75, 0.18 + roofCol[1] * 0.75, 0.18 + roofCol[2] * 0.75];
  const tl = tile('shingles');
  // Local frame: a = along the ridge, s = across. Convert to world.
  const P = (a: number, s: number, y: number) => (alongX ? [b.x + a, y, b.z + s] : [b.x + s, y, b.z + a]);
  const N = (s: number) => (alongX
    ? new THREE.Vector3(0, halfSpan, s * rise) : new THREE.Vector3(s * rise, halfSpan, 0)).normalize().toArray();
  for (const side of [-1, 1]) {
    const c = [P(-halfLen, side * halfSpan, base), P(halfLen, side * halfSpan, base), P(halfLen, 0, base + rise), P(-halfLen, 0, base + rise)];
    const uv = [[-halfLen / tl, 0], [halfLen / tl, 0], [halfLen / tl, slopeLen / tl], [-halfLen / tl, slopeLen / tl]];
    const n = N(side);
    // Keep counter-clockwise winding seen from above the slope.
    const flip = (side > 0) !== alongX;
    const ordered = flip ? [c[1], c[0], c[3], c[2]] : c;
    const uvo = flip ? [uv[1], uv[0], uv[3], uv[2]] : uv;
    batch('shingles').poly(ordered, n, uvo, shingleCol);
  }
  // Gable ends in the wall finish.
  const ext: Surface = `ext_${b.wallSurface}`;
  const tinted = b.wallSurface !== 'brick' && b.wallSurface !== 'concrete';
  const col = tinted ? lin(b.wallColor) : WHITE;
  const te = tile(ext);
  const inset = o;
  for (const end of [-1, 1]) {
    const a = end * (halfLen - inset);
    const hs = halfSpan - o;
    const r2 = hs * pitch;
    const tri = [P(a, -hs, base - 0.4), P(a, hs, base - 0.4), P(a, hs, base), P(a, 0, base + r2), P(a, -hs, base)];
    const n = alongX ? [end, 0, 0] : [0, 0, end];
    const uv = tri.map((p) => [(alongX ? p[2] : p[0]) / te, p[1] / te]);
    const flip = (end > 0) === alongX;
    const ordered = flip ? [...tri].reverse() : tri;
    const uvo = flip ? [...uv].reverse() : uv;
    batch(ext).poly(ordered, n, uvo, col);
  }
}

// ----------------------------------------------------------------------------- instanced kit pieces

interface KitInstance { m: THREE.Matrix4; color?: THREE.Color }

const TRIMS = [0xebe6dc, 0xd9d2c4, 0x3b3a36, 0x5a4634, 0x6f7b72];

function buildKits(map: GameMap, assets: GameAssets, q: QualitySettings): THREE.Object3D[] {
  const kits = new Map<string, KitInstance[]>();
  const push = (name: string, m: THREE.Matrix4, color?: THREE.Color) => {
    const list = kits.get(name) ?? [];
    list.push({ m, color });
    kits.set(name, list);
  };
  const rotFor = [0, -Math.PI / 2, Math.PI, Math.PI / 2]; // side 0 N, 1 E, 2 S, 3 W (kit outside = -Z)
  const up = new THREE.Vector3(0, 1, 0);
  const qtn = new THREE.Quaternion();
  const one = new THREE.Vector3(1, 1, 1);

  map.buildings.forEach((b) => {
    const rng = new Rng(hashString(`kit:${b.id}`) ^ map.seed);
    const trim = new THREE.Color(TRIMS[rng.int(0, TRIMS.length - 1)]);
    for (const o of buildingOpenings(b)) {
      qtn.setFromAxisAngle(up, rotFor[o.side]);
      const m = new THREE.Matrix4().compose(new THREE.Vector3(o.x, o.y, o.z), qtn, one);
      push(o.kind, m, trim);
    }
    const loc = map.locations.find((l) => l.id === b.locationId);
    const roofTop = b.baseY + b.floors * FLOOR_HEIGHT + 0.4;
    if (loc && PITCHED.has(loc.kind)) {
      if (rng.next() < 0.75) {
        const alongX = b.w >= b.d;
        const halfLen = (alongX ? b.w : b.d) / 2;
        const a = rng.range(-halfLen * 0.6, halfLen * 0.6);
        const halfSpan = (alongX ? b.d : b.w) / 2 + 0.45;
        const ridge = roofTop + halfSpan * Math.tan(THREE.MathUtils.degToRad(30));
        const pos = alongX ? new THREE.Vector3(b.x + a, ridge - 0.9, b.z) : new THREE.Vector3(b.x, ridge - 0.9, b.z + a);
        push('chimney', new THREE.Matrix4().makeTranslation(pos.x, pos.y, pos.z));
      }
    } else {
      const spots = rng.int(1, 3);
      for (let i = 0; i < spots; i++) {
        const px = b.x + rng.range(-b.w / 2 + 1.2, b.w / 2 - 1.2);
        const pz = b.z + rng.range(-b.d / 2 + 1.2, b.d / 2 - 1.2);
        qtn.setFromAxisAngle(up, rng.int(0, 3) * Math.PI / 2);
        const m = new THREE.Matrix4().compose(new THREE.Vector3(px, roofTop, pz), qtn, one);
        push(rng.next() < 0.55 ? 'ac_unit' : 'roof_vent', m);
      }
    }
  });

  // Loot crates use the crate model, scaled to their collider.
  for (const c of map.crates) {
    push('crate', new THREE.Matrix4().compose(new THREE.Vector3(c.x, c.y - 0.02, c.z), new THREE.Quaternion(), new THREE.Vector3(c.size, c.size, c.size)));
  }

  const out: THREE.Object3D[] = [];
  for (const [name, list] of kits) {
    const parts = assets.models.get(name);
    if (!parts) continue;
    for (const part of parts) {
      const mesh = new THREE.InstancedMesh(part.geometry, kitMaterial(part, assets), list.length);
      list.forEach((inst, i) => {
        mesh.setMatrixAt(i, inst.m);
        if (part.material === 'trim') mesh.setColorAt(i, inst.color ?? new THREE.Color(0xebe6dc));
      });
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.castShadow = q.shadows && part.material !== 'glass';
      mesh.receiveShadow = q.shadows;
      mesh.computeBoundingSphere();
      mesh.name = `kit:${name}:${part.material}`;
      out.push(mesh);
    }
  }
  return out;
}

const kitMaterials = new Map<string, THREE.MeshStandardMaterial>();

function kitMaterial(part: ModelPart, assets: GameAssets): THREE.MeshStandardMaterial {
  const key = part.material;
  const cached = kitMaterials.get(key);
  if (cached) return cached;
  let m: THREE.MeshStandardMaterial;
  const s = assets.surfaces;
  switch (key) {
    case 'glass':
      m = new THREE.MeshStandardMaterial({ color: 0x2a3a42, roughness: 0.04, metalness: 0.1, transparent: true, opacity: 0.55, envMapIntensity: 1.6 });
      m.depthWrite = false;
      break;
    case 'trim':
      m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55 });
      break;
    case 'sill':
      m = new THREE.MeshStandardMaterial({ color: 0xb8b2a6, roughness: 0.85, map: s.concrete?.map ?? null });
      break;
    case 'crate':
      // Steel supply crates: the island's source of metal.
      m = new THREE.MeshStandardMaterial({
        map: s.metal_siding?.map ?? null, normalMap: s.metal_siding?.normalMap ?? null,
        color: 0x7f9aa8, roughness: 0.5, metalness: 0.6,
      });
      break;
    case 'metal':
      m = new THREE.MeshStandardMaterial({ color: 0x9aa0a4, roughness: 0.45, metalness: 0.6 });
      break;
    case 'darkmetal':
      m = new THREE.MeshStandardMaterial({ color: 0x2c2f31, roughness: 0.5, metalness: 0.5 });
      break;
    case 'brick':
      m = new THREE.MeshStandardMaterial({ map: s.brick?.map ?? null, normalMap: s.brick?.normalMap ?? null, roughness: 0.9 });
      break;
    case 'concrete':
      m = new THREE.MeshStandardMaterial({ map: s.concrete?.map ?? null, roughness: 0.9 });
      break;
    default:
      m = new THREE.MeshStandardMaterial({ color: 0x888888 });
  }
  kitMaterials.set(key, m);
  return m;
}
