import * as THREE from 'three';
import { makeGlider } from './combat/BusView.ts';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { HAIR_COLORS, HAIR_STYLES, OUTFITS, SKIN_TONES, type Look, type MovementMode } from '@stormdrop/shared';
import type { CharacterAsset } from './assets.ts';
import { applyWrap, wrapColor } from './wrap.ts';

export type CharacterAssets = Record<Look['body'], CharacterAsset>;

/**
 * The player character, assembled in Blender (tools/blender/ubc_character.py) from
 * Quaternius' free CC0 packs: a base body, two outfits, several hairstyles, and clips from
 * the Universal Animation Library. One outfit and one hairstyle show per player; skin,
 * hair and clothes are tinted from the player's Look.
 *
 * Animation has two layers. The legs and body play locomotion (idle, run, sprint, crouch,
 * jump, fall, death). The upper body (spine up, arms, head) can play an overlay on top:
 * holding a gun, shooting, reloading, swinging the pickaxe. The overlay is blended in by
 * weight, so it fades smoothly in and out over whatever the legs are doing.
 *
 * Each instance clones the skeleton, so many players share one download.
 * The group's origin is at the feet and it faces -Z, like the rest of the game.
 */

type Base = 'idle' | 'walk' | 'run' | 'sprint' | 'crouch_idle' | 'crouch_walk' | 'jump' | 'fall' | 'death' | 'dance' | 'crawl' | 'down_idle' | `emote_${string}`;
type Upper = 'gun_idle' | 'gun_shoot' | 'gun_reload' | 'harvest' | 'consume';

/** The speed each locomotion clip moves at as animated (m/s, measured from its root motion). */
const CLIP_SPEED: Partial<Record<Base, number>> = {
  walk: 1.0, run: 5.55, sprint: 8.54, crouch_walk: 0.78, crawl: 1.1,
};
const ONCE: Base[] = ['jump', 'death'];
const TMP_Q = new THREE.Quaternion();
const TMP_Q2 = new THREE.Quaternion();
const X_AXIS = new THREE.Vector3(1, 0, 0);
/** The knocked (swim) pose already lies flat; lift it slightly so the chest rests on the ground (m, negative = up). */
const DOWN_DROP = -0.14;

/** Materials whose texture alpha cuts out the shape (hair cards, brows). */
const isCutout = (name: string) => name.startsWith('sd_hair') || name === 'sd_brows';
const NO_SHADOW = new Set(['sd_eyes', 'sd_brows']);

export class CharacterModel {
  readonly root = new THREE.Group();
  readonly look: Look;
  private readonly mixer: THREE.AnimationMixer;
  private readonly overlay: THREE.AnimationMixer;
  private readonly base = new Map<Base, THREE.AnimationAction>();
  private readonly upper = new Map<Upper, THREE.AnimationAction>();
  private readonly upperBones: THREE.Object3D[] = [];
  private readonly snap: THREE.Quaternion[] = [];
  private current: Base = 'idle';
  private readonly blob: THREE.Mesh;
  private readonly hand: THREE.Object3D | null;
  private heldId = '';
  private held: THREE.Object3D | null = null;
  private holdingGun = false;
  /** The one-shot upper-body clip playing (swing, shot, reload) and seconds left. */
  private oneShot: { clip: Upper; left: number } | null = null;
  private overlayW = 0;
  private dead = false;
  /** Knocked: lie face-down and crawl (the swim clip, tipped onto the ground). */
  private downed = false;
  private downBlend = 0;
  private readonly model: THREE.Object3D;
  /** Emote playing (a base clip) until the player moves. */
  private emoting: Base | null = null;
  private readonly ownMaterials: THREE.Material[] = [];
  private shadowsOn = true;
  private animAcc = 0;

  /**
   * Make a clone cheap to keep in the scene: drop the outfits and hairstyles this look does
   * not wear (they were only hidden), stop re-composing the matrices of meshes that never move
   * relative to the rig, and let every part share one skeleton when their bind poses match,
   * so each frame updates and uploads one set of bone matrices per character instead of ten.
   */
  private static slim(model: THREE.Object3D): void {
    const unused: THREE.Object3D[] = [];
    const skinned: THREE.SkinnedMesh[] = [];
    model.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      if (!o.visible) { unused.push(o); return; }
      if (o instanceof THREE.SkinnedMesh) skinned.push(o);
      o.matrixAutoUpdate = false;
      o.updateMatrix();
    });
    for (const o of unused) o.removeFromParent();
    // Empty group nodes left behind by the removed parts.
    const empties: THREE.Object3D[] = [];
    model.traverse((o) => { if (o !== model && !(o as THREE.Bone).isBone && !(o instanceof THREE.Mesh) && o.children.length === 0) empties.push(o); });
    for (const o of empties) o.removeFromParent();
    if (skinned.length < 2) return;
    const first = skinned[0].skeleton;
    const same = (s: THREE.Skeleton): boolean =>
      s.bones.length === first.bones.length &&
      s.bones.every((b, i) => b === first.bones[i]) &&
      s.boneInverses.every((m, i) => m.equals(first.boneInverses[i]));
    for (const m of skinned.slice(1)) {
      if (m.skeleton !== first && same(m.skeleton)) m.bind(first, m.bindMatrix);
    }
  }

  constructor(assets: CharacterAssets, look: Look, castShadow = true) {
    this.look = look;
    const asset = assets[look.body];
    const model = cloneSkinned(asset.scene);
    const [hair, beard] = (HAIR_STYLES[look.body][look.hair] ?? '').split('+');
    const outfit = OUTFITS[look.outfit] ?? OUTFITS[0];
    const hairCol = new THREE.Color(HAIR_COLORS[look.hairColor]);
    // Blender's -Y front becomes +Z in glTF; turn it to face -Z.
    model.rotation.y = Math.PI;
    this.root.add(model);
    this.model = model;

    const shows = (name: string): boolean => {
      if (name.startsWith('SD_outfit_')) return name.startsWith(`SD_outfit_${outfit.style}`);
      if (name.startsWith('SD_body_')) return name.startsWith(`SD_body_${outfit.style}`);
      if (name.startsWith('SD_hair_')) return name.startsWith(`SD_hair_${hair}`);
      if (name.startsWith('SD_beard')) return !!beard;
      return true;
    };
    model.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      // One outfit (with the body cut to fit it) and one hairstyle show; the rest stay in
      // the shared download.
      const name = o.name.startsWith('SD_') ? o.name : o.parent?.name ?? '';
      if (!shows(name)) {
        o.visible = false;
        return;
      }
      const src = o.material as THREE.MeshStandardMaterial;
      const tint = src.name === 'sd_skin' ? new THREE.Color(SKIN_TONES[look.skin])
        : src.name.startsWith('sd_hair') ? hairCol
        : src.name === 'sd_brows' ? hairCol.clone().multiplyScalar(0.8)
        : src.name.startsWith('sd_outfit') ? new THREE.Color(outfit.tint) : null;
      let m = src;
      if (tint) {
        m = src.clone();
        m.color.copy(tint);
        o.material = m;
        this.ownMaterials.push(m);
      }
      o.castShadow = castShadow && !NO_SHADOW.has(m.name);
      o.receiveShadow = castShadow;
      // Animated limbs leave the bind-pose bounds; culling is done per character instead.
      o.frustumCulled = false;
      if (isCutout(m.name)) {
        m.transparent = false;
        m.alphaTest = 0.45;
        m.side = THREE.DoubleSide;
        m.shadowSide = THREE.DoubleSide;
      }
    });
    CharacterModel.slim(model);
    this.hand = model.getObjectByName('hand_r') ?? null;

    // The upper-body layer drives spine_02 and everything above it.
    model.getObjectByName('spine_02')?.traverse((b) => {
      if ((b as THREE.Bone).isBone) {
        this.upperBones.push(b);
        this.snap.push(new THREE.Quaternion());
      }
    });
    const upperNames = new Set(this.upperBones.map((b) => b.name));

    this.mixer = new THREE.AnimationMixer(model);
    this.overlay = new THREE.AnimationMixer(model);
    for (const clip of asset.animations) {
      const name = clip.name;
      if (name.startsWith('gun_') || name === 'harvest' || name === 'consume') {
        // Only the upper body's rotations: the legs keep running underneath.
        const tracks = clip.tracks.filter((t) => upperNames.has(t.name.split('.')[0]) && t.name.endsWith('.quaternion'));
        const action = this.overlay.clipAction(new THREE.AnimationClip(name, clip.duration, tracks));
        if (name !== 'gun_idle') {
          action.setLoop(THREE.LoopOnce, 1);
          action.clampWhenFinished = true;
        }
        this.upper.set(name as Upper, action);
      } else {
        const action = this.mixer.clipAction(clip);
        if (ONCE.includes(name as Base)) {
          action.setLoop(THREE.LoopOnce, 1);
          action.clampWhenFinished = true;
        }
        this.base.set(name as Base, action);
      }
    }
    this.base.get('idle')?.play();

    // Soft blob shadow for when real shadows are disabled (low quality).
    this.blob = new THREE.Mesh(
      new THREE.PlaneGeometry(1.0, 1.0).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: makeBlobTexture(), transparent: true, depthWrite: false }),
    );
    this.blob.visible = !castShadow;
    this.blob.renderOrder = 2;
  }

  /**
   * Put an item in the right hand ('pickaxe', a weapon id, or '' for empty). Guns also
   * raise the upper body into a two-handed hold. Models are shared; each character gets
   * its own lightweight clone.
   */
  setHeld(id: string, items: Map<string, THREE.Object3D>): void {
    if (id === this.heldId || !this.hand) return;
    this.heldId = id;
    if (this.held) this.hand.remove(this.held);
    this.held = null;
    this.holdingGun = id !== '' && id !== 'pickaxe' && items.has(`weapon_${id}`);
    if (this.holdingGun && !this.oneShot) this.playUpper('gun_idle');
    const src = items.get(`weapon_${id}`) ?? items.get(`item_${id}`);
    if (!src) return;
    const o = src.clone();
    // Hand bone space (+Y runs down the fingers, +Z out of the back of the hand for the
    // right hand): lay the barrel or handle across the palm, pointing forward.
    if (id === 'pickaxe') {
      o.rotation.set(-Math.PI / 2, 0, 0);
      o.position.set(0.0, 0.08, 0.02);
    } else {
      // Orientation is set every frame in aimHeldGun(); here only the grip offset.
      o.position.set(0.02, 0.09, -0.02);
    }
    o.scale.setScalar(1 / this.worldScale());
    if (id === 'pickaxe') this.ownMaterials.push(...applyWrap(o, wrapColor(this.look.wrap)));
    o.traverse((c) => { c.frustumCulled = false; });
    this.hand.add(o);
    this.held = o;
  }

  /**
   * Guns point where the character faces (barrel = model -Z, magazine down), whatever the
   * hand bone is doing in the current clip: world rotation = the character's, expressed in
   * the hand's space.
   */
  private aimHeldGun(): void {
    if (!this.holdingGun || !this.held || !this.hand) return;
    this.root.updateMatrixWorld(true);
    this.hand.getWorldQuaternion(TMP_Q);
    this.root.getWorldQuaternion(TMP_Q2);
    this.held.quaternion.copy(TMP_Q.invert().multiply(TMP_Q2).multiply(this.aimPitch));
  }

  /** Gun pitch to follow the camera (set by the local player; remotes stay level). */
  private readonly aimPitch = new THREE.Quaternion();
  setAimPitch(pitch: number): void {
    this.aimPitch.setFromAxisAngle(X_AXIS, THREE.MathUtils.clamp(pitch, -0.9, 0.9));
  }

  /** The hand bone may sit under a scaled armature (cm rigs): undo that for the item. */
  private worldScale(): number {
    const s = new THREE.Vector3();
    this.root.updateMatrixWorld(true);
    this.hand?.getWorldScale(s);
    return s.x || 1;
  }

  /** Blob shadow lives in world space (it sits on the ground, not on the character). */
  get shadow(): THREE.Mesh {
    return this.blob;
  }

  /** One pickaxe chop. */
  swing(): void {
    this.playOnce('harvest', 0.5);
  }

  /** Gun recoil. */
  shoot(): void {
    if (this.holdingGun) this.playOnce('gun_shoot', 0.3);
  }

  /** The reload animation, stretched to the weapon's reload time. */
  reload(seconds: number): void {
    if (this.holdingGun) this.playOnce('gun_reload', seconds);
  }

  /** Eliminated: fall down (and stay down). Back to normal when revived/respawned. */
  setDead(dead: boolean): void {
    if (dead === this.dead) return;
    this.dead = dead;
    this.oneShot = null;
  }

  private playOnce(clip: Upper, seconds: number): void {
    const a = this.upper.get(clip);
    if (!a || this.dead) return;
    this.oneShot = { clip, left: seconds };
    a.timeScale = a.getClip().duration / Math.max(0.1, seconds);
    this.playUpper(clip);
  }

  private playUpper(clip: Upper): void {
    for (const [name, a] of this.upper) if (name !== clip) a.stop();
    const a = this.upper.get(clip);
    if (!a) return;
    if (clip === 'gun_idle') a.timeScale = 1;
    a.reset().play();
  }

  /** Play an emote (a clip name from the catalog) until the character moves. */
  emote(clip: string): void {
    if (this.dead) return;
    const name = (this.base.has(clip as Base) ? clip : 'dance') as Base;
    if (!this.base.has(name)) return;
    this.emoting = name;
    // Restart even if it was already playing.
    if (this.current === name) this.base.get(name)!.reset().play();
  }

  /** Knocked down (team modes): crawl instead of walking. */
  setDowned(on: boolean): void {
    if (on === this.downed) return;
    this.downed = on;
    if (on) this.emoting = null;
  }

  get isEmoting(): boolean {
    return this.emoting !== null;
  }

  private clipFor(mode: MovementMode, speed: number): Base {
    if (this.dead) return 'death';
    if (this.downed) return speed > 0.3 ? 'crawl' : 'down_idle';
    if (this.emoting) {
      if (mode === 'idle' && speed < 0.3) return this.emoting;
      this.emoting = null;
    }
    switch (mode) {
      case 'dive':
      case 'glide': return 'fall';
      case 'jump': return 'jump';
      case 'fall': return 'fall';
      case 'crouch':
      case 'crouchWalk': return speed > 0.4 ? 'crouch_walk' : 'crouch_idle';
      case 'sprint': return 'sprint';
      case 'run': return speed > 3 ? 'run' : 'walk';
      case 'wade': return speed > 0.4 ? 'walk' : 'idle';
      default: return speed > 0.6 ? (speed > 3 ? 'run' : 'walk') : 'idle';
    }
  }

  /** Glider wing (created on first glide). */
  private glider: THREE.Object3D | null = null;

  update(dt: number, mode: MovementMode, speed: number, groundY: number): void {
    if (mode === 'glide' && !this.glider) { this.glider = makeGlider(); this.root.add(this.glider); }
    if (this.glider) this.glider.visible = mode === 'glide';
    const next = this.clipFor(mode, speed);
    if (next !== this.current) {
      const from = this.base.get(this.current);
      const to = this.base.get(next);
      if (to) {
        to.reset();
        // Keep the stride phase when switching gait so the feet don't jump.
        if (from && CLIP_SPEED[this.current] && CLIP_SPEED[next]) {
          to.time = (from.time / from.getClip().duration) * to.getClip().duration;
        }
        to.play();
        if (from) from.crossFadeTo(to, next === 'jump' ? 0.08 : next === 'death' ? 0.1 : 0.2, false);
        this.current = next;
      }
    }
    // Play locomotion at the speed the player is actually moving (within reason).
    const nominal = CLIP_SPEED[this.current];
    const action = this.base.get(this.current);
    if (action) action.timeScale = nominal ? THREE.MathUtils.clamp(speed / nominal, 0.6, 2.4) : 1;
    this.mixer.update(dt);
    this.updateOverlay(dt);
    this.aimHeldGun();
    // Knocked: rest the swim pose on the ground.
    this.downBlend = THREE.MathUtils.damp(this.downBlend, this.downed && !this.dead ? 1 : 0, 8, dt);
    this.model.position.y = -DOWN_DROP * this.downBlend;

    const feetAbove = Math.max(0, this.root.position.y - groundY);
    this.blob.position.set(this.root.position.x, groundY + 0.03, this.root.position.z);
    this.blob.scale.setScalar(Math.max(0.35, 1 - feetAbove * 0.12));
    (this.blob.material as THREE.MeshBasicMaterial).opacity = Math.max(0.1, 0.55 - feetAbove * 0.05);
  }

  /** Blend the upper-body clip over the pose the locomotion layer just set. */
  private updateOverlay(dt: number): void {
    if (this.oneShot) {
      this.oneShot.left -= dt;
      if (this.oneShot.left <= 0) {
        this.oneShot = null;
        if (this.holdingGun) this.playUpper('gun_idle');
      }
    }
    const want = !this.dead && !this.emoting && (this.oneShot !== null || this.holdingGun) ? 1 : 0;
    this.overlayW = THREE.MathUtils.clamp(this.overlayW + Math.sign(want - this.overlayW) * dt * 7, 0, 1);
    if (this.overlayW <= 0) return;
    const bones = this.upperBones;
    for (let i = 0; i < bones.length; i++) this.snap[i].copy(bones[i].quaternion);
    this.overlay.update(dt);
    if (this.overlayW < 1) {
      for (let i = 0; i < bones.length; i++) bones[i].quaternion.slerpQuaternions(this.snap[i], bones[i].quaternion, this.overlayW);
    }
  }

  /** Turn this character's real-time shadow on or off (only near ones cast shadows). */
  setCastShadow(on: boolean): void {
    if (on === this.shadowsOn) return;
    this.shadowsOn = on;
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) o.castShadow = on && !NO_SHADOW.has((o.material as THREE.Material).name);
    });
  }

  /**
   * Animate at a reduced rate (far away): accumulate time and step the skeleton on about
   * one call in `every`. Returns the time to step by (0 = skip this frame).
   */
  throttle(dt: number, every: number): number {
    this.animAcc += dt;
    if (every <= 1 || Math.random() < 1 / every) {
      const t = this.animAcc;
      this.animAcc = 0;
      return t;
    }
    return 0;
  }

  dispose(): void {
    this.mixer.stopAllAction();
    this.overlay.stopAllAction();
    for (const m of this.ownMaterials) m.dispose();
    // Geometry and textures are shared with the asset cache; only the blob is ours.
    const bm = this.blob.material as THREE.MeshBasicMaterial;
    bm.map?.dispose();
    bm.dispose();
    this.blob.geometry.dispose();
  }
}

function makeBlobTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(0,0,0,0.8)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}
