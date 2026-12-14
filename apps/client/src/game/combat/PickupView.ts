import * as THREE from 'three';
import { sound } from '../audio/Sound.ts';
import type { Room } from '@colyseus/sdk';
import type { SurfaceTextures } from '../assets.ts';
import { CHEST_RANGE, ITEM_RARITY, RARITY_COLORS, type ItemId } from '@stormdrop/shared';

interface ChestInfo { x: number; y: number; z: number; yaw: number; open: boolean; supply?: boolean; fall?: number }
interface ShownChest { info: ChestInfo; obj: THREE.Group; lid: THREE.Object3D; glow: THREE.Object3D[]; landAt?: number; chute?: THREE.Object3D }

export interface PickupInfo { id: string; kind: string; what: string; count: number; x: number; y: number; z: number }

/** Glow colour: the item's rarity. */
const glowFor = (what: string): number | undefined => {
  const r = ITEM_RARITY[what as ItemId];
  return r ? new THREE.Color(RARITY_COLORS[r]).getHex() : undefined;
};

interface Shown { info: PickupInfo; obj: THREE.Object3D; ring: THREE.Mesh | null; beam: THREE.Mesh | null }

/**
 * Loot lying on the floor, mirrored from the server's pickup list. Items float and turn
 * with a coloured ring underneath; ammo and materials sit still. Far ones are hidden.
 */
export class PickupView {
  readonly group = new THREE.Group();
  private readonly shown = new Map<string, Shown>();
  private readonly ringMats = new Map<number, THREE.MeshBasicMaterial>();
  private readonly ringGeo = new THREE.RingGeometry(0.32, 0.46, 32).rotateX(-Math.PI / 2);
  /** A soft column of light so loot is easy to spot from a distance. */
  private readonly beamGeo = (() => {
    const g = new THREE.CylinderGeometry(0.1, 0.2, 3.2, 12, 1, true).translate(0, 1.6, 0);
    // Fade to nothing at the top (vertex alpha via colour, read by the shader below).
    const pos = g.attributes.position;
    const col = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const f = 1 - pos.getY(i) / 3.2;
      col.set([f, f, f], i * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  })();
  private readonly beamMats = new Map<number, THREE.MeshBasicMaterial>();
  /** Item meshes get a faint glow in their rarity colour (one material copy per colour and source). */
  private readonly glowMats = new Map<string, THREE.Material>();
  private t = 0;
  private readonly chests = new Map<string, ShownChest>();
  private readonly chestMats = {
    wood: new THREE.MeshStandardMaterial({ color: 0x8a5a2b, roughness: 0.75, side: THREE.DoubleSide }),
    trim: new THREE.MeshStandardMaterial({ color: 0xffc93a, roughness: 0.35, metalness: 0.8, emissive: 0xffa800, emissiveIntensity: 0.35 }),
    inside: new THREE.MeshBasicMaterial({ color: 0xffe9a0 }),
    glow: new THREE.MeshBasicMaterial({ color: 0xffc93a, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }),
    beam: new THREE.MeshBasicMaterial({ color: 0xffc93a, vertexColors: true, transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, toneMapped: false }),
    supply: new THREE.MeshStandardMaterial({ color: 0x2f7dff, roughness: 0.45, metalness: 0.3 }),
    supplyGlow: new THREE.MeshBasicMaterial({ color: 0x4fb0ff, transparent: true, opacity: 0.4, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }),
    supplyBeam: new THREE.MeshBasicMaterial({ color: 0x4fb0ff, vertexColors: true, transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, toneMapped: false }),
  };
  /** Called when a supply drop appears (for the HUD notice). */
  onSupply: ((x: number, z: number) => void) | null = null;

  constructor(private readonly items: Map<string, THREE.Object3D>, wood?: SurfaceTextures) {
    this.group.name = 'pickups';
    if (wood) {
      // Plank texture for the chest body and lid (a clone, so the repeat is our own).
      const map = wood.map.clone();
      map.repeat.set(1, 1);
      map.needsUpdate = true;
      this.chestMats.wood.map = map;
      this.chestMats.wood.color.set(0xc08a55);
      if (wood.normalMap) this.chestMats.wood.normalMap = wood.normalMap;
      this.chestMats.wood.needsUpdate = true;
    }
  }

  /** Closed chest within opening range (same rule as the server). */
  chestNear(x: number, y: number, z: number): ChestInfo | null {
    let best: ChestInfo | null = null;
    let bestD = CHEST_RANGE;
    for (const c of this.chests.values()) {
      if (c.info.open) continue;
      const d = Math.hypot(c.info.x - x, (c.info.y - y) * 0.6, c.info.z - z);
      if (d < bestD) { best = c.info; bestD = d; }
    }
    return best;
  }

  private syncChests(room: Room): void {
    room.state?.chests?.forEach((c: ChestInfo, id: string) => {
      let sc = this.chests.get(id);
      if (!sc) {
        sc = this.makeChest({ x: c.x, y: c.y, z: c.z, yaw: c.yaw, open: c.open, supply: c.supply, fall: c.fall });
        if (c.supply && (c.fall ?? 0) > 0.2) {
          sc.landAt = performance.now() + (c.fall ?? 0) * 1000;
          this.onSupply?.(c.x, c.z);
        }
        this.chests.set(id, sc);
        this.group.add(sc.obj);
      }
      if (c.open && !sc.info.open) {
        sc.info.open = true;
        sound.chest(sc.info);
        sc.lid.rotation.x = -1.75;
        for (const g of sc.glow) g.visible = false;
      }
    });
  }

  /** A wooden chest with gold trim and a soft golden glow (glow goes off once opened). */
  private makeChest(info: ChestInfo): ShownChest {
    const m = this.chestMats;
    const g = new THREE.Group();
    const W = 0.95, D = 0.6, H = 0.5;
    const sup = !!info.supply;
    const body = new THREE.Mesh(new THREE.BoxGeometry(W, H, D), sup ? m.supply : m.wood);
    body.position.y = H / 2;
    body.castShadow = body.receiveShadow = true;
    g.add(body);
    for (const sx of [-1, 1]) {
      const band = new THREE.Mesh(new THREE.BoxGeometry(0.08, H + 0.02, D + 0.02), m.trim);
      band.position.set(sx * (W / 2 - 0.12), H / 2, 0);
      g.add(band);
    }
    const inner = new THREE.Mesh(new THREE.PlaneGeometry(W - 0.06, D - 0.06).rotateX(-Math.PI / 2), m.inside);
    inner.position.y = H - 0.02;
    g.add(inner);
    // Lid hinged at the back edge.
    const lid = new THREE.Group();
    lid.position.set(0, H, -D / 2);
    const lidMesh = new THREE.Mesh(new THREE.CylinderGeometry(D / 2, D / 2, W, 12, 1, false, 0, Math.PI).rotateZ(Math.PI / 2), m.wood);
    lidMesh.position.set(0, 0, D / 2);
    lidMesh.castShadow = true;
    lid.add(lidMesh);
    const lock = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.16, 0.05), m.trim);
    lock.position.set(0, 0.02, D + 0.01);
    lid.add(lock);
    g.add(lid);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.85, 32).rotateX(-Math.PI / 2), sup ? m.supplyGlow : m.glow);
    ring.position.y = 0.03;
    g.add(ring);
    const beam = new THREE.Mesh(this.beamGeo, sup ? m.supplyBeam : m.beam);
    beam.scale.set(1.3, sup ? 4 : 0.8, 1.3);
    g.add(beam);
    let chute: THREE.Object3D | undefined;
    if (sup) {
      // Bigger crate, hanging under the glider canopy while it falls.
      g.scale.setScalar(1.4);
      const src = this.items.get('vehicle_glider');
      if (src) {
        chute = src.clone(true);
        chute.position.y = -0.6;
        chute.scale.setScalar(0.75);
        g.add(chute);
      }
    }
    g.position.set(info.x, info.y, info.z);
    g.rotation.y = info.yaw;
    if (info.open) {
      lid.rotation.x = -1.75;
      ring.visible = beam.visible = false;
    }
    return { info, obj: g, lid, glow: [ring, beam], chute };
  }

  sync(room: Room): void {
    this.syncChests(room);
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
      if (s.beam) this.group.remove(s.beam);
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
    let beam: THREE.Mesh | null = null;
    const glow = glowFor(info.what);
    if (info.kind === 'item' && glow !== undefined) {
      let mat = this.ringMats.get(glow);
      if (!mat) {
        mat = new THREE.MeshBasicMaterial({ color: glow, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
        this.ringMats.set(glow, mat);
      }
      ring = new THREE.Mesh(this.ringGeo, mat);
      ring.position.set(info.x, info.y + 0.03, info.z);
      this.group.add(ring);
      let bm = this.beamMats.get(glow);
      if (!bm) {
        bm = new THREE.MeshBasicMaterial({ color: glow, vertexColors: true, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, toneMapped: false });
        this.beamMats.set(glow, bm);
      }
      beam = new THREE.Mesh(this.beamGeo, bm);
      beam.position.set(info.x, info.y, info.z);
      beam.renderOrder = 2;
      this.group.add(beam);
      // The item itself glows faintly in its rarity colour.
      obj.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const src = o.material as THREE.MeshStandardMaterial;
        const key = `${src.uuid}:${glow}`;
        let m = this.glowMats.get(key) as THREE.MeshStandardMaterial | undefined;
        if (!m) {
          m = src.clone();
          m.emissive = new THREE.Color(glow);
          m.emissiveIntensity = 0.35;
          this.glowMats.set(key, m);
        }
        o.material = m;
      });
    }
    // The parts inside a pickup never move relative to it: compose their matrices once.
    holder.traverse((c) => { if (c !== holder) { c.updateMatrix(); c.matrixAutoUpdate = false; } });
    this.shown.set(info.id, { info, obj: holder, ring, beam });
  }

  /**
   * Far pickups and chests are taken out of the scene graph rather than just hidden: three.js
   * still walks hidden objects every frame to update their matrices, and with hundreds of
   * loot spots (each a model of several parts plus a beam) that was thousands of objects.
   */
  private attach(o: THREE.Object3D, on: boolean): void {
    if (on && !o.parent) this.group.add(o);
    else if (!on && o.parent) o.removeFromParent();
  }

  update(dt: number, viewer: THREE.Vector3): void {
    this.t += dt;
    for (const c of this.chests.values()) {
      const d = Math.abs(c.info.x - viewer.x) + Math.abs(c.info.z - viewer.z);
      const falling = c.landAt !== undefined && performance.now() < c.landAt;
      const near = d < 130 || (!!c.info.supply && !c.info.open);
      this.attach(c.obj, near);
      if (c.info.supply) {
        const left = c.landAt ? Math.max(0, (c.landAt - performance.now()) / 1000) : 0;
        c.obj.position.y = c.info.y + left * 9;
        c.obj.rotation.z = falling ? Math.sin(this.t * 1.3) * 0.08 : 0;
        if (c.chute) c.chute.visible = falling;
        c.glow[0].visible = !falling && !c.info.open;
      }
      if (!c.info.open && near) c.glow[0].scale.setScalar(1 + Math.sin(this.t * 3) * 0.06);
    }
    for (const s of this.shown.values()) {
      const d = Math.abs(s.info.x - viewer.x) + Math.abs(s.info.z - viewer.z);
      const visible = d < 110;
      this.attach(s.obj, visible);
      if (s.ring) this.attach(s.ring, visible && d < 60);
      if (s.beam) {
        this.attach(s.beam, visible);
        if (visible) {
          // Pulse gently; slightly wider the further away it is, so it still reads.
          const w = 1 + Math.min(1.5, d / 60);
          s.beam.scale.set(w, 1 + Math.sin(this.t * 2.2 + s.info.x) * 0.06, w);
        }
      }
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
    this.beamGeo.dispose();
    for (const m of this.ringMats.values()) m.dispose();
    for (const m of this.beamMats.values()) m.dispose();
    for (const m of this.glowMats.values()) m.dispose();
    for (const m of Object.values(this.chestMats)) m.dispose();
  }
}
