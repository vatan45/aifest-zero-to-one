import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { LightingMoodId } from './arenaLayoutMath';

/**
 * Physically based sky + image-based lighting for the arena.
 *
 * - Background: three's Preetham `Sky` (Rayleigh/Mie scattering + volumetric-looking cloud layer),
 *   extended here with a night mode (star field, moon, sodium/LED light-pollution glow at the horizon).
 * - Lighting: CC0 Poly Haven HDRIs per mood, prefiltered with PMREM. The HDRI sun is clamped out
 *   so the shadow-casting DirectionalLight remains the only sun (no double-counted key light), and
 *   the HDRI is rotated so its bright sky side matches the scene sun azimuth.
 */

interface MoodSkyConfig {
  hdri: string;
  /** Equirect U coordinate of the HDRI's sun / brightest region (measured offline). */
  hdriSunU: number;
  /** Luminance clamp applied to the HDRI before prefiltering (removes the sun disc spike). */
  clampLuminance: number;
  environmentIntensity: number;
  turbidity: number;
  rayleigh: number;
  mieCoefficient: number;
  mieDirectionalG: number;
  cloudCoverage: number;
  cloudDensity: number;
  skyIntensity: number;
  night: number;
  fogColor: number;
  fogDensity: number;
}

const BASE = import.meta.env.BASE_URL ?? '/';

export const MOOD_SKY: Record<LightingMoodId, MoodSkyConfig> = {
  'golden-hour': {
    hdri: `${BASE}hdri/venice_sunset_1k.hdr`,
    hdriSunU: 0.6,
    clampLuminance: 24,
    environmentIntensity: 0.85,
    turbidity: 4.2,
    rayleigh: 2.2,
    mieCoefficient: 0.0032,
    mieDirectionalG: 0.78,
    cloudCoverage: 0.32,
    cloudDensity: 0.45,
    skyIntensity: 0.34,
    night: 0,
    fogColor: 0xd9b996,
    fogDensity: 0.0013,
  },
  daylight: {
    hdri: `${BASE}hdri/quarry_01_1k.hdr`,
    hdriSunU: 0.6,
    clampLuminance: 30,
    environmentIntensity: 0.95,
    turbidity: 3.2,
    rayleigh: 1.25,
    mieCoefficient: 0.004,
    mieDirectionalG: 0.82,
    cloudCoverage: 0.38,
    cloudDensity: 0.5,
    skyIntensity: 0.5,
    night: 0,
    fogColor: 0xc9d8e6,
    fogDensity: 0.0011,
  },
  'night-keynote': {
    hdri: `${BASE}hdri/moonless_golf_1k.hdr`,
    hdriSunU: 0.28,
    clampLuminance: 6,
    environmentIntensity: 0.55,
    turbidity: 2,
    rayleigh: 0.6,
    mieCoefficient: 0.003,
    mieDirectionalG: 0.8,
    cloudCoverage: 0.0,
    cloudDensity: 0.3,
    skyIntensity: 1.0,
    night: 1,
    fogColor: 0x0c1422,
    fogDensity: 0.0016,
  },
};

export interface SkyEnvironmentController {
  sky: THREE.Mesh;
  /** Sets sky, fog and (asynchronously) the matching HDRI environment for the mood. */
  applyMood: (moodId: LightingMoodId, sunDirection: THREE.Vector3) => void;
  dispose: () => void;
}

const NIGHT_SKY_PATCH = /* glsl */ `
	uniform float skyIntensity;
	uniform float nightAmount;
	uniform vec3 moonDirection;
	uniform vec3 horizonGlowColor;

	float starHash( vec3 p ) {
		p = fract( p * vec3( 0.1031, 0.1030, 0.0973 ) );
		p += dot( p, p.yxz + 33.33 );
		return fract( ( p.x + p.y ) * p.z );
	}
`;

const NIGHT_SKY_COMPOSITE = /* glsl */ `
	if ( nightAmount > 0.0 ) {
		float up = max( direction.y, 0.0 );
		vec3 nightSky = mix( vec3( 0.0016, 0.0028, 0.0068 ), vec3( 0.0003, 0.0006, 0.0018 ), smoothstep( 0.0, 0.55, up ) );
		// campus / city light pollution hugging the horizon
		nightSky += horizonGlowColor * exp( -up * 10.0 ) * 0.9;
		// star field (3D cell hash on the view sphere, twinkle-free so on-demand renders stay stable)
		vec3 sd = direction * 420.0;
		vec3 cell = floor( sd );
		vec3 f = fract( sd ) - 0.5;
		float h = starHash( cell );
		float star = step( 0.9962, h ) * smoothstep( 0.36, 0.05, length( f ) );
		float mag = fract( h * 197.31 );
		nightSky += mix( vec3( 1.0, 0.86, 0.72 ), vec3( 0.75, 0.85, 1.0 ), mag ) * star * ( 0.02 + 0.22 * mag * mag ) * smoothstep( 0.03, 0.3, up );
		// moon disc + atmospheric halo
		float md = dot( direction, normalize( moonDirection ) );
		nightSky += vec3( 0.95, 0.95, 1.0 ) * smoothstep( 0.99988, 0.99993, md ) * 3.5;
		nightSky += vec3( 0.32, 0.38, 0.5 ) * pow( max( md, 0.0 ), 900.0 ) * 0.18;
		nightSky += vec3( 0.12, 0.16, 0.24 ) * pow( max( md, 0.0 ), 40.0 ) * 0.012;
		texColor = mix( texColor, nightSky, nightAmount );
	}
	gl_FragColor = vec4( min( texColor * skyIntensity, vec3( 8.0 ) ), 1.0 );
`;

function createExtendedSky(): Sky {
  const sky = new Sky();
  const mat = sky.material as THREE.ShaderMaterial;
  mat.uniforms.skyIntensity = { value: 1 };
  mat.uniforms.nightAmount = { value: 0 };
  mat.uniforms.moonDirection = { value: new THREE.Vector3(-0.5, 0.6, 0.4) };
  mat.uniforms.horizonGlowColor = { value: new THREE.Color(0.016, 0.012, 0.009) };
  mat.fragmentShader = mat.fragmentShader
    .replace('uniform float time;', `uniform float time;\n${NIGHT_SKY_PATCH}`)
    // The stock disc term skips the 0.04 sky exposure (~60k radiance); bring it in line with the
    // scene's photometric scale so it blooms like a real sun instead of flooding the frame
    .replace(
      'vec3 sundiscColor = ( 760.0 * sundisc ) * min( vSunE * Fex, 80.0 );',
      'vec3 sundiscColor = ( 760.0 * sundisc ) * min( vSunE * Fex, 80.0 ) * 0.0005;'
    )
    .replace('gl_FragColor = vec4( texColor, 1.0 );', NIGHT_SKY_COMPOSITE);
  mat.needsUpdate = true;
  sky.scale.setScalar(1800);
  sky.name = 'PhysicalSky';
  sky.frustumCulled = false;
  sky.renderOrder = -10;
  sky.userData.excludeFromAO = true;
  return sky;
}

/**
 * Loads an HDRI, clamps the sun spike out of it and prefilters it into a PMREM env map.
 */
async function loadClampedEnvironment(
  renderer: THREE.WebGLRenderer,
  url: string,
  clampLuminance: number
): Promise<THREE.Texture> {
  const loader = new HDRLoader();
  loader.setDataType(THREE.FloatType);
  const hdr = await loader.loadAsync(url);
  const data = hdr.image.data as Float32Array;
  const stride = data.length / (hdr.image.width * hdr.image.height);
  for (let i = 0; i < data.length; i += stride) {
    const lum = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    if (lum > clampLuminance) {
      const k = clampLuminance / lum;
      data[i] *= k;
      data[i + 1] *= k;
      data[i + 2] *= k;
    }
  }
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  hdr.needsUpdate = true;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromEquirectangular(hdr);
  pmrem.dispose();
  hdr.dispose();
  return target.texture;
}

export function createSkyEnvironment(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  onEnvironmentReady: () => void
): SkyEnvironmentController {
  const sky = createExtendedSky();
  scene.add(sky);
  const uniforms = (sky.material as THREE.ShaderMaterial).uniforms;

  const envCache = new Map<LightingMoodId, Promise<THREE.Texture | null>>();
  const loaded: THREE.Texture[] = [];
  let activeMood: LightingMoodId | null = null;
  let disposed = false;

  const ensureEnv = (moodId: LightingMoodId) => {
    let pending = envCache.get(moodId);
    if (!pending) {
      const cfg = MOOD_SKY[moodId];
      pending = loadClampedEnvironment(renderer, cfg.hdri, cfg.clampLuminance)
        .then((tex) => {
          loaded.push(tex);
          return tex;
        })
        .catch(() => null);
      envCache.set(moodId, pending);
    }
    return pending;
  };

  const applyMood = (moodId: LightingMoodId, sunDirection: THREE.Vector3) => {
    activeMood = moodId;
    const cfg = MOOD_SKY[moodId];
    const sunDir = sunDirection.clone().normalize();

    uniforms.turbidity.value = cfg.turbidity;
    uniforms.rayleigh.value = cfg.rayleigh;
    uniforms.mieCoefficient.value = cfg.mieCoefficient;
    uniforms.mieDirectionalG.value = cfg.mieDirectionalG;
    uniforms.cloudCoverage.value = cfg.cloudCoverage;
    uniforms.cloudDensity.value = cfg.cloudDensity;
    uniforms.cloudElevation.value = 0.55;
    uniforms.cloudScale.value = 0.00022;
    uniforms.skyIntensity.value = cfg.skyIntensity;
    uniforms.nightAmount.value = cfg.night;
    if (cfg.night > 0) {
      // Preetham sun below the horizon; the scene "sun" light acts as moonlight
      uniforms.sunPosition.value.set(sunDir.x, -0.18, sunDir.z).normalize();
      uniforms.moonDirection.value.copy(sunDir);
      uniforms.showSunDisc.value = 0;
    } else {
      uniforms.sunPosition.value.copy(sunDir);
      uniforms.showSunDisc.value = 1;
    }

    scene.background = null;
    scene.fog = new THREE.FogExp2(cfg.fogColor, cfg.fogDensity);

    // Align the HDRI's bright sky side with the scene sun azimuth:
    // world azimuth = env azimuth - rotationY  (three applies R^T to lookups)
    const envAzimuth = (cfg.hdriSunU - 0.5) * Math.PI * 2;
    const worldAzimuth = Math.atan2(sunDir.z, sunDir.x);
    scene.environmentRotation.set(0, envAzimuth - worldAzimuth, 0);
    scene.environmentIntensity = cfg.environmentIntensity;

    void ensureEnv(moodId).then((tex) => {
      if (disposed || !tex || activeMood !== moodId) return;
      scene.environment = tex;
      onEnvironmentReady();
    });
  };

  return {
    sky,
    applyMood,
    dispose: () => {
      disposed = true;
      scene.remove(sky);
      sky.geometry.dispose();
      (sky.material as THREE.Material).dispose();
      loaded.forEach((t) => t.dispose());
    },
  };
}
