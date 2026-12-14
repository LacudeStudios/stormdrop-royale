/**
 * Weapons, consumables and ammo. All numbers are authoritative (the server uses them);
 * the client uses them for the HUD and for predicting fire rate.
 */
export type AmmoType = 'light' | 'medium' | 'heavy' | 'shells';
export type WeaponId = 'pistol' | 'smg' | 'ar' | 'shotgun' | 'sniper' | 'tactical' | 'lmg' | 'handcannon' | 'dmr';
export type ConsumableId = 'bandage' | 'medkit' | 'shield_small' | 'shield_big';
export type ItemId = WeaponId | ConsumableId;

export interface WeaponDef {
  name: string;
  category: 'Pistol' | 'SMG' | 'Assault rifle' | 'Shotgun' | 'Sniper rifle' | 'Light machine gun' | 'Marksman rifle';
  /** Damage per bullet/pellet to players at close range. */
  damage: number;
  headMultiplier: number;
  /** Damage multiplier against built structures. */
  structureMultiplier: number;
  /** Seconds between shots. */
  interval: number;
  magazine: number;
  reloadTime: number;
  /** Cone half-angle (radians) of hip-fire spread. */
  spread: number;
  pellets: number;
  /** Max distance a shot travels. */
  range: number;
  /** Damage starts falling off after this distance, to `falloffMin` × damage at max range. */
  falloffStart: number;
  falloffMin: number;
  ammo: AmmoType;
  /** Hold to keep firing. */
  automatic: boolean;
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  pistol: { name: 'Service Pistol', category: 'Pistol', damage: 24, headMultiplier: 1.5, structureMultiplier: 1, interval: 0.22, magazine: 16, reloadTime: 1.3, spread: 0.012, pellets: 1, range: 120, falloffStart: 30, falloffMin: 0.6, ammo: 'light', automatic: false },
  smg: { name: 'Vector SMG', category: 'SMG', damage: 16, headMultiplier: 1.5, structureMultiplier: 1, interval: 0.075, magazine: 30, reloadTime: 2.0, spread: 0.035, pellets: 1, range: 90, falloffStart: 20, falloffMin: 0.5, ammo: 'light', automatic: true },
  ar: { name: 'Striker AR', category: 'Assault rifle', damage: 31, headMultiplier: 1.5, structureMultiplier: 1, interval: 0.18, magazine: 30, reloadTime: 2.2, spread: 0.02, pellets: 1, range: 200, falloffStart: 50, falloffMin: 0.65, ammo: 'medium', automatic: true },
  shotgun: { name: 'Breacher Shotgun', category: 'Shotgun', damage: 11, headMultiplier: 1.6, structureMultiplier: 1.2, interval: 0.9, magazine: 5, reloadTime: 3.6, spread: 0.09, pellets: 9, range: 40, falloffStart: 6, falloffMin: 0.25, ammo: 'shells', automatic: false },
  tactical: { name: 'Rapid Tactical Shotgun', category: 'Shotgun', damage: 8, headMultiplier: 1.6, structureMultiplier: 1.1, interval: 0.55, magazine: 8, reloadTime: 4.2, spread: 0.08, pellets: 9, range: 35, falloffStart: 5, falloffMin: 0.25, ammo: 'shells', automatic: false },
  lmg: { name: 'Hailstorm LMG', category: 'Light machine gun', damage: 22, headMultiplier: 1.5, structureMultiplier: 1.4, interval: 0.1, magazine: 75, reloadTime: 4.0, spread: 0.035, pellets: 1, range: 150, falloffStart: 35, falloffMin: 0.6, ammo: 'medium', automatic: true },
  handcannon: { name: 'Thunder Hand Cannon', category: 'Pistol', damage: 62, headMultiplier: 1.75, structureMultiplier: 1.5, interval: 0.75, magazine: 7, reloadTime: 2.0, spread: 0.01, pellets: 1, range: 140, falloffStart: 30, falloffMin: 0.6, ammo: 'heavy', automatic: false },
  dmr: { name: 'Ranger Marksman Rifle', category: 'Marksman rifle', damage: 48, headMultiplier: 1.75, structureMultiplier: 1, interval: 0.45, magazine: 10, reloadTime: 2.6, spread: 0.006, pellets: 1, range: 300, falloffStart: 120, falloffMin: 0.8, ammo: 'heavy', automatic: false },
  sniper: { name: 'Longshot Rifle', category: 'Sniper rifle', damage: 105, headMultiplier: 2.0, structureMultiplier: 0.8, interval: 1.6, magazine: 1, reloadTime: 2.6, spread: 0.004, pellets: 1, range: 400, falloffStart: 400, falloffMin: 1, ammo: 'heavy', automatic: false },
};

export interface ConsumableDef {
  name: string;
  heal: number;
  shield: number;
  /** Healing stops at this health (bandages only heal to 75). */
  healCap: number;
  /** Seconds to use; moving is allowed, firing or building cancels it. */
  useTime: number;
  maxStack: number;
}

export const CONSUMABLES: Record<ConsumableId, ConsumableDef> = {
  bandage: { name: 'Bandages', heal: 15, shield: 0, healCap: 75, useTime: 3.5, maxStack: 15 },
  medkit: { name: 'Med Kit', heal: 100, shield: 0, healCap: 100, useTime: 8, maxStack: 3 },
  shield_small: { name: 'Small Shield', heal: 0, shield: 25, healCap: 100, useTime: 2, maxStack: 6 },
  shield_big: { name: 'Shield Potion', heal: 0, shield: 50, healCap: 100, useTime: 5, maxStack: 2 },
};

export const AMMO_TYPES: AmmoType[] = ['light', 'medium', 'heavy', 'shells'];
export const AMMO_MAX: Record<AmmoType, number> = { light: 360, medium: 300, heavy: 60, shells: 60 };
/** How much ammo one ammo box on the floor holds. */
export const AMMO_BOX: Record<AmmoType, number> = { light: 30, medium: 20, heavy: 4, shells: 8 };

export const MAX_HEALTH = 100;
export const MAX_SHIELD = 100;
export const INVENTORY_SLOTS = 5;
/** How close you must be to pick something up. */
export const PICKUP_RANGE = 2.4;

export const isWeapon = (id: ItemId): id is WeaponId => id in WEAPONS;
export const isConsumable = (id: ItemId): id is ConsumableId => id in CONSUMABLES;
export const ITEM_NAME = (id: ItemId) => (isWeapon(id) ? WEAPONS[id].name : CONSUMABLES[id].name);

export interface ItemStack {
  id: ItemId;
  /** Consumables: how many. Weapons: always 1. */
  count: number;
  /** Weapons: rounds loaded. */
  mag: number;
}

/** What can lie on the floor. */
export type LootKind = { item: ItemId; count: number } | { ammo: AmmoType; count: number } | { material: 'wood' | 'stone' | 'metal'; count: number };

/** How rare each floor item is: sets its glow colour and how often it drops. */
export type ItemRarity = 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary';
export const ITEM_RARITY: Record<ItemId, ItemRarity> = {
  pistol: 'common', smg: 'uncommon', ar: 'rare', shotgun: 'epic', sniper: 'legendary', tactical: 'rare', dmr: 'epic', lmg: 'epic', handcannon: 'legendary',
  bandage: 'common', shield_small: 'uncommon', medkit: 'rare', shield_big: 'epic',
};
/** Rarity colours, shared by floor loot, the HUD and the Item Shop. */
export const RARITY_COLORS: Record<ItemRarity, string> = {
  common: '#a7b0bf', uncommon: '#4fd36b', rare: '#2fa8ff', epic: '#b25cff', legendary: '#ffb21a',
};
