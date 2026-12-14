import * as THREE from 'three';
import type { WeaponId } from '@stormdrop/shared';

interface Tracer { line: THREE.Line; life: number }
interface Flash { sprite: THREE.Sprite; life: number }
interface Number3D { sprite: THREE.Sprite; life: number; vy: number }

const TRACER_COLOR: Record<WeaponId, number> = {
  pistol: 0xffe7a0, smg: 0xffe7a0, ar: 0xfff0b8, shotgun: 0xffd890, sniper: 0xbfe2ff, tactical: 0xffd890, lmg: 0xfff0b8, handcannon: 0xffc070, dmr: 0xd8ecff,
};

/**
 * Short-lived combat visuals: tracers, muzzle flashes, impact puffs and floating damage
 * numbers. Pooled-ish and cheap: a few lines and sprites alive at any moment.
 */
export class Effects {
  readonly group = new THREE.Group();
  private tracers: Tracer[] = [];
  private flashes: Flash[] = [];
  private numbers: Number3D[] = [];
  private readonly flashMat: THREE.SpriteMaterial;
  private readonly puffMat: THREE.SpriteMaterial;
  private readonly numberCache = new Map<string, THREE.Texture>();

  constructor() {
    this.group.name = 'effects';
    this.flashMat = new THREE.SpriteMaterial({ map: radial('rgba(255,230,170,1)', 'rgba(255,140,40,0)'), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
    this.puffMat = new THREE.SpriteMaterial({ map: radial('rgba(220,210,190,0.9)', 'rgba(160,150,130,0)'), depthWrite: false, transparent: true });
  }

  /** A shot: flash at the muzzle and a tracer to each pellet's end (with impact puffs). */
  shot(weapon: WeaponId, from: THREE.Vector3 | number[], to: (THREE.Vector3 | number[])[], local = false): void {
    const f = from instanceof THREE.Vector3 ? from : new THREE.Vector3(from[0], from[1], from[2]);
    const flash = new THREE.Sprite(this.flashMat);
    flash.position.copy(f);
    flash.scale.setScalar(weapon === 'shotgun' || weapon === 'sniper' ? 0.7 : 0.45);
    this.group.add(flash);
    this.flashes.push({ sprite: flash, life: 0.05 });
    for (const t of to) {
      const e = t instanceof THREE.Vector3 ? t : new THREE.Vector3(t[0], t[1], t[2]);
      const geo = new THREE.BufferGeometry().setFromPoints([f, e]);
      const mat = new THREE.LineBasicMaterial({ color: TRACER_COLOR[weapon], transparent: true, opacity: local ? 0.5 : 0.8 });
      const line = new THREE.Line(geo, mat);
      this.group.add(line);
      this.tracers.push({ line, life: weapon === 'sniper' ? 0.25 : 0.07 });
      if (!local) this.puff(e);
    }
  }

  puff(at: THREE.Vector3): void {
    const s = new THREE.Sprite(this.puffMat);
    s.position.copy(at);
    s.scale.setScalar(0.35);
    this.group.add(s);
    this.flashes.push({ sprite: s, life: 0.25 });
  }

  /** Floating damage number (white body, yellow head, blue on shields). */
  damageNumber(amount: number, at: THREE.Vector3, head: boolean, shield: boolean): void {
    const key = `${amount}|${head}|${shield}`;
    let tex = this.numberCache.get(key);
    if (!tex) {
      const c = document.createElement('canvas');
      c.width = 128; c.height = 64;
      const g = c.getContext('2d')!;
      g.font = 'italic 800 46px "Barlow Condensed", sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.lineWidth = 6; g.strokeStyle = 'rgba(0,0,0,0.75)';
      g.strokeText(String(amount), 64, 34);
      g.fillStyle = head ? '#ffd23a' : shield ? '#6fc3ff' : '#ffffff';
      g.fillText(String(amount), 64, 34);
      tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      if (this.numberCache.size > 200) this.numberCache.clear();
      this.numberCache.set(key, tex);
    }
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
    s.renderOrder = 20;
    s.position.copy(at).add(new THREE.Vector3((Math.random() - 0.5) * 0.4, 0.3, (Math.random() - 0.5) * 0.4));
    s.scale.set(0.9, 0.45, 1);
    this.group.add(s);
    this.numbers.push({ sprite: s, life: 0.9, vy: 1.4 });
  }

  update(dt: number, camera: THREE.Camera): void {
    this.tracers = this.tracers.filter((t) => {
      t.life -= dt;
      (t.line.material as THREE.LineBasicMaterial).opacity *= 0.82;
      if (t.life > 0) return true;
      this.group.remove(t.line);
      t.line.geometry.dispose();
      (t.line.material as THREE.Material).dispose();
      return false;
    });
    this.flashes = this.flashes.filter((f) => {
      f.life -= dt;
      f.sprite.scale.multiplyScalar(1 + dt * 3);
      if (f.life > 0) return true;
      this.group.remove(f.sprite);
      return false;
    });
    this.numbers = this.numbers.filter((n) => {
      n.life -= dt;
      n.sprite.position.y += n.vy * dt;
      n.vy *= 0.92;
      // Constant size on screen.
      const d = camera.position.distanceTo(n.sprite.position);
      n.sprite.scale.set(0.05 * d + 0.4, (0.05 * d + 0.4) / 2, 1);
      (n.sprite.material as THREE.SpriteMaterial).opacity = Math.min(1, n.life * 3);
      if (n.life > 0) return true;
      this.group.remove(n.sprite);
      n.sprite.material.dispose();
      return false;
    });
  }

  dispose(): void {
    for (const t of this.numberCache.values()) t.dispose();
    this.flashMat.map?.dispose();
    this.puffMat.map?.dispose();
  }
}

function radial(inner: string, outer: string): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, inner);
  grad.addColorStop(1, outer);
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
