import * as THREE from 'three';
import { COSMETIC, WRAP_IDS } from '@stormdrop/shared';

/** Colour of a pickaxe wrap by its index in WRAP_IDS (0 = plain steel). */
export function wrapColor(index: number): string | null {
  if (!index) return null;
  return COSMETIC.get(WRAP_IDS[index])?.color ?? null;
}

/**
 * Paint a pickaxe model's head (steel) in a wrap colour and its stripe a lighter shade.
 * Materials are copied, so the shared model is untouched; returns the copies to dispose.
 */
export function applyWrap(obj: THREE.Object3D, color: string | null): THREE.Material[] {
  if (!color) return [];
  const made: THREE.Material[] = [];
  const head = new THREE.Color(color);
  obj.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const src = o.material as THREE.MeshStandardMaterial;
    if (src.name !== 'it_steel' && src.name !== 'it_volt') return;
    const m = src.clone();
    m.color.copy(src.name === 'it_steel' ? head : head.clone().lerp(new THREE.Color('#ffffff'), 0.45));
    m.metalness = Math.min(m.metalness, 0.6);
    o.material = m;
    made.push(m);
  });
  return made;
}
