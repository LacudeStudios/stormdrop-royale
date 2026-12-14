/**
 * Named locations (points of interest) on the default island.
 * Positions are fixed so players can learn the map; everything inside them
 * (building placement, props) is generated deterministically from the map seed.
 */
export type LocationKind = 'town' | 'village' | 'docks' | 'farm' | 'lookout' | 'cove' | 'industrial';

export interface MapLocation {
  id: string;
  name: string;
  kind: LocationKind;
  x: number;
  z: number;
  /** Radius of the flattened, built-up area. */
  radius: number;
  /** Number of buildings to try to place. */
  buildings: number;
  /** Building floors range. */
  floors: [number, number];
  /** Building footprint size range (metres). */
  size: [number, number];
  wallColors: number[];
  roofColors: number[];
}

/** Centre of the island's main mountain (the Summit Lookout sits on top). */
export const MOUNTAIN = { x: 130, z: -190, height: 46, sigma: 68 } as const;

export const LOCATIONS: readonly MapLocation[] = [
  {
    id: 'sunspire', name: 'Sunspire Plaza', kind: 'town', x: 0, z: 40, radius: 58, buildings: 10,
    floors: [2, 3], size: [9, 13],
    wallColors: [0xe8dcc4, 0xd9c4a0, 0xd8a787, 0xcfcac0, 0xb9c2a8],
    roofColors: [0x7a3b2e, 0x4b5563, 0x5b6b5a],
  },
  {
    id: 'pinecrest', name: 'Pinecrest Hollow', kind: 'village', x: -190, z: -150, radius: 46, buildings: 6,
    floors: [1, 2], size: [8, 11],
    wallColors: [0x9a7b5c, 0xb59a78, 0x7d6a55],
    roofColors: [0x3f4a3c, 0x5a4636, 0x6b2f2a],
  },
  {
    id: 'rustwater', name: 'Rustwater Docks', kind: 'docks', x: 255, z: 175, radius: 50, buildings: 6,
    floors: [1, 2], size: [10, 15],
    wallColors: [0x8a9499, 0x6f7c84, 0xa39686],
    roofColors: [0x3d4249, 0x6b3a2e],
  },
  {
    id: 'thornfield', name: 'Thornfield Farm', kind: 'farm', x: -205, z: 170, radius: 52, buildings: 4,
    floors: [1, 2], size: [10, 16],
    wallColors: [0x9e3b2f, 0xe6dcc8, 0xc8a77e],
    roofColors: [0x4a5040, 0x5e503f],
  },
  {
    id: 'summit', name: 'Summit Lookout', kind: 'lookout', x: MOUNTAIN.x, z: MOUNTAIN.z, radius: 26, buildings: 2,
    floors: [3, 4], size: [8, 9],
    wallColors: [0xd6d3cc, 0xb8b5ae],
    roofColors: [0x8c2f2f],
  },
  {
    id: 'coralcove', name: 'Coral Cove', kind: 'cove', x: -45, z: 300, radius: 42, buildings: 5,
    floors: [1, 1], size: [8, 10],
    wallColors: [0xa9cbd1, 0xe8c9c0, 0xefe3c0, 0xcfc5d6],
    roofColors: [0x9c5a3c, 0x3e5f78],
  },
  {
    id: 'ironworks', name: 'Ironworks Yard', kind: 'industrial', x: 230, z: -25, radius: 48, buildings: 5,
    floors: [1, 2], size: [12, 16],
    wallColors: [0x8f969b, 0x6d7478, 0xa3a59e],
    roofColors: [0xb5763f, 0x3b4a52],
  },
];

/** The location whose built-up area contains (x, z), if any. */
export function locationAt(x: number, z: number, margin = 15): MapLocation | null {
  for (const loc of LOCATIONS) {
    const dx = x - loc.x;
    const dz = z - loc.z;
    if (dx * dx + dz * dz <= (loc.radius + margin) * (loc.radius + margin)) return loc;
  }
  return null;
}
