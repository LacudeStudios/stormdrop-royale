import * as THREE from 'three';
import {
  BloomEffect, BrightnessContrastEffect, type Effect, EffectComposer, EffectPass, HueSaturationEffect,
  RenderPass, SMAAEffect, SMAAPreset, ToneMappingEffect, ToneMappingMode, VignetteEffect,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import type { QualitySettings } from './quality.ts';

/**
 * Post-processing for medium/high quality:
 *   scene (HDR) -> ambient occlusion (N8AO) -> [bloom] + ACES tone mapping + vignette -> SMAA.
 * Low quality skips all of it and renders straight to the screen.
 *
 * N8AO works from the main pass's depth buffer, so alpha-tested foliage gets
 * correct occlusion without a second scene render.
 */
export class PostFX {
  private readonly composer: EffectComposer;
  private readonly ao: N8AOPostPass;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, q: QualitySettings) {
    // Tone mapping happens in the effect pass instead.
    renderer.toneMapping = THREE.NoToneMapping;
    this.composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType });
    this.composer.addPass(new RenderPass(scene, camera));

    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    this.ao = new N8AOPostPass(scene, camera, size.x, size.y);
    Object.assign(this.ao.configuration, {
      aoRadius: 1.2,
      distanceFalloff: 0.5,
      intensity: 1.6,
      aoSamples: q.level === 'high' ? 16 : 8,
      denoiseSamples: q.level === 'high' ? 8 : 4,
      denoiseRadius: 10,
      halfRes: q.level !== 'high',
      gammaCorrection: false,
      color: new THREE.Color(0x0a0d12),
    });
    this.composer.addPass(this.ao);

    const grade: Effect[] = [
      // AgX rolls highlights off to white instead of shifting hue (ACES turns bright skies
      // and skin orange); a touch of contrast and saturation restores punch after it.
      new ToneMappingEffect({ mode: ToneMappingMode.AGX }),
      new BrightnessContrastEffect({ contrast: 0.1 }),
      new HueSaturationEffect({ saturation: 0.14 }),
      new VignetteEffect({ offset: 0.32, darkness: 0.42 }),
    ];
    if (q.level === 'high') {
      grade.unshift(new BloomEffect({ luminanceThreshold: 1.1, luminanceSmoothing: 0.25, intensity: 0.35, mipmapBlur: true }));
    }
    this.composer.addPass(new EffectPass(camera, ...grade));
    this.composer.addPass(new EffectPass(camera, new SMAAEffect({ preset: q.level === 'high' ? SMAAPreset.HIGH : SMAAPreset.MEDIUM })));
  }

  setSize(width: number, height: number): void {
    this.composer.setSize(width, height, false);
  }

  render(dt: number): void {
    this.composer.render(dt);
  }

  dispose(): void {
    this.composer.dispose();
  }
}
