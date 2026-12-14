import * as THREE from 'three';
import { translucencyGLSL } from './atmosphere.ts';

/** Shared uniform for animated materials (wind, water). Advance with `tickShaders`. */
export const shaderTime = { value: 0 };

export function tickShaders(dt: number): void {
  shaderTime.value += dt;
}

/**
 * Tangent frame from screen-space derivatives of an arbitrary UV (three's own
 * getTangentFrame is only compiled in when a material has a normalMap).
 */
export const TANGENT_FRAME_GLSL = /* glsl */ `
mat3 sdTangentFrame(vec3 eye_pos, vec3 surf_norm, vec2 uv) {
  vec3 q0 = dFdx(eye_pos.xyz);
  vec3 q1 = dFdy(eye_pos.xyz);
  vec2 st0 = dFdx(uv.st);
  vec2 st1 = dFdy(uv.st);
  vec3 N = surf_norm;
  vec3 q1perp = cross(q1, N);
  vec3 q0perp = cross(N, q0);
  vec3 T = q1perp * st0.x + q0perp * st1.x;
  vec3 B = q1perp * st0.y + q0perp * st1.y;
  float det = max(dot(T, T), dot(B, B));
  float scale = (det == 0.0) ? 0.0 : inversesqrt(det);
  return mat3(T * scale, B * scale, N);
}
`;

/**
 * Foliage: keep the authored (outward) normals on both sides of double-sided
 * cards instead of flipping them for back faces, and sway in the wind.
 */
export function patchFoliage(material: THREE.MeshStandardMaterial, sway: number): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = shaderTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
        {
          vec4 wp = modelMatrix * vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            wp = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
            vec3 origin = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          #else
            vec3 origin = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          #endif
          float h = max(0.0, wp.y - origin.y);
          float phase = origin.x * 0.21 + origin.z * 0.17;
          float w = sin(uTime * 1.3 + phase) * 0.6 + sin(uTime * 2.9 + phase * 1.7 + wp.x * 0.4) * 0.4;
          transformed.x += w * ${sway.toFixed(4)} * h;
          transformed.z += w * ${(sway * 0.6).toFixed(4)} * h;
        }`);
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      '#include <normal_fragment_begin>\n#ifdef DOUBLE_SIDED\n  normal *= faceDirection;\n  nonPerturbedNormal *= faceDirection;\n#endif',
    ).replace('#include <opaque_fragment>', `${translucencyGLSL(0.55)}\n#include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => `foliage-${sway}`;
}

/**
 * World-space triplanar albedo for objects without good UVs (boulders).
 * Multiplies the material colour by the texture.
 */
export function patchTriplanar(material: THREE.MeshStandardMaterial, texture: THREE.Texture, tile: number): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.tTri = { value: texture };
    shader.uniforms.uTriScale = { value: 1 / tile };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTriPos;\nvarying vec3 vTriNormal;')
      .replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
        #ifdef USE_INSTANCING
          mat4 triM = modelMatrix * instanceMatrix;
        #else
          mat4 triM = modelMatrix;
        #endif
        vTriPos = (triM * vec4(transformed, 1.0)).xyz;
        vTriNormal = normalize(mat3(triM) * objectNormal);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tTri;\nuniform float uTriScale;\nvarying vec3 vTriPos;\nvarying vec3 vTriNormal;')
      .replace('#include <map_fragment>', /* glsl */ `
        {
          vec3 bw = pow(abs(normalize(vTriNormal)), vec3(4.0));
          bw /= (bw.x + bw.y + bw.z);
          vec3 p = vTriPos * uTriScale;
          vec3 c = texture2D(tTri, p.zy).rgb * bw.x + texture2D(tTri, p.xz).rgb * bw.y + texture2D(tTri, p.xy).rgb * bw.z;
          diffuseColor.rgb *= c;
        }`);
  };
  material.customProgramCacheKey = () => 'triplanar';
}
