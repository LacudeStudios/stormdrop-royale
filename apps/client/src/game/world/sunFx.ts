import * as THREE from 'three';
import { Lensflare, LensflareElement } from 'three/examples/jsm/objects/Lensflare.js';

/**
 * The visible sun: a bright disc with a soft halo far out along the sun direction (bright
 * enough to bloom), and a lens flare that appears when you look towards it. The flare
 * hides itself when the sun is behind terrain or buildings (three.js checks the depth
 * buffer at the sun's screen position).
 */
export class SunFx {
  readonly group = new THREE.Group();
  /** The disc mesh: also the light source the god-rays pass samples. */
  readonly disc: THREE.Mesh;
  private readonly flareLight: THREE.PointLight;
  private readonly dir: THREE.Vector3;
  private readonly distance: number;

  constructor(sunDirection: THREE.Vector3, cameraFar: number, withFlare: boolean) {
    this.dir = sunDirection.clone().normalize();
    this.distance = cameraFar * 0.8;
    const size = this.distance * 0.045;

    this.disc = new THREE.Mesh(
      new THREE.CircleGeometry(size * 0.5, 40),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(14, 12, 9.5), fog: false, toneMapped: true, depthWrite: false }),
    );
    this.disc.renderOrder = -1;
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({
      map: radialTexture([[0, 'rgba(255,244,214,0.9)'], [0.18, 'rgba(255,226,170,0.45)'], [0.5, 'rgba(255,210,150,0.12)'], [1, 'rgba(255,200,140,0)']]),
      color: new THREE.Color(2.2, 2.0, 1.7), fog: false, depthWrite: false, transparent: true, blending: THREE.AdditiveBlending,
    }));
    halo.scale.setScalar(size * 4.5);
    this.group.add(this.disc, halo);

    this.flareLight = new THREE.PointLight(0xffffff, 0, 1);
    if (withFlare) {
      const glow = radialTexture([[0, 'rgba(255,255,255,1)'], [0.2, 'rgba(255,240,210,0.6)'], [1, 'rgba(255,220,180,0)']]);
      const ring = radialTexture([[0, 'rgba(255,255,255,0)'], [0.72, 'rgba(255,255,255,0)'], [0.82, 'rgba(180,220,255,0.35)'], [0.9, 'rgba(255,200,160,0.18)'], [1, 'rgba(255,255,255,0)']]);
      const dot = radialTexture([[0, 'rgba(255,255,255,0.55)'], [0.6, 'rgba(255,255,255,0.25)'], [1, 'rgba(255,255,255,0)']]);
      const flare = new Lensflare();
      flare.addElement(new LensflareElement(glow, 420, 0, new THREE.Color(1, 0.95, 0.85)));
      flare.addElement(new LensflareElement(dot, 60, 0.35, new THREE.Color(0.6, 0.8, 1)));
      flare.addElement(new LensflareElement(ring, 160, 0.55, new THREE.Color(1, 0.85, 0.6)));
      flare.addElement(new LensflareElement(dot, 90, 0.75, new THREE.Color(0.7, 1, 0.75)));
      flare.addElement(new LensflareElement(dot, 40, 0.9, new THREE.Color(1, 0.7, 0.5)));
      flare.addElement(new LensflareElement(ring, 260, 1.15, new THREE.Color(0.75, 0.85, 1)));
      this.flareLight.add(flare);
      this.group.add(this.flareLight);
    }
  }

  /** Keep the sun at a fixed distance from the camera, facing it. */
  update(camera: THREE.Camera): void {
    this.group.position.copy(camera.position).addScaledVector(this.dir, this.distance);
    this.disc.lookAt(camera.position);
  }
}

function radialTexture(stops: [number, string][]): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [o, col] of stops) grad.addColorStop(o, col);
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
