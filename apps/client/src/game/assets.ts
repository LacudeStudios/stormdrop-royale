import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import type { QualitySettings } from './quality.ts';

/**
 * Loads the art produced by tools/blender/*.py (see apps/client/public/assets/manifest.json):
 * tileable PBR textures, foliage cards, the sky panorama + lighting HDR and one glTF of props.
 */

export interface TextureInfo {
  /** Real-world size of one tile in metres. */
  tile: number;
  /** Whether the albedo is a neutral base meant to be multiplied by a per-building colour. */
  tint: boolean;
  normal: boolean;
}

interface Manifest {
  textures: Record<string, TextureInfo>;
  models: { file: string; triangles: Record<string, number> };
  sky: {
    background: string;
    environment: string;
    sunDirection: [number, number, number];
    sunElevationDeg: number;
    horizon: string;
    zenith: string;
    environmentScale: number;
  };
}

export interface SurfaceTextures {
  map: THREE.Texture;
  normalMap: THREE.Texture | null;
  info: TextureInfo;
}

/** One primitive of a glTF object: its geometry and the Blender material name it was given. */
export interface ModelPart {
  geometry: THREE.BufferGeometry;
  material: string;
}

/** The rigged player model and its animation clips (tools/blender/character.py). */
export interface CharacterAsset {
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
}

export interface GameAssets {
  surfaces: Record<string, SurfaceTextures>;
  cards: { leaves: THREE.Texture; pine: THREE.Texture; grass: THREE.Texture };
  models: Map<string, ModelPart[]>;
  /** Male and female default bodies (each with several hairstyles). */
  characters: { m: CharacterAsset; f: CharacterAsset };
  /** Weapons and pickups (tools/blender/weapons.py), by object name, e.g. weapon_ar. */
  items: Map<string, THREE.Object3D>;
  sky: {
    background: THREE.Texture;
    environment: THREE.Texture;
    /** Prefiltered sky panorama for sharp reflections (water). */
    reflection: THREE.Texture;
    sunDirection: THREE.Vector3;
    horizon: THREE.Color;
    zenith: THREE.Color;
    environmentScale: number;
  };
}

const BASE = `${import.meta.env.BASE_URL}assets/`;

export async function loadAssets(
  renderer: THREE.WebGLRenderer, q: QualitySettings, onProgress: (fraction: number) => void,
): Promise<GameAssets> {
  const manifest = (await (await fetch(`${BASE}manifest.json`)).json()) as Manifest;
  const texLoader = new THREE.TextureLoader();
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const aniso = q.level === 'low' ? 1 : Math.min(maxAniso, q.level === 'high' ? 8 : 4);

  const jobs: Promise<unknown>[] = [];
  let done = 0;
  const track = <T>(p: Promise<T>): Promise<T> => {
    jobs.push(p);
    return p.then((v) => {
      done++;
      onProgress(done / jobs.length);
      return v;
    });
  };

  const tex = (file: string, srgb: boolean, repeat = true) => track(texLoader.loadAsync(`${BASE}textures/${file}`)).then((t) => {
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = aniso;
    return t;
  });

  // The low preset uses half-size albedo maps and skips normal maps entirely.
  const useNormals = q.level !== 'low';
  const surfaceJobs = Object.entries(manifest.textures).map(async ([name, info]) => {
    const [map, normalMap] = await Promise.all([
      name === 'water' ? Promise.resolve(null) : tex(q.level === 'low' ? `${name}@512.webp` : `${name}.webp`, true),
      info.normal && (useNormals || name === 'water') ? tex(`${name}_n.webp`, false) : Promise.resolve(null),
    ]);
    return [name, { map: map ?? new THREE.Texture(), normalMap, info }] as const;
  });

  const cardJobs = Promise.all([
    tex('leaves_card.webp', true, false),
    tex('pine_card.webp', true, false),
    tex('grass_card.webp', true, false),
  ]);

  const gltfJob = track(new GLTFLoader().loadAsync(`${BASE}${manifest.models.file}`));
  const characterJob = Promise.all([
    track(new GLTFLoader().loadAsync(`${BASE}models/character_male.glb`)),
    track(new GLTFLoader().loadAsync(`${BASE}models/character_female.glb`)),
  ]);
  const itemsJob = track(new GLTFLoader().loadAsync(`${BASE}models/items.glb`));
  // Bus and glider (optional: the game falls back to simple shapes if this is missing).
  const vehiclesJob = track(new GLTFLoader().loadAsync(`${BASE}models/vehicles.glb`).catch(() => null));
  const bgJob = track(texLoader.loadAsync(`${BASE}${manifest.sky.background}`));
  const envJob = track(new HDRLoader().loadAsync(`${BASE}${manifest.sky.environment}`));

  const [surfaceList, [leaves, pine, grass], gltf, [maleGltf, femaleGltf], background, envEquirect, itemsGltf] = await Promise.all([
    Promise.all(surfaceJobs), cardJobs, gltfJob, characterJob, bgJob, envJob, itemsJob,
  ]);
  const vehiclesGltf = await vehiclesJob;
  const items = new Map<string, THREE.Object3D>();
  for (const o of [...itemsGltf.scene.children]) {
    o.traverse((c) => {
      if (c instanceof THREE.Mesh) {
        c.castShadow = true;
        const m = c.material as THREE.MeshStandardMaterial;
        if (m.name === 'it_glass') { m.transparent = true; m.opacity = 0.45; m.depthWrite = false; }
      }
    });
    items.set(o.name, o);
  }
  for (const o of [...(vehiclesGltf?.scene.children ?? [])]) {
    o.traverse((c) => { if (c instanceof THREE.Mesh) c.castShadow = true; });
    items.set(`vehicle_${o.name}`, o);
  }
  // New guns built from existing models: a different finish and size.
  const variant = (from: string, to: string, tint: number, scale: [number, number, number]) => {
    const src = items.get(from);
    if (!src || items.has(to)) return;
    const o = src.clone(true);
    o.name = to;
    o.traverse((c) => {
      if (!(c instanceof THREE.Mesh)) return;
      const m = (c.material as THREE.MeshStandardMaterial).clone();
      if (m.name !== 'it_glass') m.color.lerp(new THREE.Color(tint), 0.55);
      c.material = m;
    });
    o.scale.multiply(new THREE.Vector3(...scale));
    items.set(to, o);
  };
  variant('weapon_shotgun', 'weapon_tactical', 0x3a3f4a, [1, 1, 0.82]);
  variant('weapon_ar', 'weapon_lmg', 0x4b5a3a, [1.15, 1.25, 1.2]);
  variant('weapon_pistol', 'weapon_handcannon', 0xb8b8c0, [1.3, 1.3, 1.35]);
  variant('weapon_sniper', 'weapon_dmr', 0x6a4a2a, [1, 1, 0.85]);
  for (const g of [maleGltf, femaleGltf]) g.scene.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      const m = o.material as THREE.MeshStandardMaterial;
      for (const t of [m.map, m.normalMap]) if (t) t.anisotropy = aniso;
    }
  });

  background.colorSpace = THREE.SRGBColorSpace;
  envEquirect.mapping = THREE.EquirectangularReflectionMapping;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const environment = pmrem.fromEquirectangular(envEquirect).texture;
  envEquirect.dispose();
  // Separate copy: the sky dome re-uses `background` with a different colour space.
  const reflSrc = background.clone();
  reflSrc.colorSpace = THREE.SRGBColorSpace;
  reflSrc.mapping = THREE.EquirectangularReflectionMapping;
  reflSrc.needsUpdate = true;
  const reflection = pmrem.fromEquirectangular(reflSrc).texture;
  reflSrc.dispose();
  pmrem.dispose();

  const models = new Map<string, ModelPart[]>();
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    // glTF splits multi-material objects into child primitives; group them by the source object.
    const owner = o.parent && o.parent !== gltf.scene ? o.parent.name : o.name;
    const geometry = (o.geometry as THREE.BufferGeometry).clone();
    geometry.applyMatrix4(o.matrixWorld);
    const material = (Array.isArray(o.material) ? o.material[0] : o.material).name.replace(/\.\d+$/, '');
    const list = models.get(owner) ?? [];
    list.push({ geometry, material });
    models.set(owner, list);
  });

  for (const t of [leaves, pine, grass]) {
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  }

  const s = manifest.sky;
  return {
    surfaces: Object.fromEntries(surfaceList),
    cards: { leaves, pine, grass },
    models,
    characters: {
      m: { scene: maleGltf.scene, animations: maleGltf.animations },
      f: { scene: femaleGltf.scene, animations: femaleGltf.animations },
    },
    items,
    sky: {
      background,
      environment,
      reflection,
      sunDirection: new THREE.Vector3(...s.sunDirection).normalize(),
      horizon: new THREE.Color(s.horizon),
      zenith: new THREE.Color(s.zenith),
      environmentScale: s.environmentScale,
    },
  };
}
