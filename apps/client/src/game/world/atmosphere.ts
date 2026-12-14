import * as THREE from 'three';
import { WATER_LEVEL } from '@stormdrop/shared';

/**
 * Scene-wide lighting constants that shader patches bake in (the sun never moves).
 * Set once by `installAtmosphere` before any material compiles.
 */
export const sun = {
  direction: new THREE.Vector3(0, 1, 0),
  color: new THREE.Color(1, 0.95, 0.86),
};

const v3 = (v: THREE.Vector3 | THREE.Color) =>
  v instanceof THREE.Color
    ? `vec3(${v.r.toFixed(4)}, ${v.g.toFixed(4)}, ${v.b.toFixed(4)})`
    : `vec3(${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)})`;

export interface AtmosphereOptions {
  /** Fog optical depth per metre at sea level. */
  density: number;
  /** How fast fog thins with height (1/m): 0.018 -> halves every ~40 m. */
  falloff: number;
}

/**
 * Replaces three's distance fog (for every built-in material) with exponential
 * height fog plus sun in-scattering:
 *  - Fog integrates density exp(-falloff * height) along the view ray (closed form),
 *    so valleys and the sea are hazier than hilltops and looking down from the
 *    summit is clear while the horizon fades: aerial perspective.
 *  - Looking towards the sun, the haze takes on the sun's warm colour.
 *  - The scene's linear Fog(near, far) still forces full fog at the far plane
 *    so the edge of the world is never visible.
 */
export function installAtmosphere(sunDirection: THREE.Vector3, opts: AtmosphereOptions): void {
  sun.direction.copy(sunDirection).normalize();
  const C = THREE.ShaderChunk;

  C.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogWorld;
#endif`;

  C.fog_vertex = /* glsl */ `
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  // World position from the view-space one (works for instanced and skinned meshes alike).
  vFogWorld = cameraPosition + transpose( mat3( viewMatrix ) ) * mvPosition.xyz;
#endif`;

  C.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogWorld;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
#endif`;

  C.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  {
    vec3 ray = vFogWorld - cameraPosition;
    float dist = length( ray );
    vec3 dir = ray / max( dist, 1e-4 );
    const float b = ${opts.falloff.toFixed(5)};
    float camH = max( cameraPosition.y - ${WATER_LEVEL.toFixed(1)}, -20.0 );
    float k = dir.y * b;
    float optical = ${opts.density.toExponential(4)} * exp( -b * camH )
      * ( abs( k ) > 1e-5 ? ( 1.0 - exp( -dist * k ) ) / k : dist );
    float fogFactor = 1.0 - exp( -optical );
    #ifdef FOG_EXP2
      fogFactor = max( fogFactor, 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth ) );
    #else
      fogFactor = max( fogFactor, smoothstep( fogNear, fogFar, vFogDepth ) );
    #endif
    float toSun = pow( max( dot( dir, ${v3(sun.direction)} ), 0.0 ), 6.0 );
    vec3 haze = mix( fogColor, fogColor * ${v3(sun.color)} * 1.6, toSun );
    gl_FragColor.rgb = mix( gl_FragColor.rgb, haze, clamp( fogFactor, 0.0, 1.0 ) );
  }
#endif`;
}

/**
 * GLSL for light passing through thin foliage (leaves, grass blades): when the
 * camera looks towards the sun through a leaf, the leaf glows with its own
 * colour. Insert into a MeshStandardMaterial fragment shader before
 * `#include <opaque_fragment>`; uses `normal`, `vViewPosition`, `diffuseColor`.
 */
export function translucencyGLSL(strength: number): string {
  return /* glsl */ `
  {
    vec3 sunV = normalize( ( viewMatrix * vec4( ${v3(sun.direction)}, 0.0 ) ).xyz );
    vec3 toEye = normalize( vViewPosition );
    float through = pow( clamp( dot( -toEye, sunV ), 0.0, 1.0 ), 4.0 );
    float wrap = 0.35 + 0.65 * clamp( dot( -normal, sunV ) * 0.5 + 0.5, 0.0, 1.0 );
    outgoingLight += diffuseColor.rgb * ${v3(sun.color)} * ( ${strength.toFixed(3)} * through * wrap );
  }`;
}
