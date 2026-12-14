import * as THREE from 'three';
import type { Cosmetic, Look } from '@stormdrop/shared';
import { CharacterModel, type CharacterAssets } from './CharacterModel.ts';
import { applyWrap } from './wrap.ts';

const W = 256, H = 320;
/** The person shown performing emotes in the shop. */
const EMOTE_MODEL: Look = { body: 'm', skin: 2, hair: 0, hairColor: 2, outfit: 0, wrap: 0 };

/**
 * Pictures of cosmetics for the Item Shop, Battle Pass and Locker, drawn with the game's
 * own character and pickaxe models: skins as the character wearing them, emotes as a
 * frame mid-move, wraps as the painted pickaxe. Uses a small separate WebGL context that
 * is thrown away afterwards, so the game's renderer and its post-processing are untouched.
 */
export async function renderPortraits(
  list: readonly Cosmetic[], chars: CharacterAssets, items: Map<string, THREE.Object3D>,
): Promise<Record<string, string>> {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(W, H, false);
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.15;
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x3a3048, 1.6));
  const key = new THREE.DirectionalLight(0xfff1dd, 2.6);
  key.position.set(-2, 3, -3);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x9fd8ff, 2.0);
  rim.position.set(2.5, 2, 2.5);
  scene.add(rim);
  const camera = new THREE.PerspectiveCamera(28, W / H, 0.05, 20);
  const out: Record<string, string> = {};

  try {
    for (const c of list) {
      let obj: THREE.Object3D | null = null;
      let model: CharacterModel | null = null;
      let mats: THREE.Material[] = [];
      if ((c.kind === 'skin' && c.look) || (c.kind === 'emote' && c.clip)) {
        model = new CharacterModel(chars, c.kind === 'skin' ? { ...c.look!, wrap: 0 } : EMOTE_MODEL, false);
        if (c.kind === 'emote') model.emote(c.clip!);
        // Let the pose settle (emotes: well into the move).
        const steps = c.kind === 'emote' ? 40 : 4;
        for (let i = 0; i < steps; i++) model.update(1 / 30, 'idle', 0, 0);
        model.root.rotation.y = c.kind === 'skin' ? -0.35 : -0.15;
        obj = model.root;
        // Faces -Z: the camera stands on that side.
        camera.position.set(0.35, 1.05, -3.9);
        camera.lookAt(0, 0.92, 0);
      } else if (c.kind === 'wrap') {
        const src = items.get('weapon_pickaxe');
        if (!src) continue;
        obj = src.clone();
        mats = applyWrap(obj, c.color ?? null);
        obj.rotation.set(0, Math.PI / 2, -0.5);
        obj.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(obj);
        const size = box.getSize(new THREE.Vector3());
        const mid = box.getCenter(new THREE.Vector3());
        obj.position.sub(mid);
        const dist = Math.max(size.x, size.y, size.z) * 2.6;
        camera.position.set(0, 0.05 * dist, -dist);
        camera.lookAt(0, 0, 0);
      }
      if (!obj) continue;
      scene.add(obj);
      renderer.render(scene, camera);
      out[c.id] = canvas.toDataURL('image/png');
      scene.remove(obj);
      model?.dispose();
      for (const m of mats) m.dispose();
      // Don't freeze the page while drawing a whole catalogue.
      await new Promise((r) => setTimeout(r, 0));
    }
    // Weapons and heals for the inventory screen, as "item:<id>".
    for (const [name, src] of items) {
      const m = /^(weapon|item)_(.+)$/.exec(name);
      if (!m || m[2] === 'pickaxe') continue;
      const obj = src.clone();
      obj.rotation.set(0, Math.PI / 2, 0);
      obj.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(obj);
      const size = box.getSize(new THREE.Vector3());
      obj.position.sub(box.getCenter(new THREE.Vector3()));
      const dist = Math.max(size.x, size.y, size.z) * 2.4;
      camera.position.set(0, 0.15 * dist, -dist);
      camera.lookAt(0, 0, 0);
      scene.add(obj);
      renderer.render(scene, camera);
      out[`item:${m[2]}`] = canvas.toDataURL('image/png');
      scene.remove(obj);
      await new Promise((r) => setTimeout(r, 0));
    }
  } finally {
    renderer.dispose();
    renderer.forceContextLoss();
  }
  return out;
}
