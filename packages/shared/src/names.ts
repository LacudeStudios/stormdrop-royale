/**
 * Random usernames that look like ones real players pick: "SwiftFalcon27", "xNovaBlade",
 * "shadow_panda9", "TheRampKing". Used for new guest accounts and for bots, so bots don't
 * stand out in the kill feed. Always 3-16 letters, numbers, _ or - (see USERNAME_RE).
 */
const ADJ = [
  'Swift', 'Shadow', 'Silent', 'Crazy', 'Frosty', 'Lucky', 'Sneaky', 'Toxic', 'Golden', 'Dark', 'Epic', 'Salty',
  'Rapid', 'Turbo', 'Mighty', 'Cosmic', 'Icy', 'Savage', 'Lazy', 'Hyper', 'Neon', 'Wild', 'Royal', 'Clutch',
  'Sweaty', 'Chill', 'Fuzzy', 'Spicy', 'Rusty', 'Stormy', 'Atomic', 'Noble', 'Pixel', 'Ghost', 'Bold', 'Mystic',
];
const NOUN = [
  'Falcon', 'Panda', 'Wolf', 'Ninja', 'Tiger', 'Viper', 'Raven', 'Blade', 'Sniper', 'Knight', 'Fox', 'Shark',
  'Builder', 'Gamer', 'Dragon', 'Phoenix', 'Bandit', 'Goose', 'Taco', 'Potato', 'Rocket', 'Comet', 'Storm', 'Hawk',
  'Wizard', 'Penguin', 'Cactus', 'Llama', 'Moose', 'Badger', 'Pickle', 'Noodle', 'Yeti', 'Otter', 'Ranger', 'Bolt',
];
const WORD = ['Nova', 'Zed', 'Kai', 'Jax', 'Rex', 'Ace', 'Milo', 'Leo', 'Finn', 'Zoe', 'Ruby', 'Luna', 'Max', 'Ivy', 'Nico', 'Sky'];

const pick = <T>(rand: () => number, a: readonly T[]): T => a[Math.floor(rand() * a.length)];
const num = (rand: () => number, max: number) => String(Math.floor(rand() * max));

export function randomUsername(rand: () => number = Math.random): string {
  const a = pick(rand, ADJ), n = pick(rand, NOUN), w = pick(rand, WORD);
  const styles = [
    () => `${a}${n}${num(rand, 100)}`,
    () => `${a}${n}`,
    () => `x${a}${n}`.slice(0, 13) + (rand() < 0.5 ? 'x' : ''),
    () => `${a.toLowerCase()}_${n.toLowerCase()}${rand() < 0.5 ? num(rand, 10) : ''}`,
    () => `The${n}${pick(rand, ['King', 'God', 'Main', 'Pro', 'Guy'])}`,
    () => `${w}${n}${num(rand, 1000)}`,
    () => `${w.toLowerCase()}${pick(rand, ['ttv', 'yt', 'fn', 'plays', 'xd'])}${rand() < 0.4 ? num(rand, 100) : ''}`,
    () => `${n}${pick(rand, ['Slayer', 'Master', 'Lord', 'Boss'])}${rand() < 0.5 ? num(rand, 100) : ''}`,
    () => `i${pick(rand, ['Am', 'Love', 'Eat'])}${n}s`,
  ];
  let name = pick(rand, styles)();
  if (name.length > 16) name = name.slice(0, 16);
  return name.length >= 3 ? name : `${a}${n}`.slice(0, 16);
}
