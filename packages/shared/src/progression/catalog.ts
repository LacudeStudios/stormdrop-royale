/**
 * Cosmetics: what exists, what it costs and what it looks like. Shared so the server
 * (which owns all purchases and ownership) and the client (which draws them) agree.
 *
 * Kinds:
 *  - skin: a full character preset (body, skin tone, hairstyle, hair colour, outfit);
 *  - emote: an animation clip in the character model;
 *  - wrap: a colour finish for the pickaxe head (the "accessory" slot).
 * No real money anywhere: everything is earned (Battle Pass) or bought with Bolts,
 * the in-game currency earned by playing.
 */
import type { Look } from '../cosmetics/look.ts';

export type CosmeticKind = 'skin' | 'emote' | 'wrap';
export type Rarity = 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary';

export interface Cosmetic {
  id: string;
  kind: CosmeticKind;
  name: string;
  description: string;
  rarity: Rarity;
  /** Shop price in Bolts (undefined = not sold, e.g. Battle Pass only). */
  price?: number;
  /** skin: the look it gives (wrap is kept from the player's wrap slot). */
  look?: Omit<Look, 'wrap'>;
  /** emote: clip name in the character model. */
  clip?: string;
  /** wrap: colour of the pickaxe head. */
  color?: string;
}

export const CURRENCY = 'Bolts';

export const COSMETICS: Cosmetic[] = [
  // Skins (body m/f, skin tone 0-7, hair index, hair colour, outfit index from OUTFITS).
  { id: 'skin_scout', kind: 'skin', name: 'Scout', rarity: 'common', price: 600, description: 'Travels light, travels far.', look: { body: 'm', skin: 2, hair: 0, hairColor: 2, outfit: 0 } },
  { id: 'skin_harvest', kind: 'skin', name: 'Harvest Hand', rarity: 'common', price: 600, description: 'Swings a pickaxe like it owes her money.', look: { body: 'f', skin: 4, hair: 1, hairColor: 1, outfit: 2 } },
  { id: 'skin_tidewalker', kind: 'skin', name: 'Tidewalker', rarity: 'uncommon', price: 900, description: 'Smells faintly of Coral Cove.', look: { body: 'f', skin: 1, hair: 0, hairColor: 8, outfit: 1 } },
  { id: 'skin_ironbeard', kind: 'skin', name: 'Ironbeard', rarity: 'uncommon', price: 900, description: 'The beard is load-bearing.', look: { body: 'm', skin: 5, hair: 4, hairColor: 0, outfit: 3 } },
  { id: 'skin_ranger', kind: 'skin', name: 'Pine Ranger', rarity: 'rare', price: 1200, description: 'Knows every tree in Pinecrest Hollow by name.', look: { body: 'm', skin: 3, hair: 3, hairColor: 3, outfit: 4 } },
  { id: 'skin_violet', kind: 'skin', name: 'Violet Warden', rarity: 'rare', price: 1200, description: 'Dyed to match the storm.', look: { body: 'f', skin: 6, hair: 2, hairColor: 9, outfit: 5 } },
  { id: 'skin_frost', kind: 'skin', name: 'Frostline', rarity: 'epic', price: 1600, description: 'Cool under pressure. Literally.', look: { body: 'f', skin: 0, hair: 3, hairColor: 7, outfit: 6 } },
  { id: 'skin_dune', kind: 'skin', name: 'Dune Runner', rarity: 'common', price: 600, description: 'Never met a hill she could not sprint.', look: { body: 'f', skin: 3, hair: 3, hairColor: 2, outfit: 3 } },
  { id: 'skin_brick', kind: 'skin', name: 'Bricklayer', rarity: 'common', price: 600, description: 'Four walls, one ramp, zero panic.', look: { body: 'm', skin: 4, hair: 1, hairColor: 1, outfit: 1 } },
  { id: 'skin_saltbeard', kind: 'skin', name: 'Saltbeard', rarity: 'uncommon', price: 900, description: 'Washed up at Coral Cove and stayed.', look: { body: 'm', skin: 1, hair: 3, hairColor: 7, outfit: 1 } },
  { id: 'skin_marigold', kind: 'skin', name: 'Marigold', rarity: 'uncommon', price: 900, description: 'Brightest thing in the storm.', look: { body: 'f', skin: 2, hair: 1, hairColor: 5, outfit: 2 } },
  { id: 'skin_nightshade', kind: 'skin', name: 'Nightshade', rarity: 'rare', price: 1200, description: 'Drops in after dark. Leaves before dawn.', look: { body: 'f', skin: 7, hair: 0, hairColor: 0, outfit: 5 } },
  { id: 'skin_tracker', kind: 'skin', name: 'Tracker', rarity: 'rare', price: 1200, description: 'Hears footsteps three buildings away.', look: { body: 'm', skin: 6, hair: 0, hairColor: 0, outfit: 4 } },
  { id: 'skin_aurora', kind: 'skin', name: 'Aurora', rarity: 'epic', price: 1600, description: 'Hair dyed the colour of a closing circle.', look: { body: 'f', skin: 1, hair: 2, hairColor: 8, outfit: 6 } },
  { id: 'skin_warlord', kind: 'skin', name: 'Highland Warlord', rarity: 'legendary', price: 2000, description: 'Owns the high ground. Rents it out.', look: { body: 'm', skin: 2, hair: 4, hairColor: 6, outfit: 6 } },
  // Battle Pass skins (not in the shop).
  { id: 'skin_bp_drifter', kind: 'skin', name: 'Drifter', rarity: 'uncommon', description: 'Season 1 Battle Pass, tier 5.', look: { body: 'm', skin: 1, hair: 2, hairColor: 5, outfit: 2 } },
  { id: 'skin_bp_ember', kind: 'skin', name: 'Ember', rarity: 'rare', description: 'Season 1 Battle Pass, tier 12.', look: { body: 'f', skin: 3, hair: 0, hairColor: 6, outfit: 4 } },
  { id: 'skin_bp_stormchaser', kind: 'skin', name: 'Stormchaser', rarity: 'epic', description: 'Season 1 Battle Pass, tier 20.', look: { body: 'm', skin: 6, hair: 1, hairColor: 8, outfit: 5 } },
  { id: 'skin_bp_sovereign', kind: 'skin', name: 'Sovereign', rarity: 'legendary', description: 'Season 1 Battle Pass, tier 30. You made it.', look: { body: 'f', skin: 5, hair: 1, hairColor: 5, outfit: 6 } },
  // Emotes.
  { id: 'emote_dance', kind: 'emote', name: 'Groove', rarity: 'common', description: 'The default dance. Everyone has it.', clip: 'dance' },
  { id: 'emote_nod', kind: 'emote', name: 'Sure Thing', rarity: 'uncommon', price: 300, description: 'An enthusiastic yes.', clip: 'emote_yes' },
  { id: 'emote_cool', kind: 'emote', name: 'Unbothered', rarity: 'rare', price: 500, description: 'Arms folded. Storm closing. Fine.', clip: 'emote_cool' },
  { id: 'emote_spell', kind: 'emote', name: 'Abracadabra', rarity: 'epic', description: 'Season 1 Battle Pass, tier 16.', clip: 'emote_spell' },
  { id: 'emote_punch', kind: 'emote', name: 'One-Two', rarity: 'uncommon', description: 'Season 1 Battle Pass, tier 8.', clip: 'emote_punch' },
  // Pickaxe wraps.
  { id: 'wrap_default', kind: 'wrap', name: 'Bare Steel', rarity: 'common', description: 'Straight from the forge.', color: '#c7ccd1' },
  { id: 'wrap_volt', kind: 'wrap', name: 'Volt', rarity: 'uncommon', price: 250, description: 'Electric yellow.', color: '#ffd400' },
  { id: 'wrap_ocean', kind: 'wrap', name: 'Deep Water', rarity: 'uncommon', price: 250, description: 'Coral Cove blue.', color: '#2b8cff' },
  { id: 'wrap_rose', kind: 'wrap', name: 'Rosewood', rarity: 'rare', description: 'Season 1 Battle Pass, tier 3.', color: '#e0507a' },
  { id: 'wrap_gold', kind: 'wrap', name: 'Gilded', rarity: 'legendary', description: 'Season 1 Battle Pass, tier 25.', color: '#f2b632' },
  // (New wraps go at the end: a wrap's place in this list is what matches carry.)
  { id: 'wrap_toxic', kind: 'wrap', name: 'Toxic', rarity: 'uncommon', price: 250, description: 'Glows a little. Probably fine.', color: '#5cff3a' },
  { id: 'wrap_ember', kind: 'wrap', name: 'Ember', rarity: 'rare', price: 400, description: 'Still warm from the forge.', color: '#ff5a1f' },
  { id: 'wrap_amethyst', kind: 'wrap', name: 'Amethyst', rarity: 'rare', price: 400, description: 'Storm-purple crystal finish.', color: '#9b4dff' },
  { id: 'wrap_obsidian', kind: 'wrap', name: 'Obsidian', rarity: 'epic', price: 700, description: 'Black glass. Cuts through anything.', color: '#262230' },
];

export const COSMETIC = new Map(COSMETICS.map((c) => [c.id, c]));

/** Owned by every account from the start. */
export const STARTER_ITEMS = ['emote_dance', 'wrap_default'];

/** What each account has equipped ('' = default: a random look each match). */
export interface Loadout {
  skin: string;
  emote: string;
  wrap: string;
}
export const DEFAULT_LOADOUT: Loadout = { skin: '', emote: 'emote_dance', wrap: 'wrap_default' };

/** Wrap colours by index; the look string carries the index so everyone sees it. */
export const WRAP_IDS = COSMETICS.filter((c) => c.kind === 'wrap').map((c) => c.id);
