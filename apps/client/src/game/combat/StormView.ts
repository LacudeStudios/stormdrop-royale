import * as THREE from 'three';
import { STORM_GRACE } from '@stormdrop/shared';

export interface StormInfo { cx: number; cz: number; r: number; nx: number; nz: number; nr: number; stage: string; remaining: number; dps: number; phase: number }

/**
 * The storm wall: an open cylinder of swirling purple at the edge of the safe zone,
 * tall enough to see from anywhere. The next circle is shown on the map, not in the
 * world. One draw call; the swirl is done in the shader.
 */
export class StormView {
  readonly group = new THREE.Group();
  private readonly wall: THREE.Mesh;
  private readonly uniforms = { time: { value: 0 } };
  /** Server value and when it arrived, so the circle moves smoothly between updates. */
  private info: StormInfo | null = null;
  private r = 0;
  private cx = 0;
  private cz = 0;

  constructor() {
    this.group.name = 'storm';
    const geo = new THREE.CylinderGeometry(1, 1, 1, 128, 1, true).translate(0, 0.5, 0);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vPos;
        void main() {
          vUv = uv;
          vec4 w = modelMatrix * vec4(position, 1.0);
          vPos = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `
        uniform float time;
        varying vec2 vUv;
        varying vec3 vPos;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
        }
        void main() {
          vec2 p = vec2(vUv.x * 160.0, vPos.y * 0.05);
          float n = noise(p + vec2(time * 0.6, -time * 0.25)) * 0.6 + noise(p * 2.3 - vec2(time * 0.9, time * 0.4)) * 0.4;
          vec3 col = mix(vec3(0.32, 0.10, 0.62), vec3(0.75, 0.45, 1.0), n);
          // Glowing base where the wall meets the ground, fading out with height.
          float h = clamp(vPos.y / 160.0, 0.0, 1.0);
          float a = mix(0.62, 0.18, h) * (0.75 + 0.35 * n);
          gl_FragColor = vec4(col, a);
        }`,
    });
    this.wall = new THREE.Mesh(geo, mat);
    this.wall.renderOrder = 5;
    this.wall.frustumCulled = false;
    this.group.add(this.wall);
  }

  /** How fast the circle is moving (per second), measured between server updates. */
  private vel = { r: 0, x: 0, z: 0 };
  private infoAt = 0;

  set(info: StormInfo): void {
    const now = performance.now() / 1000;
    if (!this.info) {
      this.r = info.r; this.cx = info.cx; this.cz = info.cz;
    } else if (info.r !== this.info.r || info.cx !== this.info.cx || info.cz !== this.info.cz) {
      const dt = Math.max(0.03, now - this.infoAt);
      this.vel = { r: (info.r - this.info.r) / dt, x: (info.cx - this.info.cx) / dt, z: (info.cz - this.info.cz) / dt };
      if (info.stage !== 'shrink') this.vel = { r: 0, x: 0, z: 0 };
    } else if (info.stage !== 'shrink') this.vel = { r: 0, x: 0, z: 0 };
    if (!this.info || info.r !== this.info.r || info.cx !== this.info.cx || info.cz !== this.info.cz) this.infoAt = now;
    this.info = { ...info };
  }

  /** Is a point inside the storm (outside the safe zone)? Same grace margin as the server. */
  outside(x: number, z: number): boolean {
    return this.info !== null && Math.hypot(x - this.cx, z - this.cz) > this.r + STORM_GRACE;
  }

  get current() {
    return { x: this.cx, z: this.cz, r: this.r };
  }

  update(dt: number): void {
    this.uniforms.time.value += dt;
    const s = this.info;
    if (!s) return;
    // Where the circle is *now*: the last server circle carried forward at its measured
    // speed (it moves steadily while shrinking), so the wall doesn't trail the real edge.
    const ahead = Math.min(0.5, performance.now() / 1000 - this.infoAt);
    const tr = s.r + this.vel.r * ahead, tx = s.cx + this.vel.x * ahead, tz = s.cz + this.vel.z * ahead;
    const k = Math.min(1, dt * 20);
    this.r += (tr - this.r) * k;
    this.cx += (tx - this.cx) * k;
    this.cz += (tz - this.cz) * k;
    this.wall.position.set(this.cx, -20, this.cz);
    this.wall.scale.set(Math.max(this.r, 0.5), 260, Math.max(this.r, 0.5));
  }

  dispose(): void {
    this.wall.geometry.dispose();
    (this.wall.material as THREE.Material).dispose();
  }
}
