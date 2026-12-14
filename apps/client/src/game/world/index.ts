import * as THREE from 'three';
import type { GameMap } from '@stormdrop/shared';
import type { GameAssets } from '../assets.ts';
import type { QualitySettings } from '../quality.ts';
import { buildBuildings } from './buildings.ts';
import { buildRocks, buildSkyDome, buildWater } from './environment.ts';
import { tickShaders } from './shaderPatches.ts';
import { buildTerrain } from './terrain.ts';
import { Forest, GrassField } from './vegetation.ts';

/** Everything static in the scene plus the bits that animate or stream with the camera. */
export class World {
  private readonly forest: Forest;
  private readonly grass: GrassField;
  private readonly sky: THREE.Mesh;
  private readonly waterUpdate: (dt: number) => void;
  private readonly rockMeshes: THREE.InstancedMesh[] = [];
  private readonly crateMeshes: THREE.InstancedMesh[] = [];
  private readonly hideBuildingPart: (partIndex: number) => void;

  constructor(scene: THREE.Scene, private readonly map: GameMap, assets: GameAssets, q: QualitySettings) {
    this.sky = buildSkyDome(assets, q);
    scene.add(this.sky);
    scene.add(buildTerrain(map, assets, q));
    const buildings = buildBuildings(map, assets, q);
    this.hideBuildingPart = buildings.userData.hidePart as (i: number) => void;
    scene.add(buildings);
    const rocks = buildRocks(map, assets, q);
    scene.add(...rocks);
    for (const r of rocks) if (r instanceof THREE.InstancedMesh) this.rockMeshes.push(r);
    buildings.traverse((o) => { if (o instanceof THREE.InstancedMesh && o.name.startsWith('kit:crate:')) this.crateMeshes.push(o); });
    this.forest = new Forest(map, assets, q);
    scene.add(this.forest.group);
    this.grass = new GrassField(map, assets, q);
    if (this.grass.mesh) scene.add(this.grass.mesh);
    const water = buildWater(map, assets);
    scene.add(water.mesh);
    this.waterUpdate = water.update;
  }

  /** Hide a harvested tree, rock or crate (by its static part index). */
  hidePart(partIndex: number): void {
    const m = this.map;
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    if (partIndex >= m.firstCratePart) {
      const i = partIndex - m.firstCratePart;
      for (const mesh of this.crateMeshes) { mesh.setMatrixAt(i, zero); mesh.instanceMatrix.needsUpdate = true; }
    } else if (partIndex >= m.firstRockPart) {
      const i = partIndex - m.firstRockPart;
      // Rocks are bucketed by index % 3 into the three variant meshes (see buildRocks).
      const mesh = this.rockMeshes[i % 3];
      if (mesh) { mesh.setMatrixAt(Math.floor(i / 3), zero); mesh.instanceMatrix.needsUpdate = true; }
    } else if (partIndex >= m.firstTreePart) {
      this.forest.hide(partIndex - m.firstTreePart);
    } else {
      this.hideBuildingPart(partIndex);
    }
  }

  /** Call once per frame after the camera has moved. `focus` is the player position. */
  update(dt: number, camera: THREE.Camera, focus: THREE.Vector3): void {
    tickShaders(dt);
    this.sky.position.copy(camera.position);
    this.forest.update(camera, focus);
    this.grass.update(focus);
    this.waterUpdate(dt);
  }
}
