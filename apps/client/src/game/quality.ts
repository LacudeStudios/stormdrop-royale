export type QualityLevel = 'low' | 'medium' | 'high';

export interface QualitySettings {
  level: QualityLevel;
  pixelRatio: number;
  antialias: boolean;
  shadows: boolean;
  shadowMapSize: number;
  /** Ambient occlusion, tone mapping/grade and SMAA in a post-processing chain. */
  postFx: boolean;
  fogNear: number;
  fogFar: number;
  cameraFar: number;
}

const STORAGE_KEY = 'stormdrop.quality';

export function qualitySettings(level: QualityLevel): QualitySettings {
  const dpr = window.devicePixelRatio || 1;
  switch (level) {
    case 'low':
      return { level, pixelRatio: Math.min(dpr, 1) * 0.75, antialias: false, shadows: false, shadowMapSize: 0, postFx: false, fogNear: 90, fogFar: 420, cameraFar: 500 };
    case 'high':
      return { level, pixelRatio: Math.min(dpr, 1.75), antialias: true, shadows: true, shadowMapSize: 4096, postFx: true, fogNear: 220, fogFar: 1100, cameraFar: 1800 };
    default:
      return { level: 'medium', pixelRatio: Math.min(dpr, 1.25), antialias: true, shadows: true, shadowMapSize: 2048, postFx: true, fogNear: 160, fogFar: 750, cameraFar: 1200 };
  }
}

/** URL (?quality=low) wins, then the saved choice, then medium. */
export function initialQuality(): QualityLevel {
  const fromUrl = new URLSearchParams(location.search).get('quality');
  if (fromUrl === 'low' || fromUrl === 'medium' || fromUrl === 'high') return fromUrl;
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === 'low' || saved === 'medium' || saved === 'high') return saved;
  return 'medium';
}

export function saveQuality(level: QualityLevel): void {
  localStorage.setItem(STORAGE_KEY, level);
}
