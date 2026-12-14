import * as THREE from 'three';
import { MAP_HALF_SIZE, WATER_LEVEL, type GameMap } from '@stormdrop/shared';
import type { GameAssets } from '../assets.ts';
import type { QualitySettings } from '../quality.ts';
import { patchTriplanar, shaderTime } from './shaderPatches.ts';

/**
 * The rocks' AO was baked into vertex colours and averages only ~0.2 (it also
 * counts the ground the rock sits in), which renders boulders near-black. Remap
 * it to a gentle 0.45..1 range; screen-space AO adds contact darkening on top.
 */
function liftBakedAo(geo: THREE.BufferGeometry): void {
  const c = geo.getAttribute('color') as THREE.BufferAttribute | undefined;
  if (!c || geo.userData.aoLifted) return;
  const out = new Float32Array(c.count * 3);
  for (let i = 0; i < c.count; i++) {
    const v = 0.45 + 0.55 * Math.sqrt(Math.min(1, c.getX(i)));
    out[i * 3] = out[i * 3 + 1] = out[i * 3 + 2] = v;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(out, 3));
  geo.userData.aoLifted = true;
}

/** Boulders: three Blender-sculpted variants with baked AO, textured triplanar in world space. */
export function buildRocks(map: GameMap, assets: GameAssets, q: QualitySettings): THREE.Object3D[] {
  const names = ['rock_a', 'rock_b', 'rock_c'];
  const rock = assets.surfaces.rock;
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 });
  if (rock) patchTriplanar(mat, rock.map, 3);
  const buckets: number[][] = names.map(() => []);
  map.rocks.forEach((_, i) => buckets[i % 3].push(i));
  const out: THREE.Object3D[] = [];
  const m = new THREE.Matrix4();
  const e = new THREE.Euler();
  const qn = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();
  names.forEach((name, vi) => {
    const part = assets.models.get(name)?.[0];
    if (!part) return;
    const ids = buckets[vi];
    liftBakedAo(part.geometry);
    const mesh = new THREE.InstancedMesh(part.geometry, mat, ids.length);
    ids.forEach((ri, k) => {
      const r = map.rocks[ri];
      qn.setFromEuler(e.set(0.08 * Math.sin(ri), r.rotY, 0.06 * Math.cos(ri * 3)));
      // Model footprint is ~1.9 x 1.7 m; scale so it sits on (not past) the collider.
      m.compose(p.set(r.x, r.y, r.z), qn, s.set(r.scale * 0.8, r.scale * 0.85, r.scale * 0.8));
      mesh.setMatrixAt(k, m);
    });
    mesh.castShadow = q.shadows;
    mesh.receiveShadow = q.shadows;
    mesh.computeBoundingSphere();
    mesh.name = `rocks:${name}`;
    out.push(mesh);
  });
  return out;
}

/** Sea: one large plane with a scrolling normal map; reflections come from the sky environment. */
/**
 * Sea water: one big plane with
 *  - depth-based colour and opacity (turquoise shallows, dark blue deep water) and
 *    animated foam along the shore, from a depth map baked from the terrain once;
 *  - two scrolling normal layers and Fresnel reflections of the sky panorama
 *    (sharper than the scene's small HDR environment, so clouds reflect).
 */
export function buildWater(map: GameMap, assets: GameAssets): { mesh: THREE.Mesh; update: (dt: number) => void } {
  const geo = new THREE.PlaneGeometry(4000, 4000).rotateX(-Math.PI / 2);
  const normal = assets.surfaces.water?.normalMap ?? null;
  if (normal) normal.repeat.set(4000 / 9, 4000 / 9);
  const depthTex = bakeWaterDepth(map);
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.04,
    metalness: 0.0,
    normalMap: normal,
    normalScale: new THREE.Vector2(0.3, 0.3),
    transparent: true,
    envMap: assets.sky.reflection,
    envMapIntensity: 0.9,
  });
  const extent = DEPTH_EXTENT;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = shaderTime;
    shader.uniforms.tDepth = { value: depthTex };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWaterPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWaterPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', /* glsl */ `#include <common>
        uniform float uTime;
        uniform sampler2D tDepth;
        varying vec3 vWaterPos;`)
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
        vec2 dUv = vWaterPos.xz / ${(extent * 2).toFixed(1)} + 0.5;
        float wDepth = (dUv.x < 0.0 || dUv.x > 1.0 || dUv.y < 0.0 || dUv.y > 1.0) ? 30.0 : texture2D(tDepth, dUv).r * 30.0;
        vec3 shallow = vec3(0.10, 0.36, 0.33);
        vec3 deep = vec3(0.006, 0.045, 0.075);
        diffuseColor.rgb = mix(shallow, deep, smoothstep(0.0, 7.0, wDepth));
        diffuseColor.a = mix(0.25, 0.94, smoothstep(0.0, 2.5, wDepth));
        // Foam: a band along the shore that breaks up and drifts.
        float foamN = ${normal ? 'texture2D(normalMap, vWaterPos.xz * 0.11 + vec2(uTime * 0.02, -uTime * 0.015)).b' : '0.5'};
        float band = 1.0 - smoothstep(0.0, 0.7, wDepth);
        float pulse = 0.5 + 0.5 * sin(wDepth * 9.0 - uTime * 1.6);
        float foam = smoothstep(0.55, 0.9, foamN * 0.6 + band * 0.5 + pulse * band * 0.35) * band;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.85, 0.9, 0.9), foam);
        diffuseColor.a = max(diffuseColor.a, foam * 0.9);`)
      .replace('vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;', /* glsl */ `
        vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
        vec3 mapN2 = texture2D( normalMap, vNormalMapUv * 0.37 + vec2(uTime * -0.006, uTime * 0.004) ).xyz * 2.0 - 1.0;
        mapN = normalize(vec3(mapN.xy + mapN2.xy, mapN.z * mapN2.z));`);
  };
  mat.customProgramCacheKey = () => 'water2';
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'water';
  mesh.renderOrder = 1;
  return {
    mesh,
    update: (dt) => {
      if (normal) normal.offset.x = (normal.offset.x + dt * 0.012) % 1;
    },
  };
}

/** Half-size of the baked depth map (m). Beyond it the sea is treated as deep. */
const DEPTH_EXTENT = 560;

/** Water depth below sea level, 0..30 m mapped to 0..1, sampled from the shared terrain. */
function bakeWaterDepth(map: GameMap): THREE.DataTexture {
  const N = 384;
  const data = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++) {
    const z = ((j + 0.5) / N - 0.5) * DEPTH_EXTENT * 2;
    for (let i = 0; i < N; i++) {
      const x = ((i + 0.5) / N - 0.5) * DEPTH_EXTENT * 2;
      const inside = Math.abs(x) < MAP_HALF_SIZE && Math.abs(z) < MAP_HALF_SIZE;
      const d = inside ? WATER_LEVEL - map.terrain.heightAt(x, z) : 30;
      const v = Math.round(Math.min(1, Math.max(0, d / 30)) * 255);
      const k = (j * N + i) * 4;
      data[k] = data[k + 1] = data[k + 2] = v;
      data[k + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Sky dome showing the Blender-rendered panorama. The image is already tone
 * mapped, so the shader outputs it as-is (no lighting, fog or tone mapping).
 * Mapping matches tools/blender/sky.py: u = 0.5 - atan2(-z, x) / 2pi, v = 0.5 + asin(y) / pi.
 */
export function buildSkyDome(assets: GameAssets, q: QualitySettings): THREE.Mesh {
  const tex = assets.sky.background;
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  const radius = q.cameraFar * 0.9;
  const geo = new THREE.SphereGeometry(radius, 48, 24);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
    uniforms: { tSky: { value: tex }, horizon: { value: assets.sky.horizon.clone() }, gain: { value: 0.85 } },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_Position = p.xyww;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tSky;
      uniform vec3 horizon;
      uniform float gain;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float u = 0.5 - atan(-d.z, d.x) / 6.28318530718;
        float el = asin(clamp(d.y, -1.0, 1.0));
        float v = 0.5 + max(el, 0.004) / 3.14159265359;
        // The panorama is stored display-referred (sRGB); bring it back to linear light so it
        // goes through the same tone mapping as the rest of the scene (renderer or post chain).
        vec3 c = pow(texture2D(tSky, vec2(u, v)).rgb, vec3(2.2)) * gain;
        // Below the horizon only distant haze is ever visible past the sea.
        c = mix(c, horizon, smoothstep(0.02, -0.06, d.y));
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'sky';
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  return mesh;
}
