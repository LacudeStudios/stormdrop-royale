import { useEffect, useState } from 'react';
import { COSMETICS, type Cosmetic } from '@stormdrop/shared';

/**
 * Item pictures for the lobby, drawn once by the game (see game/Portraits.ts) when it has
 * loaded its models, then kept for the session.
 */
type Source = (list: readonly Cosmetic[]) => Promise<Record<string, string>>;
let pictures: Record<string, string> = {};
const listeners = new Set<() => void>();
let started = false;

export function setPortraitSource(source: Source): void {
  if (started) return;
  started = true;
  // Give the lobby a moment to appear first.
  setTimeout(() => {
    source(COSMETICS).then((p) => {
      pictures = p;
      for (const f of listeners) f();
    }).catch((e: unknown) => console.warn('[portraits]', e));
  }, 400);
}

export function usePortrait(id: string): string | undefined {
  const [, tick] = useState(0);
  useEffect(() => {
    const f = () => tick((n) => n + 1);
    listeners.add(f);
    return () => { listeners.delete(f); };
  }, []);
  return pictures[id];
}
