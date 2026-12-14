import * as THREE from 'three';
import { sound } from '../audio/Sound.ts';
import {
  CONSUMABLES, INTERP_DELAY_MS, isWeapon, ITEM_NAME, PICKUP_RANGE, WEAPONS,
  type CharacterState, type ItemId, type SelfUpdate, type WeaponId, ITEM_RARITY, RARITY_COLORS,
} from '@stormdrop/shared';
import type { Input } from '../Input.ts';
import type { NetSession } from '../../net/NetSession.ts';
import type { BuildController } from '../building/BuildController.ts';
import type { Effects } from './Effects.ts';
import type { PickupView } from './PickupView.ts';

/** Inventory slot keys: 2-6 (1/F is the pickaxe). */
const SLOT_KEYS = ['Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6'];

export interface CombatHud {
  alive: boolean;
  health: number;
  shield: number;
  slots: ({ id: ItemId; name: string; count: number; mag: number; magSize: number } | null)[];
  /** -1 pickaxe, -2 building, else slot. */
  selected: number;
  ammo: Record<'light' | 'medium' | 'heavy' | 'shells', number>;
  reloading: number;
  using: number;
  /** "E Pick up Striker AR" when something is in reach. */
  prompt: string | null;
  /** Rarity colour of the item in the prompt. */
  promptColor: string | null;
  /** What E does: 'Pick up' or 'Open'. */
  promptVerb: string;
  elims: number;
  placement: number;
  ads: boolean;
  hitmarker: number;
  headshot: boolean;
}

/**
 * Weapons and items for the local player: hotbar, firing, reloading, picking up and
 * aiming. Everything is a request to the server; only the instant feedback (muzzle
 * flash, tracer, recoil kick) is drawn here before the server answers.
 */
export class CombatController {
  self: SelfUpdate | null = null;
  selected = -1;
  ads = false;
  private nextFireAt = 0;
  private hitmarkerAt = 0;
  private headshot = false;
  private lastSentEquip = -1;
  private prompt: string | null = null;
  private promptColor: string | null = null;
  private promptVerb = 'Pick up';
  /** Called when this player fires (drives the character's recoil animation). */
  onFire: (id: WeaponId) => void = () => {};
  /** Small upward camera kick from recoil (radians), eased out. */
  recoil = 0;

  constructor(
    private readonly net: NetSession,
    private readonly builder: BuildController,
    private readonly effects: Effects,
    private readonly pickups: PickupView,
  ) {}

  get holding(): ItemId | null {
    if (this.selected < 0 || !this.self) return null;
    return (this.self.inv[this.selected]?.[0] as ItemId | undefined) ?? null;
  }

  onSelf(m: SelfUpdate): void {
    const prev = this.self;
    this.self = m;
    if (prev && m.alive) {
      // Something new in the bag (count of everything carried went up): a pickup.
      const total = (u: SelfUpdate) => u.inv.reduce((n, st) => n + (st ? st[1] : 0), 0) + u.ammo.reduce((a, b) => a + b, 0) + u.mat.reduce((a, b) => a + b, 0);
      const gainedItem = m.inv.some((st, i) => st && (!prev.inv[i] || prev.inv[i]![0] !== st[0]));
      if (gainedItem || (total(m) > total(prev) && m.ammo.some((a, i) => a > prev.ammo[i]))) sound.pickup();
      if (m.reload > 0 && !(prev.reload > 0)) sound.reload();
      if (m.use > 0 && !(prev.use > 0)) sound.heal();
    }
    // The server may have changed the selection (item used up, picked up into an empty hand).
    if (m.sel !== this.lastSentEquip && this.builder.hand !== 'build') {
      this.selected = m.sel;
      this.lastSentEquip = m.sel;
      this.builder.hand = m.sel >= 0 ? 'item' : 'pickaxe';
    }
  }

  onHitConfirmed(head: boolean): void {
    this.hitmarkerAt = performance.now();
    this.headshot = head;
  }

  /** Before the builder runs: handle slot keys so they win over building. */
  handleKeys(pressed: string[]): string[] {
    const rest: string[] = [];
    for (const code of pressed) {
      const slot = SLOT_KEYS.indexOf(code);
      if (slot >= 0) {
        if (this.self?.inv[slot]) {
          this.selected = slot;
          this.builder.hand = 'item';
        }
        continue;
      }
      if (code === 'KeyE') {
        this.net.interact();
        continue;
      }
      if (code === 'KeyR' && this.builder.hand === 'item') {
        this.net.reload();
        continue;
      }
      if (code === 'Digit1' || code === 'KeyF') this.selected = -1;
      rest.push(code);
    }
    return rest;
  }

  update(dt: number, input: Input, player: CharacterState, camPos: THREE.Vector3, camDir: THREE.Vector3, muzzle: THREE.Vector3): void {
    if (!this.self?.alive) {
      this.ads = false;
      return;
    }
    // Building or pickaxe = slot -1 on the server.
    const want = this.builder.hand === 'item' ? this.selected : -1;
    if (want !== this.lastSentEquip) {
      this.net.equip(want);
      this.lastSentEquip = want;
      this.nextFireAt = performance.now() + 250;
    }
    const held = this.holding;
    this.ads = this.builder.hand === 'item' && !!held && isWeapon(held) && input.secondaryDown;
    this.recoil *= Math.exp(-dt * 10);

    if (this.builder.hand === 'item' && held && input.primaryDown && performance.now() >= this.nextFireAt) {
      if (isWeapon(held)) this.fire(held, camPos, camDir, muzzle);
      else if (this.self.use <= 0) {
        this.net.fire(camPos, camDir, 0);
        this.nextFireAt = performance.now() + 400;
      }
    }

    // What's in reach to pick up (same rule as the server, for the prompt).
    let best: string | null = null;
    let bestCol: string | null = null;
    let bestD = PICKUP_RANGE;
    for (const pk of this.pickups.nearby(player.x, player.z, PICKUP_RANGE + 1)) {
      if (pk.kind !== 'item') continue;
      const d = Math.hypot(pk.x - player.x, (pk.y - player.y) * 0.6, pk.z - player.z);
      if (d < bestD) { bestD = d; best = ITEM_NAME(pk.what as ItemId) + (pk.count > 1 ? ` ×${pk.count}` : ''); bestCol = RARITY_COLORS[ITEM_RARITY[pk.what as ItemId]] ?? null; }
    }
    this.prompt = best;
    this.promptColor = bestCol;
    this.promptVerb = 'Pick up';
    if (this.pickups.chestNear(player.x, player.y, player.z)) {
      this.prompt = 'Chest';
      this.promptColor = '#ffc93a';
      this.promptVerb = 'Open';
    }
  }

  private fire(id: WeaponId, camPos: THREE.Vector3, camDir: THREE.Vector3, muzzle: THREE.Vector3): void {
    const w = WEAPONS[id];
    const slot = this.self!.inv[this.selected];
    if (!slot) return;
    if (this.self!.reload > 0) return;
    if (slot[2] <= 0) {
      this.net.reload();
      this.nextFireAt = performance.now() + 300;
      return;
    }
    this.nextFireAt = performance.now() + w.interval * 1000;
    // Lag compensation: how far in the past we see other players.
    this.net.fire(camPos, camDir, this.net.ping / 2 + INTERP_DELAY_MS);
    slot[2]--; // predicted; the next server update says the real count
    // Instant local feedback; the server decides what was hit.
    const end = camPos.clone().addScaledVector(camDir, Math.min(w.range, 80));
    this.effects.shot(id, muzzle, [end], true);
    this.onFire(id);
    this.recoil += id === 'sniper' ? 0.06 : id === 'shotgun' || id === 'handcannon' ? 0.05 : id === 'tactical' || id === 'dmr' ? 0.03 : 0.012;
    if (!w.automatic) this.nextFireAt = Math.max(this.nextFireAt, performance.now() + 120);
  }

  hud(): CombatHud {
    const s = this.self;
    const inv = s?.inv ?? [];
    return {
      alive: s?.alive ?? true,
      health: s?.hp[0] ?? 100,
      shield: s?.hp[1] ?? 0,
      slots: [0, 1, 2, 3, 4].map((i) => {
        const st = inv[i];
        if (!st) return null;
        const id = st[0] as ItemId;
        return { id, name: ITEM_NAME(id), count: st[1], mag: st[2], magSize: isWeapon(id) ? WEAPONS[id].magazine : CONSUMABLES[id].maxStack };
      }),
      selected: this.builder.hand === 'build' ? -2 : this.builder.hand === 'item' ? this.selected : -1,
      ammo: { light: s?.ammo[0] ?? 0, medium: s?.ammo[1] ?? 0, heavy: s?.ammo[2] ?? 0, shells: s?.ammo[3] ?? 0 },
      reloading: s?.reload ?? 0,
      using: s?.use ?? 0,
      prompt: this.prompt,
      promptColor: this.promptColor,
      promptVerb: this.promptVerb,
      elims: s?.elims ?? 0,
      placement: s?.place ?? 0,
      ads: this.ads,
      hitmarker: this.hitmarkerAt,
      headshot: this.headshot,
    };
  }
}
