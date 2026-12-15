import { AMMO_TYPES, ITEM_RARITY, RARITY_COLORS, isWeapon } from '@stormdrop/shared';
import type { Game, MatchHud } from '../game/Game.ts';
import { usePortrait } from './portraits.ts';
import { canon, keyFor, keyLabel } from '../game/keybinds.ts';
import { useEffect, useState } from 'react';

const AMMO_LABEL = { light: 'Light ammo', medium: 'Medium ammo', heavy: 'Heavy ammo', shells: 'Shells' } as const;
const MATS = ['wood', 'stone', 'metal'] as const;

/**
 * Tab inventory: every slot, ammo type and material with a Drop button. Dropping is a
 * request; the server checks it and puts the item on the floor in front of you.
 * Tab, Esc or "Back to game" closes it and captures the mouse again.
 */
export function Inventory({ m, materials, game }: { m: MatchHud; materials: Record<string, number>; game: Game }) {
  const c = m.combat;
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (canon(e.code) === 'Tab' || e.code === 'Escape') {
        e.preventDefault();
        game.closeInventory();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [game]);

  return (
    <div className="inventory" onContextMenu={(e) => e.preventDefault()}>
      <div className="inv-panel">
        <header>
          <h2>Inventory</h2>
          <span className="fine">Drag items between slots to reorder · right-click or Drop to throw one away</span>
          <button className="btn-cut ghost" onClick={() => game.closeInventory()}>Back to game <kbd>Tab</kbd></button>
        </header>

        <div className="inv-slots">
          {c.slots.map((s, i) => (
            <div
              key={i}
              className={`inv-slot ${s ? '' : 'empty'} ${c.selected === i ? 'on' : ''} ${drag === i ? 'dragging' : ''} ${over === i && drag !== null && drag !== i ? 'drop-target' : ''}`}
              draggable={!!s}
              onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); }}
              onDragEnd={() => { setDrag(null); setOver(null); }}
              onDragOver={(e) => { if (drag !== null) { e.preventDefault(); setOver(i); } }}
              onDragLeave={() => setOver((o) => (o === i ? null : o))}
              onDrop={(e) => { e.preventDefault(); if (drag !== null && drag !== i) game.swapSlots(drag, i); setDrag(null); setOver(null); }}
              style={s ? { ['--rar' as string]: RARITY_COLORS[ITEM_RARITY[s.id]] } : undefined}
              onContextMenu={() => s && game.drop({ slot: i })}
            >
              <kbd>{keyLabel(keyFor(`slot${i + 1}`))}</kbd>
              {s ? (
                <>
                  <ItemPic id={s.id} />
                  <b>{s.name}</b>
                  <small>{ITEM_RARITY[s.id]}{isWeapon(s.id) ? ` · ${s.mag}/${s.magSize}` : ` · ×${s.count}`}</small>
                  <button className="inv-drop" onClick={() => game.drop({ slot: i })}>Drop</button>
                </>
              ) : <small>Empty</small>}
            </div>
          ))}
        </div>

        <div className="inv-row">
          <section>
            <h3>Ammo</h3>
            {AMMO_TYPES.map((a) => (
              <div key={a} className="inv-line">
                <span>{AMMO_LABEL[a]}</span><b>{c.ammo[a]}</b>
                <button className="inv-drop" disabled={c.ammo[a] <= 0} onClick={() => game.drop({ ammo: a })}>Drop all</button>
              </div>
            ))}
          </section>
          <section>
            <h3>Materials</h3>
            {MATS.map((mat) => (
              <div key={mat} className="inv-line">
                <span className={`mat-dot ${mat}`}>{mat[0].toUpperCase() + mat.slice(1)}</span><b>{materials[mat] ?? 0}</b>
                <button className="inv-drop" disabled={(materials[mat] ?? 0) <= 0} onClick={() => game.drop({ material: mat })}>Drop 30</button>
              </div>
            ))}
          </section>
        </div>
      </div>
    </div>
  );
}

function ItemPic({ id }: { id: string }) {
  const src = usePortrait(`item:${id}`);
  return <div className="inv-pic">{src && <img src={src} alt="" />}</div>;
}
