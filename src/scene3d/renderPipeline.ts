import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';
import type { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { LightingMoodId } from './arenaLayoutMath';

/**
 * Cinematic, physically-plausible post-processing chain for the arena viewer.
 *
 *   Scene (HDR, MSAA) -> GTAO ambient occlusion (reusing the scene depth buffer, no extra geometry
 *   pass) -> bloom on emissives/highlights -> AgX filmic tone mapping -> lens & grade pass
 *   (subtle vignette, lateral chromatic aberration, split-tone grade, film grain/dither) -> FXAA
 *   on the performance tier.
 */

export type RenderQualityId = 'cinematic' | 'balanced' | 'performance';

export const RENDER_QUALITY_OPTIONS: Array<{ id: RenderQualityId; label: string; hint: string }> = [
  { id: 'cinematic', label: 'Cinematic', hint: 'MSAA, full-res ambient occlusion, bloom, 4K shadows' },
  { id: 'balanced', label: 'Balanced', hint: 'MSAA, half-res ambient occlusion, bloom' },
  { id: 'performance', label: 'Fast', hint: 'FXAA + bloom only, 1x pixel ratio' },
];

interface QualitySettings {
  samples: number;
  maxPixelRatio: number;
  ao: 'full' | 'half' | 'off';
  fxaa: boolean;
  shadowMapSize: number;
}

const QUALITY: Record<RenderQualityId, QualitySettings> = {
  cinematic: { samples: 4, maxPixelRatio: 2, ao: 'full', fxaa: false, shadowMapSize: 4096 },
  balanced: { samples: 4, maxPixelRatio: 1.5, ao: 'half', fxaa: false, shadowMapSize: 2048 },
  performance: { samples: 0, maxPixelRatio: 1, ao: 'off', fxaa: true, shadowMapSize: 2048 },
};

interface MoodGrade {
  bloomStrength: number;
  bloomRadius: number;
  bloomThreshold: number;
  aoIntensity: number;
  saturation: number;
  contrast: number;
  lift: [number, number, number];
  gain: [number, number, number];
  vignette: number;
  grain: number;
}

const MOOD_GRADE: Record<LightingMoodId, MoodGrade> = {
  'night-keynote': {
    bloomStrength: 0.42,
    bloomRadius: 0.42,
    bloomThreshold: 1.25,
    aoIntensity: 1.0,
    saturation: 1.12,
    contrast: 1.08,
    lift: [0.0, 0.006, 0.016],
    gain: [1.0, 0.99, 0.97],
    vignette: 0.36,
    grain: 0.022,
  },
  'golden-hour': {
    bloomStrength: 0.2,
    bloomRadius: 0.3,
    bloomThreshold: 5.0,
    aoIntensity: 1.0,
    saturation: 1.1,
    contrast: 1.07,
    lift: [0.012, 0.006, 0.0],
    gain: [1.04, 1.0, 0.94],
    vignette: 0.3,
    grain: 0.018,
  },
  daylight: {
    bloomStrength: 0.14,
    bloomRadius: 0.3,
    bloomThreshold: 6.0,
    aoIntensity: 0.95,
    saturation: 1.08,
    contrast: 1.06,
    lift: [0.0, 0.002, 0.006],
    gain: [1.0, 1.0, 0.99],
    vignette: 0.22,
    grain: 0.014,
  },
};

const LensGradeShader = {
  name: 'LensGradeShader',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    resolution: { value: new THREE.Vector2(1, 1) },
    saturation: { value: 1.0 },
    contrast: { value: 1.0 },
    lift: { value: new THREE.Vector3() },
    gain: { value: new THREE.Vector3(1, 1, 1) },
    vignette: { value: 0.3 },
    grain: { value: 0.02 },
    aberration: { value: 0.0016 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 resolution;
    uniform float saturation;
    uniform float contrast;
    uniform vec3 lift;
    uniform vec3 gain;
    uniform float vignette;
    uniform float grain;
    uniform float aberration;
    varying vec2 vUv;

    float hash12( vec2 p ) {
      vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
      p3 += dot( p3, p3.yzx + 33.33 );
      return fract( ( p3.x + p3.y ) * p3.z );
    }

    void main() {
      vec2 c = vUv - 0.5;
      float r2 = dot( c, c );
      // Lateral chromatic aberration grows toward the frame edge like a real lens
      vec2 shift = c * r2 * aberration * 4.0;
      vec3 col;
      col.r = texture2D( tDiffuse, vUv - shift ).r;
      col.g = texture2D( tDiffuse, vUv ).g;
      col.b = texture2D( tDiffuse, vUv + shift ).b;

      // Display-space grade: saturation, contrast pivot at mid-grey, lift/gain split toning
      float luma = dot( col, vec3( 0.2126, 0.7152, 0.0722 ) );
      col = mix( vec3( luma ), col, saturation );
      col = ( col - 0.5 ) * contrast + 0.5;
      col = col * gain + lift * ( 1.0 - col );

      // Optical vignette (cos^4-like falloff)
      float aspect = resolution.x / max( resolution.y, 1.0 );
      vec2 vc = c * vec2( aspect, 1.0 ) / max( aspect, 1.0 );
      float v = 1.0 - vignette * smoothstep( 0.05, 0.62, dot( vc, vc ) * 2.2 );
      col *= v;

      // Film grain doubling as dither against banding in sky gradients
      float n = hash12( vUv * resolution ) + hash12( vUv * resolution + 17.31 ) - 1.0;
      col += n * grain * ( 1.0 - 0.65 * luma );

      gl_FragColor = vec4( clamp( col, 0.0, 1.0 ), 1.0 );
    }`,
};

/**
 * GTAO variant that samples the main scene depth buffer instead of re-rendering the whole scene
 * into its own normal/depth G-buffer (normals are reconstructed from depth). Halves the geometry
 * cost for the 3,000-person crowd.
 */
class SceneDepthGTAOPass extends GTAOPass {
  render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime = 0,
    maskActive = false
  ) {
    const depth = readBuffer.depthTexture;
    if (depth) {
      this.gtaoMaterial.uniforms.tDepth.value = depth;
      this.pdMaterial.uniforms.tDepth.value = depth;
    }
    super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
  }
}

export interface RenderPipeline {
  readonly quality: RenderQualityId;
  render: () => void;
  setSize: (width: number, height: number) => void;
  setQuality: (quality: RenderQualityId) => void;
  setMood: (mood: LightingMoodId) => void;
  /** Recommended shadow map resolution for the active tier. */
  shadowMapSize: () => number;
  dispose: () => void;
}

export function detectDefaultQuality(): RenderQualityId {
  if (typeof navigator === 'undefined') return 'balanced';
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  const cores = navigator.hardwareConcurrency || 4;
  if (mobile) return 'performance';
  if (cores <= 4) return 'balanced';
  return 'cinematic';
}

export function createRenderPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  initialQuality: RenderQualityId,
  initialMood: LightingMoodId
): RenderPipeline {
  let quality = initialQuality;
  let mood = initialMood;
  let width = Math.max(1, renderer.domElement.clientWidth || 1);
  let height = Math.max(1, renderer.domElement.clientHeight || 1);

  const makeTarget = (samples: number) => {
    const depthTexture = new THREE.DepthTexture(1, 1);
    depthTexture.type = THREE.UnsignedIntType;
    return new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples,
      depthTexture,
      depthBuffer: true,
    });
  };

  const composer = new EffectComposer(renderer, makeTarget(QUALITY[quality].samples));

  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  const firstDepth = composer.renderTarget1.depthTexture ?? undefined;
  const gtaoPass = new SceneDepthGTAOPass(scene, camera, 1, 1, { depthTexture: firstDepth });
  gtaoPass.updateGtaoMaterial({
    radius: 0.85,
    distanceExponent: 1.6,
    thickness: 1.4,
    scale: 1.15,
    distanceFallOff: 1.0,
    samples: 16,
    screenSpaceRadius: false,
  });
  gtaoPass.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
  composer.addPass(gtaoPass);

  const bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.5, 0.5, 1.0);
  composer.addPass(bloomPass);

  const outputPass = new OutputPass();
  composer.addPass(outputPass);

  const gradePass = new ShaderPass(LensGradeShader);
  composer.addPass(gradePass);

  const fxaaPass = new FXAAPass();
  composer.addPass(fxaaPass);

  const applySize = () => {
    const settings = QUALITY[quality];
    const pr = Math.min(window.devicePixelRatio || 1, settings.maxPixelRatio);
    renderer.setPixelRatio(pr);
    renderer.setSize(width, height, false);
    composer.setPixelRatio(pr);
    composer.setSize(width, height);
    const pw = Math.max(1, Math.floor(width * pr));
    const ph = Math.max(1, Math.floor(height * pr));
    if (settings.ao === 'half') gtaoPass.setSize(Math.ceil(pw / 2), Math.ceil(ph / 2));
    (gradePass.uniforms.resolution.value as THREE.Vector2).set(pw, ph);
  };

  const applyQuality = () => {
    const settings = QUALITY[quality];
    for (const rt of [composer.renderTarget1, composer.renderTarget2]) {
      if (rt.samples !== settings.samples) {
        rt.samples = settings.samples;
        rt.dispose();
      }
    }
    gtaoPass.enabled = settings.ao !== 'off';
    gtaoPass.updateGtaoMaterial({ samples: settings.ao === 'full' ? 16 : 8 });
    fxaaPass.enabled = settings.fxaa;
    applySize();
  };

  const applyMood = () => {
    const g = MOOD_GRADE[mood];
    bloomPass.strength = g.bloomStrength;
    bloomPass.radius = g.bloomRadius;
    bloomPass.threshold = g.bloomThreshold;
    gtaoPass.blendIntensity = g.aoIntensity;
    const u = gradePass.uniforms;
    u.saturation.value = g.saturation;
    u.contrast.value = g.contrast;
    (u.lift.value as THREE.Vector3).set(...g.lift);
    (u.gain.value as THREE.Vector3).set(...g.gain);
    u.vignette.value = g.vignette;
    u.grain.value = g.grain;
  };

  renderer.toneMapping = THREE.AgXToneMapping;
  applyQuality();
  applyMood();

  return {
    get quality() {
      return quality;
    },
    render: () => {
      composer.render();
    },
    setSize: (w, h) => {
      width = Math.max(1, w);
      height = Math.max(1, h);
      applySize();
    },
    setQuality: (q) => {
      if (q === quality) return;
      quality = q;
      applyQuality();
    },
    setMood: (m) => {
      mood = m;
      applyMood();
    },
    shadowMapSize: () => QUALITY[quality].shadowMapSize,
    dispose: () => {
      composer.passes.forEach((p) => {
        (p as unknown as { dispose?: () => void }).dispose?.();
        (p as unknown as { fsQuad?: FullScreenQuad }).fsQuad?.dispose();
      });
      composer.renderTarget1.depthTexture?.dispose();
      composer.renderTarget2.depthTexture?.dispose();
      composer.dispose();
    },
  };
}
