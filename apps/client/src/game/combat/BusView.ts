import * as THREE from 'three';

/**
 * The drop bus: a hot-air-balloon bus flying the server's route. Purely visual; the
 * server says where it is (route + progress) and who is aboard.
 */
export class BusView {
  readonly group = new THREE.Group();
  private readonly body = new THREE.Group();
  private t = 2;
  private target = 2;

  /** Use the Blender bus model instead of the simple shapes. */
  setModel(model: THREE.Object3D | undefined): void {
    if (!model) return;
    this.body.clear();
    this.body.add(model.clone(true));
  }

  constructor() {
    const paint = (c: number, rough = 0.5, metal = 0.2) => new THREE.MeshStandardMaterial({ color: c, roughness: rough, metalness: metal });
    const add = (g: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number) => {
      const mesh = new THREE.Mesh(g, m);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      this.body.add(mesh);
      return mesh;
    };
    // Bus body along -Z (forward).
    add(new THREE.BoxGeometry(3.2, 2.8, 9), paint(0x2a6fdb), 0, 0, 0);
    add(new THREE.BoxGeometry(3.25, 0.5, 9.05), paint(0xffd21f), 0, -0.4, 0);
    add(new THREE.BoxGeometry(3.3, 0.9, 7.4), paint(0x9fd8ff, 0.1, 0.6), 0, 0.6, 0.4);
    add(new THREE.BoxGeometry(2.8, 1.0, 0.1), paint(0x9fd8ff, 0.1, 0.6), 0, 0.6, -4.52);
    for (const [x, z] of [[-1.6, -3], [1.6, -3], [-1.6, 3], [1.6, 3]]) {
      const w = add(new THREE.CylinderGeometry(0.55, 0.55, 0.4, 16), paint(0x1a1a1a, 0.9, 0), x, -1.4, z);
      w.rotation.z = Math.PI / 2;
    }
    // Balloon and ropes.
    const balloon = add(new THREE.SphereGeometry(6, 24, 16), paint(0xff5a3c, 0.7, 0), 0, 9.5, 0);
    balloon.scale.set(1, 1.15, 1);
    add(new THREE.CylinderGeometry(6.05, 6.05, 1.2, 24, 1, true), paint(0xffd21f, 0.6, 0), 0, 9.5, 0);
    for (const [x, z] of [[-1.4, -4], [1.4, -4], [-1.4, 4], [1.4, 4]]) {
      const rope = add(new THREE.CylinderGeometry(0.05, 0.05, 5.5, 4), paint(0x3b2a1a, 1, 0), x * 1.6, 4.2, z * 0.9);
      rope.rotation.set(z > 0 ? -0.35 : 0.35, 0, x > 0 ? 0.25 : -0.25);
    }
    this.group.add(this.body);
    this.group.visible = false;
  }

  update(dt: number, bus: { ax: number; az: number; bx: number; bz: number; y: number; t: number } | undefined): void {
    if (!bus || bus.t < 0 || bus.t > 1.05) {
      this.group.visible = false;
      this.t = 2;
      return;
    }
    this.target = bus.t;
    // Keep moving smoothly between the 20 Hz server updates.
    this.t = this.t > 1.5 || Math.abs(this.target - this.t) > 0.05 ? this.target : this.t + (this.target - this.t) * Math.min(1, dt * 10);
    const k = Math.min(1, this.t);
    this.group.visible = true;
    this.group.position.set(bus.ax + (bus.bx - bus.ax) * k, bus.y + 1.5, bus.az + (bus.bz - bus.az) * k);
    this.group.rotation.y = Math.atan2(-(bus.bx - bus.ax), -(bus.bz - bus.az));
    this.body.position.y = Math.sin(performance.now() / 700) * 0.4;
  }
}

let gliderModel: THREE.Object3D | null = null;
/** Register the Blender glider; characters created after this use it. */
export function setGliderModel(model: THREE.Object3D | undefined): void {
  gliderModel = model ?? null;
}

/** A glider wing, shown above a character while gliding. */
export function makeGlider(): THREE.Object3D {
  if (gliderModel) {
    const o = gliderModel.clone(true);
    o.visible = false;
    return o;
  }
  const g = new THREE.Group();
  const wing = new THREE.Mesh(
    new THREE.CylinderGeometry(2.4, 2.4, 0.9, 20, 1, true, -Math.PI / 2, Math.PI),
    new THREE.MeshStandardMaterial({ color: 0x2a6fdb, roughness: 0.6, side: THREE.DoubleSide }),
  );
  wing.rotation.set(0, 0, Math.PI / 2);
  wing.rotation.order = 'ZYX';
  wing.scale.set(0.35, 1, 1);
  wing.position.y = 3.1;
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 4.6), new THREE.MeshStandardMaterial({ color: 0xffd21f }));
  stripe.rotation.y = Math.PI / 2;
  stripe.position.y = 3.95;
  g.add(wing, stripe);
  for (const x of [-1.2, 1.2]) {
    const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.9, 4), new THREE.MeshBasicMaterial({ color: 0x222222 }));
    rope.position.set(x * 0.6, 2.2, 0);
    rope.rotation.z = x > 0 ? 0.3 : -0.3;
    g.add(rope);
  }
  g.visible = false;
  return g;
}
