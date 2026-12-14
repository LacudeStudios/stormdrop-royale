import type { BuildMaterial, PieceType } from '@stormdrop/shared';
import { BUILD } from '@stormdrop/shared';
import type { BuildHud } from '../game/building/BuildController.ts';
import { KEY_LABEL } from '../game/building/BuildController.ts';

const PIECES: PieceType[] = ['wall', 'floor', 'ramp', 'roof'];
const MATERIAL_LABEL: Record<BuildMaterial, string> = { wood: 'Wood', stone: 'Stone', metal: 'Metal' };

/** Simple line icons for the four pieces, drawn in a 24x24 box. */
function PieceIcon({ type }: { type: PieceType }) {
  const d: Record<PieceType, string> = {
    wall: 'M5 4h14v16H5z',
    floor: 'M2 15l10-5 10 5-10 5z',
    ramp: 'M3 20L21 6v14z',
    roof: 'M2 18L12 5l10 13z',
  };
  return (
    <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden>
      <path d={d[type]} fill="currentColor" fillOpacity="0.25" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

function PickaxeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden>
      <path d="M4 7c5-4 11-4 16 0-5-1.5-8-1-8-1L6 20l-2-2L12.5 8S9 6 4 7z" fill="currentColor" fillOpacity="0.25" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  );
}

export function BuildBar({ build }: { build: BuildHud }) {
  const t = build.target;
  return (
    <>
      {build.blocked && <div className="build-blocked">{build.blocked}</div>}

      {t && (
        <div className={`structure-hp mat-${t.material}`}>
          <span>{Math.ceil(t.health)} / {t.max}{t.building ? ' · building' : ''}</span>
          <div><i style={{ width: `${(t.health / t.max) * 100}%` }} /></div>
        </div>
      )}

      <div className="gains">
        {build.gains.map((g) => (
          <div key={g.id} className={`gain mat-${g.material}`}>+{g.amount} {MATERIAL_LABEL[g.material]}</div>
        ))}
      </div>

      <div className="hud-bottom-right">
        <div className="materials">
          {(['wood', 'stone', 'metal'] as BuildMaterial[]).map((m) => (
            <div key={m} className={`mat mat-${m} ${build.hand === 'build' && build.material === m ? 'selected' : ''} ${build.materials[m] >= BUILD.maxMaterial ? 'full' : ''}`}>
              <i />
              <b>{build.materials[m]}</b>
              <small>{MATERIAL_LABEL[m]}</small>
            </div>
          ))}
        </div>
        <div className="hotbar">
          <div className={`slot ${build.hand === 'pickaxe' ? 'active' : ''}`}>
            <PickaxeIcon /><kbd>1</kbd>
          </div>
          {PIECES.map((p) => (
            <div key={p} className={`slot ${build.hand === 'build' && build.piece === p ? 'active' : ''}`} title={p}>
              <PieceIcon type={p} /><kbd>{KEY_LABEL[p]}</kbd>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
