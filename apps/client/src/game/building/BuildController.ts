import { sound } from '../audio/Sound.ts';
import {
  BUILD, BUILD_MATERIALS, chooseBuildTarget, characterBox, PICKAXE, PLACE_ERROR_TEXT, PLAYER, pickaxeTarget, slotKey,
  type BuildMaterial, type BuildSystem, type CharacterState, type CollisionWorld, type HitReport, type Materials,
  type PieceSpec, type PieceType, type ResourceNodes,
} from '@stormdrop/shared';
import type { NetSession } from '../../net/NetSession.ts';
import type * as THREE from 'three';
import type { Input } from '../Input.ts';
import type { StructureView } from './StructureView.ts';

/** pickaxe; build (a piece is selected); item (a weapon/consumable, see CombatController). */
export type HandMode = 'pickaxe' | 'build' | 'item';

/** Build hotkeys (Q wall, X floor, C ramp, V roof). */
export const BUILD_KEYS: Record<string, PieceType> = { KeyQ: 'wall', KeyX: 'floor', KeyC: 'ramp', KeyV: 'roof' };
export const KEY_LABEL: Record<PieceType, string> = { wall: 'Q', floor: 'X', ramp: 'C', roof: 'V' };

export interface BuildHud {
  hand: HandMode;
  piece: PieceType;
  material: BuildMaterial;
  materials: Materials;
  /** Why the current preview can't be placed (build mode), or null. */
  blocked: string | null;
  /** Health of the structure being aimed at / last hit. */
  target: { health: number; max: number; material: BuildMaterial; building: boolean } | null;
  /** Recent "+12 wood" pickups, newest last. */
  gains: { id: number; material: BuildMaterial; amount: number }[];
  /** Increments on each pickaxe swing (drives the crosshair animation). */
  swings: number;
  hits: number;
}

/**
 * Turns input into building and harvesting for the local player. Calls into the shared
 * BuildSystem / ResourceNodes exactly as the server will in Stage 3 (where these calls
 * become requests that the server validates instead).
 */
export class BuildController {
  hand: HandMode = 'pickaxe';
  piece: PieceType = 'wall';
  materialIndex = 0;
  rot = 0;
  readonly materials: Materials;
  private placeCooldown = 0;
  private swingCooldown = 0;
  private lastPlacedKey = '';
  private target: BuildHud['target'] = null;
  private targetTimer = 0;
  private gains: BuildHud['gains'] = [];
  private gainId = 0;
  private swings = 0;
  private hits = 0;
  private blocked: string | null = null;
  private denied: string | null = null;
  private deniedTimer = 0;

  constructor(
    private readonly build: BuildSystem,
    private readonly resources: ResourceNodes,
    private readonly world: CollisionWorld,
    private readonly view: StructureView,
    startMaterials: Materials,
    /** Online: requests go to the server, which decides; offline: decided here. */
    private readonly net: NetSession | null = null,
  ) {
    this.materials = startMaterials;
  }

  /** Start receiving the server's answers to our swings and builds. */
  attachNet(): void {
    if (this.net) this.net.onHit = (h) => this.onServerHit(h);
  }

  /** Server's answer to a swing or a refused build. */
  private onServerHit(h: HitReport | { kind: 'denied'; reason: string }): void {
    if (h.kind === 'denied') {
      this.denied = h.reason;
      this.deniedTimer = 1.2;
      return;
    }
    this.hits++;
    if (h.kind === 'piece' || h.kind === 'node') sound.hit((h.material ?? 'wood') as 'wood' | 'stone' | 'metal');
    if (h.kind === 'piece') this.showTarget(h.health ?? 0, h.max ?? 1, h.material ?? 'wood', !!h.building);
    else if (h.kind === 'node' && h.gained && h.material) this.addGain(h.material, h.gained);
  }

  /** Online: the server's word on our materials. */
  setMaterials(m: Materials): void {
    Object.assign(this.materials, m);
  }

  get material(): BuildMaterial {
    return BUILD_MATERIALS[this.materialIndex];
  }

  /** Per frame, after the camera has been updated. */
  /** Per frame. `pressed`: key presses this frame not already used by the weapons. */
  /** Called on each pickaxe swing (plays the character's swing). */
  onSwing: () => void = () => {};

  update(dt: number, input: Input, pressed: string[], player: CharacterState, camPos: THREE.Vector3, camDir: THREE.Vector3, yaw: number, pitch: number): void {
    for (const code of pressed) {
      const piece = BUILD_KEYS[code];
      if (piece) {
        this.hand = 'build';
        this.piece = piece;
      } else if (code === 'Digit1' || code === 'KeyF') {
        this.hand = 'pickaxe';
      } else if (code === 'KeyR' && this.hand === 'build') {
        this.rot = (this.rot + 1) & 3;
      } else if (code === 'KeyM') {
        // Test helper (like P): fill up on materials (the server only allows it on dev servers).
        if (this.net) this.net.dev({ op: 'fill' });
        else for (const m of BUILD_MATERIALS) this.materials[m] = BUILD.maxMaterial;
      }
    }
    // Right click cycles wood -> stone -> metal while building.
    const clicks = input.consumeSecondary();
    if (this.hand === 'build') this.materialIndex = (this.materialIndex + clicks) % BUILD_MATERIALS.length;

    this.build.update(dt);
    this.placeCooldown -= dt;
    this.swingCooldown -= dt;
    this.targetTimer -= dt;
    this.deniedTimer -= dt;
    if (this.deniedTimer <= 0) this.denied = null;
    if (!input.primaryDown) this.lastPlacedKey = '';

    if (this.hand === 'build') this.updateBuild(input, player, yaw, pitch);
    else {
      this.view.showPreview(null, true);
      this.blocked = null;
      if (this.hand === 'pickaxe' && input.primaryDown && this.swingCooldown <= 0) this.swing(player, camPos, camDir);
    }
    if (this.targetTimer <= 0) this.target = null;
    this.view.apply(this.build.drainEvents());
    this.view.update(dt);
  }

  private updateBuild(input: Input, player: CharacterState, yaw: number, pitch: number): void {
    const spec: PieceSpec = chooseBuildTarget(
      this.piece, player, yaw, pitch, this.rot, PLAYER.radius, (x, z) => this.world.terrain.heightAt(x, z),
      (key) => this.build.pieceInSlot(key) !== undefined,
    );
    const eye = { x: player.x, y: player.y + PLAYER.eyeHeight, z: player.z };
    const ctx = {
      owner: 1, eye, materials: this.materials,
      bodies: [characterBox(player.x, player.y, player.z, player.crouching ? PLAYER.crouchHeight : PLAYER.standHeight)],
    };
    const err = this.build.check(spec, this.material, ctx);
    this.blocked = err ? PLACE_ERROR_TEXT[err] : null;
    // An occupied slot shows nothing (it's already built), like the big games.
    this.view.showPreview(err === 'occupied' ? null : spec, !err);

    // Hold to keep building: a new piece whenever the aimed slot changes.
    const key = slotKey(spec);
    if (input.primaryDown && !err && this.placeCooldown <= 0 && key !== this.lastPlacedKey && this.net) {
      // The server validates again and replicates the piece to everyone (including us).
      this.net.build(spec, this.material);
      this.placeCooldown = BUILD.placeInterval;
      this.lastPlacedKey = key;
    } else if (input.primaryDown && !err && this.placeCooldown <= 0 && key !== this.lastPlacedKey) {
      const placed = this.build.place(spec, this.material, ctx);
      if (typeof placed === 'object') {
        // Built a ramp/floor where we stand: step up onto it rather than end up inside it.
        const lift = this.build.liftFor(placed, player.x, player.y, player.z);
        if (lift !== null) {
          player.y = lift;
          player.vy = 0;
          player.grounded = true;
        }
        this.placeCooldown = BUILD.placeInterval;
        this.lastPlacedKey = key;
      }
    }
  }

  /** Pickaxe swing along the crosshair (see `pickaxeTarget` for how the hit is found). */
  private swing(player: CharacterState, camPos: THREE.Vector3, camDir: THREE.Vector3): void {
    this.swingCooldown = PICKAXE.interval;
    this.swings++;
    this.onSwing();
    if (this.net) {
      this.net.swing(camPos, camDir);
      return;
    }
    const hitIndex = pickaxeTarget(this.world, player, camPos, camDir);
    if (hitIndex < 0) return;
    const piece = this.build.pieceAtBox(hitIndex);
    if (piece) {
      this.hits++;
      this.build.damage(piece.id, PICKAXE.damage);
      this.showTarget(piece.health, piece.maxHealth, piece.material, piece.progress < 1);
      return;
    }
    const r = this.resources.hit(hitIndex, PICKAXE.damage, this.materials);
    if (!r) return;
    this.hits++;
    if (r.gained > 0) this.addGain(r.material, r.gained);
  }

  private addGain(material: BuildMaterial, amount: number): void {
    this.gains.push({ id: ++this.gainId, material, amount });
    if (this.gains.length > 4) this.gains.shift();
  }

  private showTarget(health: number, max: number, material: BuildMaterial, building: boolean): void {
    this.target = health > 0 ? { health, max, material, building } : null;
    this.targetTimer = 2;
  }

  hud(): BuildHud {
    return {
      hand: this.hand,
      piece: this.piece,
      material: this.material,
      materials: { ...this.materials },
      blocked: this.hand === 'build' ? (this.denied ?? this.blocked) : null,
      target: this.target,
      gains: this.gains.slice(),
      swings: this.swings,
      hits: this.hits,
    };
  }
}
