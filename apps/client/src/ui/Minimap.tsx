import { useMemo } from 'react';
import { MAP_HALF_SIZE, type GameMap } from '@stormdrop/shared';
import { renderMapImage } from './mapImage.ts';
import type { StormInfo } from '../game/combat/StormView.ts';

interface Props {
  map: GameMap;
  x: number;
  z: number;
  yaw: number;
  storm?: StormInfo | null;
}

const SIZE = 190;

export function Minimap({ map, x, z, yaw, storm }: Props) {
  const src = useMemo(() => renderMapImage(map), [map]);
  const toPx = (v: number) => ((v + MAP_HALF_SIZE) / (MAP_HALF_SIZE * 2)) * SIZE;
  return (
    <div className="minimap" style={{ width: SIZE, height: SIZE }}>
      <img src={src} width={SIZE} height={SIZE} alt="" draggable={false} />
      {storm && (
        <svg className="minimap-storm" width={SIZE} height={SIZE}>
          <defs>
            <mask id="safe">
              <rect width={SIZE} height={SIZE} fill="white" />
              <circle cx={toPx(storm.cx)} cy={toPx(storm.cz)} r={(storm.r / (MAP_HALF_SIZE * 2)) * SIZE} fill="black" />
            </mask>
          </defs>
          <rect width={SIZE} height={SIZE} fill="rgba(120,40,220,0.45)" mask="url(#safe)" />
          {storm.nr < storm.r && (
            <circle cx={toPx(storm.nx)} cy={toPx(storm.nz)} r={(storm.nr / (MAP_HALF_SIZE * 2)) * SIZE} fill="none" stroke="#fff" strokeWidth={1.5} />
          )}
        </svg>
      )}
      {map.locations.map((l) => (
        <span key={l.id} className="minimap-label" style={{ left: toPx(l.x), top: toPx(l.z) }}>
          {l.name}
        </span>
      ))}
      <div
        className="minimap-player"
        style={{ left: toPx(x), top: toPx(z), transform: `translate(-50%, -50%) rotate(${-yaw}rad)` }}
      />
    </div>
  );
}
