import * as THREE from 'three';
import { clamp, raycastWorld, type CollisionWorld } from '@stormdrop/shared';

/**
 * Over-the-shoulder third-person camera. Pulls in when something is between
 * the character and the camera so walls never block the view.
 */
export class ThirdPersonCamera {
  yaw = 0;
  /** Positive looks up. */
  pitch = -0.18;
  sensitivity = 0.0022;
  distance = 4.3;
  shoulder = 0.6;
  private currentDist = 4.3;
  private pivotHeight = 1.55;
  private readonly forward = new THREE.Vector3();
  private readonly pivot = new THREE.Vector3();
  private readonly look = new THREE.Vector3();

  constructor(readonly camera: THREE.PerspectiveCamera) {}

  /** Current boom length after collision (metres). */
  get boomLength(): number {
    return this.currentDist;
  }

  applyMouse(dx: number, dy: number): void {
    this.yaw -= dx * this.sensitivity;
    this.pitch = clamp(this.pitch - dy * this.sensitivity, -1.25, 1.1);
    // Keep yaw bounded so it never loses float precision over a long session.
    if (this.yaw > Math.PI) this.yaw -= Math.PI * 2;
    if (this.yaw < -Math.PI) this.yaw += Math.PI * 2;
  }

  update(feet: THREE.Vector3, crouching: boolean, dt: number, world: CollisionWorld): void {
    const targetPivot = crouching ? 1.05 : 1.55;
    this.pivotHeight += (targetPivot - this.pivotHeight) * Math.min(1, dt * 10);

    const cp = Math.cos(this.pitch);
    this.forward.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);

    // Shoulder offset (pulled in if it would poke into a wall).
    const base = this.pivot.set(feet.x, feet.y + this.pivotHeight, feet.z);
    const sideHit = raycastWorld(world, base.x, base.y, base.z, rightX, 0, rightZ, this.shoulder + 0.25);
    const side = sideHit ? Math.max(0, sideHit.distance - 0.25) : this.shoulder;
    base.x += rightX * side;
    base.z += rightZ * side;

    // Boom: from the pivot backwards along the view direction.
    const back = raycastWorld(world, base.x, base.y, base.z, -this.forward.x, -this.forward.y, -this.forward.z, this.distance + 0.3);
    const wanted = back ? Math.max(0.35, back.distance - 0.3) : this.distance;
    // Snap in instantly (never see through walls), ease back out.
    this.currentDist = wanted < this.currentDist ? wanted : this.currentDist + (wanted - this.currentDist) * Math.min(1, dt * 6);

    this.camera.position.set(
      base.x - this.forward.x * this.currentDist,
      base.y - this.forward.y * this.currentDist,
      base.z - this.forward.z * this.currentDist,
    );
    this.look.set(base.x + this.forward.x * 20, base.y + this.forward.y * 20, base.z + this.forward.z * 20);
    this.camera.lookAt(this.look);
  }
}
