import * as THREE from 'three';
import type { Room } from '@colyseus/sdk';

export interface PickupInfo { id: string; kind: string; what: string; count: number; x: number; y: number; z: number }

/** Glow colour by what it is (weapons by class, healing green, shields blue). */
const GLOW: Record<string, number> = {
  pistol: 0x9aa3ad, smg: 0x4cc96a, ar: 0x3d8bff, shotgun: 0xa45cff, sniper: 0xffb02e,
  bandage: 0x6fe08a, medkit: 0x6fe08a, shield_small: 0x58b6ff, shield_big: 0x58b6ff,
};

interface Shown { info: PickupInfo; obj: THREE.Object3D; ring: THREE.Mesh | null }

/**
 * Loot lying on the floor, mirrored from the server's pickup list. Items float and turn
 * with a coloured ring underneath; ammo and materials sit still. Far ones are hidden.
 */
export class PickupView {
  readonly group = new THREE.Group();
  private readonly shown = new Map<string, Shown>();
  private readonly ringMats = new Map<number, THREE.MeshBasicMaterial>();
  private readonly ringGeo = new THREE.RingGeometry(0.32, 0.42, 24).rotateX(-Math.PI / 2);
  private t = 0;

  constructor(private readonly items: Map<string, THREE.Object3D>) {
    this.group.name = 'pickups';
  }

  sync(room: Room): void {
    const map = room.state?.pickups;
    if (!map) return;
    const seen = new Set<string>();
    map.forEach((p: PickupInfo, id: string) => {
      seen.add(id);
      const cur = this.shown.get(id);
      if (cur) {
        cur.info.count = p.count;
        return;
      }
      this.add({ id, kind: p.kind, what: p.what, count: p.count, x: p.x, y: p.y, z: p.z });
    });
    for (const [id, s] of this.shown) {
      if (seen.has(id)) continue;
      this.group.remove(s.obj);
      if (s.ring) this.group.remove(s.ring);
      this.shown.delete(id);
    }
  }

  private add(info: PickupInfo): void {
    const name = info.kind === 'item' ? (this.items.has(`weapon_${info.what}`) ? `weapon_${info.what}` : `item_${info.what}`)
      : info.kind === 'ammo' ? `ammo_${info.what}` : null;
    let obj: THREE.Object3D;
    if (name && this.items.has(name)) {
      obj = this.items.get(name)!.clone();
      // Weapons float on their side, bigger, so they read from a distance.
      if (name.startsWith('weapon_')) {
        obj.rotation.set(0, 0, Math.PI / 2);
        obj.position.y = 0.35;
        obj.scale.setScalar(1.25);
      }
    }
    else {
      // Dropped materials: a small stack in the material's colour.
      const col = info.what === 'wood' ? 0x9a6b3f : info.what === 'stone' ? 0x9a9a96 : 0x8fa6b5;
      obj = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.25, 0.3), new THREE.MeshStandardMaterial({ color: col, roughness: 0.7 }));
      obj.position.y = 0.125;
    }
    const holder = new THREE.Group();
    holder.add(obj);
    // Turn around the item's middle, not its grip.
    if (info.kind === 'item') {
      obj.updateMatrixWorld(true);
      const c = new THREE.Box3().setFromObject(obj).getCenter(new THREE.Vector3());
      obj.position.x -= c.x;
      obj.position.z -= c.z;
    }
    holder.position.set(info.x, info.y, info.z);
    // Weapons lie flat-ish and bigger so they read from a distance.
    this.group.add(holder);
    let ring: THREE.Mesh | null = null;
    const glow = GLOW[info.what];
    if (info.kind === 'item' && glow !== undefined) {
      let mat = this.ringMats.get(glow);
      if (!mat) {
        mat = new THREE.MeshBasicMaterial({ color: glow, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending });
        this.ringMats.set(glow, mat);
      }
      ring = new THREE.Mesh(this.ringGeo, mat);
      ring.position.set(info.x, info.y + 0.03, info.z);
      this.group.add(ring);
    }
    this.shown.set(info.id, { info, obj: holder, ring });
  }

  update(dt: number, viewer: THREE.Vector3): void {
    this.t += dt;
    for (const s of this.shown.values()) {
      const d = Math.abs(s.info.x - viewer.x) + Math.abs(s.info.z - viewer.z);
      const visible = d < 110;
      s.obj.visible = visible;
      if (s.ring) s.ring.visible = visible && d < 60;
      if (visible && s.info.kind === 'item') {
        s.obj.rotation.y = this.t * 0.9 + s.info.x;
        s.obj.position.y = s.info.y + 0.05 + Math.sin(this.t * 2 + s.info.z) * 0.04;
      }
    }
  }

  /** Pickups near a point (for the "press E" prompt). */
  *nearby(x: number, z: number, r: number): Generator<PickupInfo> {
    for (const s of this.shown.values()) {
      if (Math.abs(s.info.x - x) <= r && Math.abs(s.info.z - z) <= r) yield s.info;
    }
  }

  dispose(): void {
    this.ringGeo.dispose();
    for (const m of this.ringMats.values()) m.dispose();
  }
}
