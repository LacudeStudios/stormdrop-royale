import { useEffect, useRef, useState } from 'react';
import type { GameMap } from '@stormdrop/shared';
import type { Game, HudSnapshot } from '../game/Game.ts';
import { Inventory } from './Inventory.tsx';
import { Minimap } from './Minimap.tsx';
import { BuildBar } from './BuildBar.tsx';
import { MatchHud, SCOPED } from './MatchHud.tsx';

const MODE_LABEL: Record<HudSnapshot['mode'], string> = {
  idle: 'Standing',
  run: 'Running',
  sprint: 'Sprinting',
  crouch: 'Crouched',
  crouchWalk: 'Crouch-walking',
  jump: 'Jumping',
  fall: 'Falling',
  wade: 'Wading',
  dive: 'Skydiving',
  glide: 'Gliding',
};

export function HUD({ hud, map, onLeave, game }: { hud: HudSnapshot; map: GameMap; onLeave: () => void; game: Game }) {
  const [banner, setBanner] = useState<string | null>(null);
  const last = useRef<string | null>(null);

  // Big location title when you walk into a new named place.
  useEffect(() => {
    if (hud.location && hud.location !== last.current) {
      setBanner(hud.location);
      const t = setTimeout(() => setBanner(null), 2600);
      last.current = hud.location;
      return () => clearTimeout(t);
    }
    if (!hud.location) last.current = null;
  }, [hud.location]);

  return (
    <div className={`hud ${hud.match ? 'in-match' : ''}`}>
      {banner && (
        <div className="location-banner" key={banner}>
          <strong>{banner}</strong>
          <i />
          <small>Now entering</small>
        </div>
      )}

      <div className="hud-top-right">
        <Minimap map={map} x={hud.x} z={hud.z} yaw={hud.yaw} storm={hud.match?.storm ?? null}
          vitals={hud.match ? { health: hud.match.combat.health, shield: hud.match.combat.shield } : null} />
        <div className="hud-location">{hud.location ?? 'Wilderness'}</div>
        <NetBadge net={hud.net} />
        <div className="hud-small">
          {hud.fps} FPS · {hud.x.toFixed(0)}, {hud.y.toFixed(0)}, {hud.z.toFixed(0)}
        </div>
      </div>

      <div className="hud-bottom-left">
        <div className={`mode-tag mode-${hud.mode}`}><span>{MODE_LABEL[hud.mode]}</span></div>
        <div className="toggles">
          <span className={`toggle ${hud.crouchToggled ? 'on' : ''}`}><kbd>Ctrl</kbd>Crouch</span>
        </div>
      </div>

      {!(hud.match?.combat.ads && SCOPED.has(hud.match.combat.slots[hud.match.combat.selected]?.id ?? '')) && (
        <div className={`crosshair ${hud.build.hand} xh-${heldWeapon(hud)} ${hud.match?.combat.ads ? 'ads' : ''}`} key={`x${hud.build.hits}`}><i /><i /><i /><i /><b /></div>
      )}
      {(!hud.match || hud.match.combat.alive) && <BuildBar build={hud.build} />}
      {hud.match && <MatchHud m={hud.match} onLeave={onLeave} />}
      {hud.match?.inventory && hud.match.combat.alive && <Inventory m={hud.match} materials={hud.build.materials} game={game} />}
    </div>
  );
}

/** Which crosshair to draw: the gun in hand, the pickaxe, or the build reticle. */
function heldWeapon(hud: HudSnapshot): string {
  const c = hud.match?.combat;
  if (!c || c.selected < 0 || hud.build.hand === 'build') return 'none';
  return c.slots[c.selected]?.id ?? 'none';
}

const NET_LABEL = { online: 'Online', connecting: 'Connecting', reconnecting: 'Reconnecting…', offline: 'Offline practice' } as const;

function NetBadge({ net }: { net: HudSnapshot['net'] }) {
  return (
    <div className={`net-badge net-${net.status}`} title={net.status === 'offline' ? 'No game server: building and harvesting run in your browser only.' : undefined}>
      <i />
      <span>{NET_LABEL[net.status]}</span>
      {net.status === 'online' && <span className="net-detail">{net.players} in match · {net.ping} ms</span>}
    </div>
  );
}
