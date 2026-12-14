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
  /** In a match: health and shield (0-100) drawn as arcs round the map. */
  vitals?: { health: number; shield: number } | null;
}

/** Diameter of the round map on screen, and how far it zooms in on the player. */
const SIZE = 190;
const ZOOM = 2.6;
const FULL = SIZE * ZOOM;

/**
 * A round minimap centred on the player (the island scrolls underneath), with health
 * (left, green) and shield (right, blue) as arcs round the rim, and a compass N.
 */
export function Minimap({ map, x, z, yaw, storm, vitals }: Props) {
  const src = useMemo(() => renderMapImage(map), [map]);
  const toPx = (v: number) => ((v + MAP_HALF_SIZE) / (MAP_HALF_SIZE * 2)) * FULL;
  const sc = FULL / (MAP_HALF_SIZE * 2);
  const ox = SIZE / 2 - toPx(x), oy = SIZE / 2 - toPx(z);
  const R = SIZE / 2 + 9;
  const C = SIZE / 2 + 12;
  return (
    <div className="minimap round" style={{ width: SIZE + 24, height: SIZE + 24 }}>
      <div className="minimap-disc" style={{ width: SIZE, height: SIZE }}>
        <div className="minimap-world" style={{ width: FULL, height: FULL, transform: `translate(${ox}px, ${oy}px)` }}>
          <img src={src} width={FULL} height={FULL} alt="" draggable={false} />
          {storm && (
            <svg className="minimap-storm" width={FULL} height={FULL}>
              <defs>
                <mask id="safe">
                  <rect width={FULL} height={FULL} fill="white" />
                  <circle cx={toPx(storm.cx)} cy={toPx(storm.cz)} r={storm.r * sc} fill="black" />
                </mask>
              </defs>
              <rect width={FULL} height={FULL} fill="rgba(120,40,220,0.45)" mask="url(#safe)" />
              {storm.nr < storm.r && (
                <circle cx={toPx(storm.nx)} cy={toPx(storm.nz)} r={storm.nr * sc} fill="none" stroke="#fff" strokeWidth={2} strokeDasharray="6 4" />
              )}
            </svg>
          )}
          {map.locations.map((l) => (
            <span key={l.id} className="minimap-label" style={{ left: toPx(l.x), top: toPx(l.z) }}>{l.name}</span>
          ))}
        </div>
        <div className="minimap-player" style={{ left: SIZE / 2, top: SIZE / 2, transform: `translate(-50%, -50%) rotate(${-yaw}rad)` }} />
      </div>
      <svg className="minimap-ring" width={SIZE + 24} height={SIZE + 24}>
        <circle cx={C} cy={C} r={R} className="ring-track" />
        {vitals && <path d={arc(C, R, 200, 340, vitals.health / 100)} className="ring-health" />}
        {vitals && <path d={arc(C, R, 160, 20, vitals.shield / 100)} className="ring-shield" />}
        <text x={C} y={9} className="ring-north">N</text>
      </svg>
    </div>
  );
}

/**
 * SVG arc on a circle, from angle a0 towards a1 (degrees, 0 = up, clockwise), filled to `t`.
 */
function arc(c: number, r: number, a0: number, a1: number, t: number): string {
  const k = Math.max(0, Math.min(1, t));
  if (k <= 0.001) return '';
  // Health runs bottom-left up to top-left (200 -> 340); shield bottom-right up to top-right (160 -> 20).
  const end = a0 + (a1 - a0) * k;
  const p = (a: number) => {
    const rad = (a * Math.PI) / 180;
    return `${(c + Math.sin(rad) * r).toFixed(1)} ${(c - Math.cos(rad) * r).toFixed(1)}`;
  };
  const sweep = a1 > a0 ? 1 : 0;
  const large = Math.abs(end - a0) > 180 ? 1 : 0;
  return `M ${p(a0)} A ${r} ${r} 0 ${large} ${sweep} ${p(end)}`;
}
