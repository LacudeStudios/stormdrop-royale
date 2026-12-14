import * as THREE from 'three';
import { MAP_HALF_SIZE, type GameMap } from '@stormdrop/shared';
import type { GameAssets } from '../assets.ts';
import type { QualitySettings } from '../quality.ts';
import { makeSplatFn, makeTintFn } from './splat.ts';
import { TANGENT_FRAME_GLSL } from './shaderPatches.ts';

/**
 * The island's ground: one heightfield mesh shaded with five tiled PBR layers
 * (grass, dirt, rock, sand, paving) blended per pixel from per-vertex weights.
 * Blending is height-based (using albedo brightness) so transitions look like
 * grass growing between stones rather than a smooth cross-fade.
 */
export function buildTerrain(map: GameMap, assets: GameAssets, q: QualitySettings): THREE.Mesh {
  const t = map.terrain;
  const r = t.resolution;
  const positions = new Float32Array(r * r * 3);
  const splatA = new Float32Array(r * r * 4);
  const splatB = new Float32Array(r * r);
  const colors = new Float32Array(r * r * 3);
  const splat = makeSplatFn(t, map.seed);
  const tint = makeTintFn(map.seed);
  const w = new Float32Array(5);
  const tc = [1, 1, 1];
  for (let iz = 0; iz < r; iz++) {
    for (let ix = 0; ix < r; ix++) {
      const i = iz * r + ix;
      const x = -MAP_HALF_SIZE + ix * t.cellSize;
      const z = -MAP_HALF_SIZE + iz * t.cellSize;
      positions[i * 3] = x;
      positions[i * 3 + 1] = t.heights[i];
      positions[i * 3 + 2] = z;
      splat(x, z, w);
      splatA.set([w[0], w[1], w[2], w[3]], i * 4);
      splatB[i] = w[4];
      tint(x, z, tc);
      colors.set(tc, i * 3);
    }
  }
  // Same triangle split as Terrain.heightAt(): diagonal from (ix, iz+1) to (ix+1, iz).
  const index = new Uint32Array((r - 1) * (r - 1) * 6);
  let k = 0;
  for (let iz = 0; iz < r - 1; iz++) {
    for (let ix = 0; ix < r - 1; ix++) {
      const v00 = iz * r + ix;
      const v10 = v00 + 1;
      const v01 = v00 + r;
      const v11 = v01 + 1;
      index[k++] = v00; index[k++] = v01; index[k++] = v10;
      index[k++] = v10; index[k++] = v01; index[k++] = v11;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('splatA', new THREE.BufferAttribute(splatA, 4));
  geo.setAttribute('splatB', new THREE.BufferAttribute(splatB, 1));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const mesh = new THREE.Mesh(geo, terrainMaterial(assets, q));
  mesh.receiveShadow = q.shadows;
  mesh.name = 'terrain';
  return mesh;
}

function terrainMaterial(assets: GameAssets, q: QualitySettings): THREE.MeshStandardMaterial {
  const layers = ['grass', 'dirt', 'rock', 'sand', 'paving'].map((n) => assets.surfaces[n]);
  const normals = q.level !== 'low' && layers.every((l) => l.normalMap);
  const detail = q.level !== 'low';
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  mat.onBeforeCompile = (shader) => {
    layers.forEach((l, i) => {
      shader.uniforms[`tAlb${i}`] = { value: l.map };
      if (normals) shader.uniforms[`tNrm${i}`] = { value: l.normalMap };
    });
    shader.uniforms.uTile = { value: layers.map((l) => 1 / l.info.tile) };
    // Per-layer albedo trim so the ground sits at realistic brightness (grass, dirt, rock, sand, paving).
    shader.uniforms.uAlbedo = { value: [0.85, 0.85, 0.72, 0.88, 0.8] };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', /* glsl */ `#include <common>
        attribute vec4 splatA;
        attribute float splatB;
        varying vec4 vSplatA;
        varying float vSplatB;
        varying vec3 vGround;
        varying vec3 vGroundN;`)
      .replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
        vSplatA = splatA;
        vSplatB = splatB;
        vGround = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vGroundN = normalize(mat3(modelMatrix) * objectNormal);`);

    const samplers = layers.map((_, i) => `uniform sampler2D tAlb${i};${normals ? ` uniform sampler2D tNrm${i};` : ''}`).join('\n');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', /* glsl */ `#include <common>
        ${samplers}
        uniform float uTile[5];
        uniform float uAlbedo[5];
        varying vec4 vSplatA;
        varying float vSplatB;
        varying vec3 vGround;
        varying vec3 vGroundN;
        ${TANGENT_FRAME_GLSL}
        float gWeights[5];
        vec2 gUv[5];

        vec3 sampleLayer(sampler2D tex, int i) {
          vec3 c = texture2D(tex, gUv[i]).rgb;
          ${detail ? `
          // Second, larger-scale sample breaks up visible tiling over open ground.
          if (i < 2) c = mix(c, texture2D(tex, gUv[i] * 0.23 + vec2(0.37, 0.71)).rgb, 0.4);` : ''}
          return c;
        }
        vec3 rockTriplanar() {
          ${detail ? `
          vec3 bw = pow(abs(normalize(vGroundN)), vec3(4.0));
          bw /= (bw.x + bw.y + bw.z);
          vec3 p = vGround * uTile[2];
          return texture2D(tAlb2, p.zy).rgb * bw.x + texture2D(tAlb2, p.xz).rgb * bw.y + texture2D(tAlb2, p.xy).rgb * bw.z;` : `
          return texture2D(tAlb2, gUv[2]).rgb;`}
        }`)
      .replace('#include <map_fragment>', /* glsl */ `
        for (int i = 0; i < 5; i++) gUv[i] = vGround.xz * uTile[i];
        vec3 c0 = sampleLayer(tAlb0, 0) * uAlbedo[0];
        vec3 c1 = sampleLayer(tAlb1, 1) * uAlbedo[1];
        vec3 c2 = rockTriplanar() * uAlbedo[2];
        vec3 c3 = texture2D(tAlb3, gUv[3]).rgb * uAlbedo[3];
        vec3 c4 = texture2D(tAlb4, gUv[4]).rgb * uAlbedo[4];
        // Height blend: brighter texels (stones, tufts) poke through at transitions.
        float raw[5];
        raw[0] = vSplatA.x; raw[1] = vSplatA.y; raw[2] = vSplatA.z; raw[3] = vSplatA.w; raw[4] = vSplatB;
        float hgt[5];
        hgt[0] = dot(c0, vec3(0.33)); hgt[1] = dot(c1, vec3(0.33)); hgt[2] = dot(c2, vec3(0.33));
        hgt[3] = dot(c3, vec3(0.33)); hgt[4] = dot(c4, vec3(0.33));
        float top = 0.0;
        for (int i = 0; i < 5; i++) { gWeights[i] = raw[i] + hgt[i] * 0.6 * step(0.001, raw[i]); top = max(top, gWeights[i]); }
        float total = 0.0;
        for (int i = 0; i < 5; i++) { gWeights[i] = max(gWeights[i] - top + 0.22, 0.0) * step(0.001, raw[i]); total += gWeights[i]; }
        for (int i = 0; i < 5; i++) gWeights[i] /= max(total, 1e-4);
        vec3 ground = c0 * gWeights[0] + c1 * gWeights[1] + c2 * gWeights[2] + c3 * gWeights[3] + c4 * gWeights[4];
        diffuseColor.rgb *= ground;`)
      .replace('#include <normal_fragment_maps>', normals ? /* glsl */ `
        {
          vec3 n0 = texture2D(tNrm0, gUv[0]).xyz * 2.0 - 1.0;
          vec3 n1 = texture2D(tNrm1, gUv[1]).xyz * 2.0 - 1.0;
          vec3 n2 = texture2D(tNrm2, gUv[2]).xyz * 2.0 - 1.0;
          vec3 n3 = texture2D(tNrm3, gUv[3]).xyz * 2.0 - 1.0;
          vec3 n4 = texture2D(tNrm4, gUv[4]).xyz * 2.0 - 1.0;
          vec3 mapN = n0 * gWeights[0] + n1 * gWeights[1] + n2 * gWeights[2] + n3 * gWeights[3] + n4 * gWeights[4];
          mapN.xy *= 0.9;
          mat3 tbn = sdTangentFrame(-vViewPosition, normal, vGround.xz);
          normal = normalize(tbn * normalize(mapN));
        }` : '');
  };
  mat.customProgramCacheKey = () => `terrain-${normals}-${detail}`;
  return mat;
}
