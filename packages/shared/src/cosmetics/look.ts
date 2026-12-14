/**
 * The default character's random look: body, skin tone, hairstyle, hair colour and
 * outfit. The server picks one for every player and bot and sends it as a short
 * string ("f.3.1.5.2"), so everyone sees the same person. Skins from the Item Shop
 * (Stage 7) will replace this.
 */
export type Body = 'm' | 'f';

export interface Look {
  body: Body;
  skin: number;
  hair: number;
  hairColor: number;
  outfit: number;
  /** Pickaxe wrap (index into WRAP_IDS; 0 = bare steel). */
  wrap: number;
}

/** Linear-ish sRGB multipliers for a light, neutral base skin texture (pale → deep). */
export const SKIN_TONES = ['#ffe9dc', '#f6d2bc', '#e9b99a', '#d49a74', '#b97a55', '#94593a', '#6e3f27', '#4c2a1a'];
/** Natural and a couple of dyed colours (the hair texture is grey). */
export const HAIR_COLORS = ['#1b1512', '#3a2418', '#5e3a22', '#8b5a2b', '#b88a4f', '#e2c48a', '#a8432a', '#c9c5c0', '#3a4a8c', '#b04a7a'];
/**
 * Default outfits (Quaternius' free "Modular Character Outfits - Fantasy"): which outfit
 * and a light tint over its colours (white = as modelled). Object names SD_outfit_<style>.
 */
export const OUTFITS: { style: 'peasant' | 'ranger'; tint: string }[] = [
  { style: 'peasant', tint: '#ffffff' },
  { style: 'peasant', tint: '#d4e0ff' },
  { style: 'peasant', tint: '#ffe0cc' },
  { style: 'peasant', tint: '#dcefd4' },
  { style: 'ranger', tint: '#ffffff' },
  { style: 'ranger', tint: '#e2d6ff' },
  { style: 'ranger', tint: '#d6e6ff' },
];
/**
 * Hairstyles in each body's model (object names SD_hair_<style>); "+beard" adds SD_beard.
 */
export const HAIR_STYLES: Record<Body, string[]> = {
  m: ['parted', 'buzzed', 'long', 'parted+beard', 'buzzed+beard'],
  f: ['long', 'buns', 'parted', 'buzzed'],
};

export function encodeLook(l: Look): string {
  return `${l.body}.${l.skin}.${l.hair}.${l.hairColor}.${l.outfit}.${l.wrap}`;
}

/** Parses and clamps (bad input becomes a valid look, never an error). */
export function decodeLook(s: string | undefined | null): Look {
  const [b, ...n] = (s ?? '').split('.');
  const body: Body = b === 'f' ? 'f' : 'm';
  const at = (i: number, len: number) => {
    const v = Number(n[i]);
    return Number.isInteger(v) && v >= 0 && v < len ? v : 0;
  };
  return {
    body,
    skin: at(0, SKIN_TONES.length),
    hair: at(1, HAIR_STYLES[body].length),
    hairColor: at(2, HAIR_COLORS.length),
    outfit: at(3, OUTFITS.length),
    wrap: at(4, 16),
  };
}

/** A random look. Hair colours lean natural: dyed colours are rarer. */
export function randomLook(rand: () => number = Math.random): Look {
  const body: Body = rand() < 0.5 ? 'm' : 'f';
  const pick = (n: number) => Math.floor(rand() * n);
  const natural = 8;
  return {
    body,
    skin: pick(SKIN_TONES.length),
    hair: pick(HAIR_STYLES[body].length),
    hairColor: rand() < 0.88 ? pick(natural) : natural + pick(HAIR_COLORS.length - natural),
    outfit: pick(OUTFITS.length),
    wrap: 0,
  };
}
