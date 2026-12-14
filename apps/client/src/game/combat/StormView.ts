import * as THREE from 'three';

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

  set(info: StormInfo): void {
    if (!this.info) {
      this.r = info.r; this.cx = info.cx; this.cz = info.cz;
    }
    this.info = { ...info };
  }

  /** Is a point inside the storm (outside the safe zone)? */
  outside(x: number, z: number): boolean {
    return this.info !== null && Math.hypot(x - this.cx, z - this.cz) > this.r;
  }

  get current() {
    return { x: this.cx, z: this.cz, r: this.r };
  }

  update(dt: number): void {
    this.uniforms.time.value += dt;
    const s = this.info;
    if (!s) return;
    // Ease toward the latest server circle (updates arrive 20x/s).
    const k = Math.min(1, dt * 8);
    this.r += (s.r - this.r) * k;
    this.cx += (s.cx - this.cx) * k;
    this.cz += (s.cz - this.cz) * k;
    this.wall.position.set(this.cx, -20, this.cz);
    this.wall.scale.set(Math.max(this.r, 0.5), 260, Math.max(this.r, 0.5));
  }

  dispose(): void {
    this.wall.geometry.dispose();
    (this.wall.material as THREE.Material).dispose();
  }
}
