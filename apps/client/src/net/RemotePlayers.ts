import * as THREE from 'three';
import { groundBelow, INTERP_DELAY_MS, type CollisionWorld, type MovementMode } from '@stormdrop/shared';
import { CharacterModel, type CharacterAssets } from '../game/CharacterModel.ts';
import { decodeLook } from '@stormdrop/shared';
import type { RemoteSnapshot, Snapshot } from './NetSession.ts';

interface Remote {
  model: CharacterModel;
  label: THREE.Sprite;
  labelText: string;
  last: THREE.Vector3;
  speed: number;
  look: string;
  swings: number;
  emotes: number;
  /** When this player was eliminated (ms), to let the fall play before hiding them. */
  deadAt: number;
}

const lerpAngle = (a: number, b: number, t: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

/**
 * Other players, drawn `INTERP_DELAY_MS` in the past and blended between the two server
 * snapshots either side of that moment: smooth at 20 updates a second, and what you see
 * is always something the server actually said.
 */
export class RemotePlayers {
  readonly group = new THREE.Group();
  private readonly remotes = new Map<string, Remote>();
  private readonly tmp = new THREE.Vector3();

  private readonly frustum = new THREE.Frustum();
  private readonly projView = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere(new THREE.Vector3(), 1.3);

  /** A remote player fired: play their recoil. */
  shoot(id: string): void {
    this.remotes.get(id)?.model.shoot();
  }

  /** Our team (teammates get blue name tags that show at any distance). */
  myTeam = -1;
  /** Where each remote was last drawn (spectator camera). */
  readonly drawn = new Map<string, { x: number; y: number; z: number; alive: boolean; name: string; team: number }>();

  constructor(
    private readonly assets: CharacterAssets,
    private readonly shadows: boolean,
    private readonly world: CollisionWorld,
    private readonly items: Map<string, THREE.Object3D>,
  ) {
    this.group.name = 'remote-players';
  }

  get count(): number {
    return this.remotes.size;
  }

  update(dt: number, snapshots: Snapshot[], camera: THREE.Camera): void {
    if (!snapshots.length) return;
    const renderT = performance.now() - INTERP_DELAY_MS;
    // The two snapshots around renderT (or hold the newest if we've run past it).
    let a = snapshots[0];
    let b = snapshots[snapshots.length - 1];
    for (let i = snapshots.length - 1; i > 0; i--) {
      if (snapshots[i - 1].t <= renderT) {
        a = snapshots[i - 1];
        b = snapshots[i];
        break;
      }
    }
    const span = b.t - a.t;
    const f = span > 0 ? THREE.MathUtils.clamp((renderT - a.t) / span, 0, 1) : 1;

    const latest = snapshots[snapshots.length - 1].players;
    camera.updateMatrixWorld();
    this.projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projView);
    for (const [id, r] of this.remotes) {
      if (!latest.has(id)) {
        this.group.remove(r.model.root, r.model.shadow, r.label);
        r.model.dispose();
        (r.label.material as THREE.SpriteMaterial).map?.dispose();
        r.label.material.dispose();
        this.remotes.delete(id);
        this.drawn.delete(id);
      }
    }

    for (const [id, now] of latest) {
      const pa = a.players.get(id) ?? now;
      const pb = b.players.get(id) ?? now;
      let r = this.remotes.get(id);
      if (!r) r = this.add(id, now);
      const x = pa.x + (pb.x - pa.x) * f;
      const y = pa.y + (pb.y - pa.y) * f;
      const z = pa.z + (pb.z - pa.z) * f;
      this.tmp.set(x, y, z);
      const moved = Math.hypot(x - r.last.x, z - r.last.z) / Math.max(dt, 1e-3);
      r.speed += (moved - r.speed) * Math.min(1, dt * 10);
      r.last.copy(this.tmp);
      const m = r.model;
      m.root.position.copy(this.tmp);
      m.root.rotation.y = lerpAngle(pa.facing, pb.facing, f);
      // Performance with 50 players: skip characters off screen, animate far ones less
      // often, and only let near ones cast real-time shadows.
      const dist = camera.position.distanceTo(this.tmp);
      this.sphere.center.set(x, y + 0.9, z);
      if (!now.alive && r.deadAt === 0) r.deadAt = performance.now();
      if (now.alive) r.deadAt = 0;
      m.setDead(!now.alive);
      m.setDowned(!!now.downed);
      const showing = now.alive || performance.now() - r.deadAt < 3000;
      const onScreen = showing && dist < 260 && this.frustum.intersectsSphere(this.sphere);
      // Off-screen characters leave the scene graph (not just hidden): otherwise three.js
      // still updates every bone of all 50 rigs each frame.
      const draw = onScreen && !now.bus;
      if (draw && !m.root.parent) this.group.add(m.root);
      else if (!draw && m.root.parent) m.root.removeFromParent();
      m.shadow.visible = onScreen && !this.shadows && dist < 60;
      m.setCastShadow(this.shadows && dist < 40);
      if (onScreen) {
        const step = m.throttle(dt, dist < 25 ? 1 : dist < 70 ? 2 : 4);
        if (step > 0) m.update(step, pb.mode as MovementMode, r.speed, groundBelow(x, y + 0.05, z, this.world));
      }
      m.setHeld(now.held, this.items);
      if (now.swings !== r.swings) {
        r.swings = now.swings;
        m.swing();
      }
      if (now.emotes !== r.emotes) {
        r.emotes = now.emotes;
        m.emote(now.emote);
      }
      this.drawn.set(id, { x, y, z, alive: now.alive, name: now.name, team: now.team });

      const mate = now.team === this.myTeam;
      const text = now.connected ? now.name : `${now.name} (reconnecting)`;
      if (`${mate}|${text}` !== r.labelText) this.setLabel(r, text, mate);
      r.label.position.set(x, y + (pb.crouch ? 1.55 : 2.15), z);
      r.label.visible = now.alive && !now.bus && (mate || dist < 40);
      // Teammates: the tag grows with distance so it stays readable across the map
      // (sprites shrink with distance; this keeps a minimum on-screen size).
      const grow = mate ? Math.max(1, dist / 18) : 1;
      r.label.scale.set(1.6 * grow, 0.3 * grow, 1);
      if (mate) r.label.position.y += (grow - 1) * 0.25;
      (r.label.material as THREE.SpriteMaterial).opacity = now.connected ? 1 : 0.5;
    }
  }

  private add(id: string, s: RemoteSnapshot): Remote {
    const model = new CharacterModel(this.assets, decodeLook(s.look), this.shadows);
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true }));
    label.renderOrder = 10;
    const r: Remote = { model, label, labelText: '', last: new THREE.Vector3(s.x, s.y, s.z), speed: 0, look: s.look, swings: s.swings, emotes: s.emotes, deadAt: s.alive ? 0 : 1 };
    this.setLabel(r, s.name);
    this.group.add(model.root, model.shadow, label);
    this.remotes.set(id, r);
    return r;
  }

  private setLabel(r: Remote, text: string, mate = false): void {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 48;
    const g = c.getContext('2d')!;
    g.font = '600 26px "Barlow Condensed", sans-serif';
    const w = Math.min(250, g.measureText(text).width + 20);
    g.fillStyle = mate ? 'rgba(20, 90, 200, 0.85)' : 'rgba(14, 8, 38, 0.72)';
    g.fillRect((256 - w) / 2, 6, w, 36);
    g.fillStyle = '#ffffff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, 128, 25);
    const mat = r.label.material as THREE.SpriteMaterial;
    mat.map?.dispose();
    mat.map = new THREE.CanvasTexture(c);
    mat.map.colorSpace = THREE.SRGBColorSpace;
    mat.needsUpdate = true;
    r.label.scale.set(1.6, 0.3, 1);
    r.labelText = `${mate}|${text}`;
  }

  dispose(): void {
    for (const r of this.remotes.values()) {
      r.model.dispose();
      (r.label.material as THREE.SpriteMaterial).map?.dispose();
      r.label.material.dispose();
    }
    this.remotes.clear();
  }
}
