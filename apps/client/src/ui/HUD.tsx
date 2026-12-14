import { useEffect, useRef, useState } from 'react';
import type { GameMap } from '@stormdrop/shared';
import type { HudSnapshot } from '../game/Game.ts';
import { Minimap } from './Minimap.tsx';
import { BuildBar } from './BuildBar.tsx';
import { MatchHud } from './MatchHud.tsx';

const MODE_LABEL: Record<HudSnapshot['mode'], string> = {
  idle: 'Standing',
  run: 'Running',
  sprint: 'Sprinting',
  crouch: 'Crouched',
  crouchWalk: 'Crouch-walking',
  jump: 'Jumping',
  fall: 'Falling',
  wade: 'Wading',
};

export function HUD({ hud, map, onLeave }: { hud: HudSnapshot; map: GameMap; onLeave: () => void }) {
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
          <small>Now entering</small>
          <strong>{banner}</strong>
        </div>
      )}

      <div className="hud-top-right">
        <Minimap map={map} x={hud.x} z={hud.z} yaw={hud.yaw} storm={hud.match?.storm ?? null} />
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

      {!(hud.match?.combat.ads && hud.match.combat.slots[hud.match.combat.selected]?.id === 'sniper') && (
        <div className={`crosshair ${hud.build.hand} ${hud.match?.combat.ads ? 'ads' : ''}`} key={`x${hud.build.hits}`}><i /><i /><i /><i /><b /></div>
      )}
      {(!hud.match || hud.match.combat.alive) && <BuildBar build={hud.build} />}
      {hud.match && <MatchHud m={hud.match} onLeave={onLeave} />}
    </div>
  );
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
