import * as THREE from 'three';
import { hashString, type GameMap, type Terrain } from '@stormdrop/shared';
import type { GameAssets, ModelPart } from '../assets.ts';
import type { QualitySettings } from '../quality.ts';
import { patchFoliage, shaderTime } from './shaderPatches.ts';
import { translucencyGLSL } from './atmosphere.ts';
import { makeSplatFn } from './splat.ts';

/**
 * Trees: four Blender-modelled variants, each with a detailed and a far (LOD1)
 * version, drawn with instancing. Every few frames the visible set is rebuilt:
 * near trees use LOD0, far ones LOD1, and trees outside both the view and the
 * shadow area are skipped. ~1100 trees cost a handful of draw calls.
 */

const VARIANTS = ['tree_broad_a', 'tree_broad_b', 'tree_pine_a', 'tree_pine_b'] as const;

interface LodSet {
  meshes: THREE.InstancedMesh[]; // one per material
}

interface VariantGroup {
  matrices: Float32Array; // 16 per tree
  centres: Float32Array; // x, y, z, radius per tree
  lods: [LodSet, LodSet];
}

export class Forest {
  readonly group = new THREE.Group();
  private readonly variants: VariantGroup[] = [];
  private readonly lodDistance: number;
  private readonly maxDistance: number;
  private readonly shadowRadius: number;
  private readonly lastCam = new THREE.Vector3(Infinity, 0, 0);
  private readonly lastDir = new THREE.Vector3();
  private readonly frustum = new THREE.Frustum();
  private readonly projView = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere();
  private readonly removed = new Set<number>();
  /** Per variant: map tree index for each slot. */
  private readonly ids: number[][] = [];

  constructor(map: GameMap, assets: GameAssets, q: QualitySettings) {
    this.group.name = 'forest';
    this.lodDistance = q.level === 'low' ? 45 : q.level === 'medium' ? 80 : 120;
    this.maxDistance = q.fogFar;
    this.shadowRadius = q.shadows ? 55 : 0;
    const materials = treeMaterials(assets, q);

    const buckets: number[][] = VARIANTS.map(() => []);
    map.trees.forEach((t, i) => {
      const sub = hashString(`tree${i}`) & 1;
      buckets[(t.variant === 0 ? 2 : 0) + sub].push(i);
    });

    const m = new THREE.Matrix4();
    const qn = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    VARIANTS.forEach((name, vi) => {
      const ids = buckets[vi];
      this.ids.push(ids);
      const matrices = new Float32Array(ids.length * 16);
      const centres = new Float32Array(ids.length * 4);
      ids.forEach((ti, k) => {
        const t = map.trees[ti];
        qn.setFromAxisAngle(up, t.rotY);
        m.compose(pos.set(t.x, t.y - 0.15, t.z), qn, scl.setScalar(t.scale));
        m.toArray(matrices, k * 16);
        const h = (vi >= 2 ? 6.5 : 5.5) * t.scale;
        centres.set([t.x, t.y + h, t.z, h * 1.15], k * 4);
      });
      const lods = [name, `${name}_lod1`].map((model) => {
        const parts = assets.models.get(model) ?? [];
        const meshes = parts.map((p) => this.instanced(p, materials, ids.length, q));
        return { meshes };
      }) as [LodSet, LodSet];
      this.variants.push({ matrices, centres, lods });
    });
  }

  private instanced(part: ModelPart, materials: Record<string, THREE.Material>, count: number, q: QualitySettings): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(part.geometry, materials[part.material] ?? materials.bark, Math.max(1, count));
    mesh.count = 0;
    mesh.castShadow = q.shadows;
    mesh.receiveShadow = q.shadows && part.material !== 'bark';
    mesh.frustumCulled = false; // we cull per instance ourselves
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.name = `tree:${part.material}`;
    this.group.add(mesh);
    return mesh;
  }

  /** Hide a tree for good (chopped down). */
  hide(treeIndex: number): void {
    this.removed.add(treeIndex);
    this.lastCam.set(Infinity, 0, 0); // force a re-select next frame
  }

  /** Re-select visible trees when the camera has moved or turned enough. */
  update(camera: THREE.Camera, focus: THREE.Vector3): void {
    const dir = camera.getWorldDirection(new THREE.Vector3());
    if (camera.position.distanceToSquared(this.lastCam) < 4 && dir.dot(this.lastDir) > 0.985) return;
    this.lastCam.copy(camera.position);
    this.lastDir.copy(dir);
    this.projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projView);
    const cx = camera.position.x;
    const cz = camera.position.z;
    const lod2 = this.lodDistance * this.lodDistance;
    const max2 = this.maxDistance * this.maxDistance;
    const sh2 = this.shadowRadius * this.shadowRadius;
    this.variants.forEach((v, vi) => {
      const ids = this.ids[vi];
      let n0 = 0;
      let n1 = 0;
      const count = v.centres.length / 4;
      const l0 = v.lods[0].meshes;
      const l1 = v.lods[1].meshes;
      for (let i = 0; i < count; i++) {
        if (this.removed.size && this.removed.has(ids[i])) continue;
        const x = v.centres[i * 4];
        const z = v.centres[i * 4 + 2];
        const d2 = (x - cx) * (x - cx) + (z - cz) * (z - cz);
        if (d2 > max2) continue;
        const fd2 = (x - focus.x) * (x - focus.x) + (z - focus.z) * (z - focus.z);
        this.sphere.center.set(x, v.centres[i * 4 + 1], z);
        this.sphere.radius = v.centres[i * 4 + 3];
        // Keep trees near the player even when off-screen: they still cast visible shadows.
        if (fd2 > sh2 && !this.frustum.intersectsSphere(this.sphere)) continue;
        const target = d2 < lod2 ? l0 : l1;
        const slot = d2 < lod2 ? n0++ : n1++;
        for (const mesh of target) {
          (mesh.instanceMatrix.array as Float32Array).set(v.matrices.subarray(i * 16, i * 16 + 16), slot * 16);
        }
      }
      for (const mesh of l0) { mesh.count = n0; mesh.instanceMatrix.needsUpdate = true; }
      for (const mesh of l1) { mesh.count = n1; mesh.instanceMatrix.needsUpdate = true; }
    });
  }
}

function treeMaterials(assets: GameAssets, q: QualitySettings): Record<string, THREE.Material> {
  const bark = new THREE.MeshStandardMaterial({
    map: assets.surfaces.bark?.map ?? null,
    normalMap: assets.surfaces.bark?.normalMap ?? null,
    roughness: 0.95,
  });
  const leaves = new THREE.MeshStandardMaterial({
    map: assets.cards.leaves, alphaTest: 0.45, side: THREE.DoubleSide, vertexColors: true,
    roughness: 0.85, alphaToCoverage: q.antialias,
  });
  patchFoliage(leaves, 0.012);
  const pine = new THREE.MeshStandardMaterial({
    map: assets.cards.pine, alphaTest: 0.45, side: THREE.DoubleSide, vertexColors: true,
    roughness: 0.9, alphaToCoverage: q.antialias,
  });
  patchFoliage(pine, 0.006);
  return { bark, leaves, pine };
}

/**
 * Grass tufts scattered on grassy ground around the camera (medium/high only).
 * Placement is deterministic per 8 m cell, so tufts never jump as you move;
 * they shrink away at the edge of the radius instead of popping.
 */
export class GrassField {
  readonly mesh: THREE.InstancedMesh | null = null;
  private readonly cellSize = 8;
  private readonly radius: number;
  private readonly perCell: number;
  private readonly cache = new Map<string, Float32Array>();
  private lastCell = '';
  private readonly splat: (x: number, z: number, out?: Float32Array) => Float32Array;
  private readonly uniforms = { uCenter: { value: new THREE.Vector3() }, uRadius: { value: 0 } };

  constructor(private readonly map: GameMap, assets: GameAssets, q: QualitySettings) {
    this.radius = q.level === 'high' ? 52 : 36;
    this.perCell = q.level === 'high' ? 26 : 16;
    this.splat = makeSplatFn(map.terrain, map.seed);
    if (q.level === 'low') return;
    const cells = Math.ceil((this.radius * 2) / this.cellSize + 1) ** 2;
    const geo = tuftGeometry();
    const mat = new THREE.MeshStandardMaterial({
      map: assets.cards.grass, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.95, color: 0xa3ae86,
      alphaToCoverage: q.antialias,
    });
    this.uniforms.uRadius.value = this.radius;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = shaderTime;
      shader.uniforms.uCenter = this.uniforms.uCenter;
      shader.uniforms.uRadius = this.uniforms.uRadius;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform vec3 uCenter;\nuniform float uRadius;')
        .replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
          {
            vec3 origin = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
            float fade = 1.0 - smoothstep(uRadius * 0.7, uRadius, distance(origin.xz, uCenter.xz));
            transformed *= fade;
            float sway = sin(uTime * 2.1 + origin.x * 0.35 + origin.z * 0.27) * 0.08 * transformed.y;
            transformed.x += sway;
          }`);
      // Lit like the ground beneath (normals point up), so tufts never look darker from behind.
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <normal_fragment_begin>',
        '#include <normal_fragment_begin>\n#ifdef DOUBLE_SIDED\n  normal *= faceDirection;\n  nonPerturbedNormal *= faceDirection;\n#endif',
      ).replace('#include <opaque_fragment>', `${translucencyGLSL(0.28)}\n#include <opaque_fragment>`);
    };
    mat.customProgramCacheKey = () => 'grass';
    const mesh = new THREE.InstancedMesh(geo, mat, cells * this.perCell);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.receiveShadow = q.shadows;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.name = 'grass';
    (this as { mesh: THREE.InstancedMesh | null }).mesh = mesh;
  }

  update(focus: THREE.Vector3): void {
    if (!this.mesh) return;
    this.uniforms.uCenter.value.copy(focus);
    const ccx = Math.floor(focus.x / this.cellSize);
    const ccz = Math.floor(focus.z / this.cellSize);
    const key = `${ccx},${ccz}`;
    if (key === this.lastCell) return;
    this.lastCell = key;
    const reach = Math.ceil(this.radius / this.cellSize);
    const arr = this.mesh.instanceMatrix.array as Float32Array;
    let n = 0;
    for (let dz = -reach; dz <= reach; dz++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const cell = this.cell(ccx + dx, ccz + dz);
        const count = cell.length / 16;
        for (let i = 0; i < count && n < this.mesh.instanceMatrix.count; i++) {
          arr.set(cell.subarray(i * 16, i * 16 + 16), n * 16);
          n++;
        }
      }
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.cache.size > 4000) this.cache.clear();
  }

  private cell(cx: number, cz: number): Float32Array {
    const key = `${cx},${cz}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const terrain: Terrain = this.map.terrain;
    let s = (hashString(key) ^ this.map.seed) >>> 0;
    const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    const w = new Float32Array(5);
    const out: number[] = [];
    const m = new THREE.Matrix4();
    const qn = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const p = new THREE.Vector3();
    const sc = new THREE.Vector3();
    for (let i = 0; i < this.perCell; i++) {
      const x = (cx + rnd()) * this.cellSize;
      const z = (cz + rnd()) * this.cellSize;
      const yaw = rnd() * Math.PI;
      const size = 0.7 + rnd() * 0.7;
      const keep = rnd();
      this.splat(x, z, w);
      if (w[0] < 0.55 || keep > w[0]) continue;
      const y = terrain.heightAt(x, z);
      if (y < 1.2) continue;
      // Not inside buildings or other solid props.
      if (this.map.grid.overlapsAny({ minX: x - 0.2, minY: y - 0.2, minZ: z - 0.2, maxX: x + 0.2, maxY: y + 0.4, maxZ: z + 0.2 })) continue;
      qn.setFromAxisAngle(up, yaw);
      m.compose(p.set(x, y - 0.03, z), qn, sc.set(size, size * (0.8 + w[0] * 0.4), size));
      out.push(...m.elements);
    }
    const arr = new Float32Array(out);
    this.cache.set(key, arr);
    return arr;
  }
}

/** Two crossed 1 m x 0.5 m cards. */
function tuftGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const pos: number[] = [];
  const nrm: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let k = 0; k < 2; k++) {
    const a = k * Math.PI / 2;
    const dx = Math.cos(a) * 0.5;
    const dz = Math.sin(a) * 0.5;
    const b = pos.length / 3;
    pos.push(-dx, 0, -dz, dx, 0, dz, dx, 0.5, dz, -dx, 0.5, -dz);
    for (let i = 0; i < 4; i++) nrm.push(0, 1, 0);
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}
