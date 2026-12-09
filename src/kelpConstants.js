import * as THREE from 'three';
import { SEABED_SCAN_URIS } from './seabedTextures.js';

// =========================================================================
// SUNLIT KELP FOREST — V20 SHARED DAY SKY, OPEN OCEAN & SEAGRASS TURF
// =========================================================================

export const SURFACE_Y = 12.2;
export const DEFAULT_EXPOSURE = 1.06;

export const SUN_DIRECTION = new THREE.Vector3(0.06, 0.94, -0.34).normalize();

export const WATER_FOG_COLOR    = new THREE.Color('#2c8280');
export const WATER_DEEP_COLOR   = new THREE.Color('#104046');
export const WATER_ZENITH_COLOR = new THREE.Color('#66c0ba');

export const BEER_LAMBERT_SIGMA = new THREE.Vector3(0.095, 0.030, 0.028);

export const KELP_UNIFORMS = {
  uTime:         { value: 0.0 },
  uSunDir:       { value: SUN_DIRECTION.clone() },
  uFogColor:     { value: WATER_FOG_COLOR.clone() },
  uDeepColor:    { value: WATER_DEEP_COLOR.clone() },
  uZenithColor:  { value: WATER_ZENITH_COLOR.clone() },
  uSigma:        { value: BEER_LAMBERT_SIGMA.clone() },
  uCurrentStr:   { value: 1.0 },
  uSunIntensity: { value: 1.0 },
  uCausticStr:   { value: 1.0 },
};

export function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

export function createRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function getCorridorCenterX(z) {
  return Math.sin(z * 0.055 + 0.35) * 0.75 + Math.cos(z * 0.028) * 0.25;
}

// Deterministic CPU mirror of GLSL evalSeagrassPatchMask(xz) so 3D grass spawns ONLY on green turf patches!
function jsHash2(x, z) {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}
function jsNoise2(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3.0 - 2.0 * fx);
  const uz = fz * fz * (3.0 - 2.0 * fz);
  const a = jsHash2(ix, iz);
  const b = jsHash2(ix + 1, iz);
  const c = jsHash2(ix, iz + 1);
  const d = jsHash2(ix + 1, iz + 1);
  return (a + (b - a) * ux) + ((c - a) + (a - b - c + d) * ux) * uz;
}

export function getSeagrassPatchMask(x, z) {
  const cx = getCorridorCenterX(z);
  const distFromPath = Math.abs(x - cx);
  const n1 = jsNoise2(x * 0.34 + 3.1, z * 0.34 + 1.7);
  const n2 = jsNoise2(x * 0.82 - 2.4, z * 0.82 + 4.3);
  const patchN = n1 * 0.65 + n2 * 0.35;
  const flankBias = smoothstep(1.25, 3.8, distFromPath);
  const edgePatch = smoothstep(0.56, 0.76, patchN) * smoothstep(0.55, 1.8, distFromPath);
  return clamp(Math.max(flankBias * smoothstep(0.30, 0.56, patchN), edgePatch), 0.0, 1.0);
}

export function getSeabedY(x, z) {
  const cx = getCorridorCenterX(z);
  const dx = Math.abs(x - cx);
  const bankLift = smoothstep(2.6, 12.0, dx) * 0.85;
  const broad = Math.sin(x * 0.14 + z * 0.11) * 0.15
              + Math.cos(x * 0.22 - z * 0.15) * 0.10;
  const ripples = Math.sin(z * 2.2 + Math.sin(x * 0.5) * 1.4) * 0.032;
  const farLift = smoothstep(-16.0, -52.0, z) * 0.65;
  return bankLift + broad + ripples + farLift;
}

export const UNDERWATER_GLSL_COMMON = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uFogColor;
  uniform vec3 uDeepColor;
  uniform vec3 uZenithColor;
  uniform vec3 uSigma;
  uniform float uSunIntensity;
  uniform float uCausticStr;

  float sgHash2(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }
  float sgNoise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(sgHash2(i), sgHash2(i + vec2(1.0, 0.0)), u.x),
      mix(sgHash2(i + vec2(0.0, 1.0)), sgHash2(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float skyCloudFbm(vec2 p) {
    float v = 0.0;
    float a = 0.52;
    const mat2 m = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      v += a * sgNoise2(p);
      p = m * p * 2.04 + vec2(1.73, -2.27);
      a *= 0.48;
    }
    return v;
  }

  // Unified 360-degree sunlit coastal open-ocean day sky:
  // Shared 1:1 by the above-water sky dome, above-water ocean reflections,
  // and underwater Snell's-window refracted sky!
  vec3 evalCoastalDaySky(vec3 airDir, bool includeSunDisc) {
    vec3 d = normalize(airDir);
    float elev = clamp(d.y, 0.0, 1.0);
    float sunAlign = max(dot(d, uSunDir), 0.0);

    // 1. Vivid clear-day Rayleigh azure zenith -> bright cerulean mid-sky -> crisp sunlit marine horizon
    vec3 zenithCol = vec3(0.035, 0.21, 0.72);
    vec3 midSkyCol = vec3(0.10, 0.42, 0.86);
    vec3 horizCol  = vec3(0.42, 0.72, 0.94);

    float horizBand = pow(1.0 - elev, 5.2);
    vec3 sky = mix(horizCol, midSkyCol, smoothstep(0.0, 0.24, elev));
    sky = mix(sky, zenithCol, smoothstep(0.18, 0.76, elev));
    // Warm golden atmospheric glow near sun azimuth
    sky += vec3(0.14, 0.11, 0.05) * pow(sunAlign, 3.5) * (0.25 + 0.75 * horizBand);

    // 2. Sculptural 3D-lit sunlit trade-wind cumulus + high wispy cirrus clouds
    if (d.y > 0.004) {
      vec2 cloudUv = d.xz / (elev + 0.17) * 0.34 + vec2(uTime * 0.006, -uTime * 0.003);
      float macro = sgNoise2(cloudUv * 0.48 + vec2(1.4, -2.6));
      float f1 = skyCloudFbm(cloudUv * 1.25);
      float f2 = skyCloudFbm(cloudUv * 2.75 + vec2(4.7, -3.2));
      float field = f1 * 0.68 + f2 * 0.32;
      float cumDens = smoothstep(0.45, 0.73, field * (0.70 + 0.48 * macro));

      // 2-tap directional sun self-shadowing along uSunDir.xz for crisp 3D cloud volume
      vec2 sunStep = normalize(uSunDir.xz + vec2(0.01, -0.01)) * 0.095;
      float fSun = skyCloudFbm((cloudUv + sunStep) * 1.25) * 0.68
                 + skyCloudFbm((cloudUv + sunStep) * 2.75 + vec2(4.7, -3.2)) * 0.32;
      float densSun = smoothstep(0.45, 0.73, fSun * (0.70 + 0.48 * macro));
      float litTop = clamp((cumDens - densSun) * 2.8 + 0.56, 0.0, 1.0);

      // Cool azure-slate undersides vs bright sunlit white tops
      vec3 cloudShadow = mix(vec3(0.28, 0.45, 0.68), vec3(0.52, 0.66, 0.82), elev);
      vec3 cloudLit    = vec3(1.12, 1.10, 1.06);
      vec3 cumCol = mix(cloudShadow, cloudLit, smoothstep(0.15, 0.92, litTop));
      // Warm silver-lining forward scattering near sun
      cumCol += vec3(0.28, 0.24, 0.16) * pow(sunAlign, 5.0) * (1.0 - cumDens * 0.45);

      float horizFade = smoothstep(0.006, 0.085, elev);
      sky = mix(sky, cumCol, cumDens * 0.90 * horizFade);

      // High wispy cirrus streaks
      vec2 cirUv = d.xz / (elev + 0.28) * vec2(0.30, 0.95) + vec2(uTime * 0.003, 0.0);
      float cir = smoothstep(0.58, 0.84, skyCloudFbm(cirUv)) * smoothstep(0.06, 0.26, elev);
      sky = mix(sky, vec3(0.96, 0.98, 1.02), cir * 0.28);
    }

    // 3. Solar disc + warm Mie forward-scattering aureole
    float mieHalo = pow(sunAlign, 8.0) * 0.26 + pow(sunAlign, 40.0) * 0.55;
    sky += vec3(1.00, 0.94, 0.78) * mieHalo;
    if (includeSunDisc) {
      float sunDisc = smoothstep(0.9978, 0.9994, sunAlign) * 3.4;
      sky += vec3(1.25, 1.18, 0.98) * sunDisc;
    }

    // Delicate marine horizon band (keeps sky blue instead of washing out white)
    vec3 mistCol = mix(vec3(0.54, 0.78, 0.95), vec3(0.84, 0.90, 0.92), pow(sunAlign, 3.0) * 0.35);
    sky = mix(sky, mistCol, smoothstep(0.045, 0.0, elev) * 0.24);

    return sky * uSunIntensity;
  }

  // Exact shared seagrass patch mask (identical on seabed floor & CPU grass spawner!)
  float evalSeagrassPatchMask(vec2 xz) {
    float cx = sin(xz.y * 0.055 + 0.35) * 0.75 + cos(xz.y * 0.028) * 0.25;
    float distFromPath = abs(xz.x - cx);
    float n1 = sgNoise2(xz * 0.34 + vec2(3.1, 1.7));
    float n2 = sgNoise2(xz * 0.82 + vec2(-2.4, 4.3));
    float patchN = n1 * 0.65 + n2 * 0.35;
    float flankBias = smoothstep(1.25, 3.8, distFromPath);
    float edgePatch = smoothstep(0.56, 0.76, patchN) * smoothstep(0.55, 1.8, distFromPath);
    return clamp(max(flankBias * smoothstep(0.30, 0.56, patchN), edgePatch), 0.0, 1.0);
  }

  // Meadow-Lake-Threejs 1:1 SHARED GREEN TURF ALBEDO (identical on seabed floor AND 3D grass root h=0!)
  vec3 evalSharedSeagrassTurfAlbedo(vec2 xz) {
    float m1 = sgNoise2(xz * 0.18 + vec2(1.4, 5.2));
    float m2 = sgNoise2(xz * 0.48 + vec2(-3.1, 2.7));
    float mField = m1 * 0.62 + m2 * 0.38;
    vec3 deepMoss  = vec3(0.055, 0.105, 0.045);
    vec3 midOlive  = vec3(0.105, 0.185, 0.068);
    vec3 sunOlive  = vec3(0.175, 0.265, 0.095);
    vec3 col = mix(deepMoss, midOlive, smoothstep(0.20, 0.58, mField));
    col = mix(col, sunOlive, smoothstep(0.56, 0.86, mField) * 0.65);
    return col;
  }

  vec3 getWaterVolumeColor(vec3 rayDir) {
    float elev = clamp(rayDir.y * 0.5 + 0.5, 0.0, 1.0);
    float centerGlow = pow(max(0.0, -rayDir.z), 1.8) * smoothstep(-0.22, 0.52, rayDir.y);
    float sideDepth = smoothstep(0.20, 0.88, abs(rayDir.x));
    vec3 baseCol = mix(uDeepColor, uFogColor, smoothstep(0.18, 0.68, elev));
    baseCol = mix(baseCol, uZenithColor * 1.04, smoothstep(0.56, 0.94, elev) * 0.48 + centerGlow * 0.48);
    baseCol *= (1.0 - sideDepth * 0.30);
    return baseCol * uSunIntensity;
  }

  // Smooth organic domain-warped wave-interference caustics (ZERO sharp corners!)
  float sampleOrganicCaustics(vec3 worldPos, float t) {
    vec2 p = worldPos.xz * 0.58;
    vec2 warp = vec2(
      sin(p.y * 1.35 + t * 0.65) + 0.5 * cos(p.x * 1.85 - t * 0.48),
      cos(p.x * 1.42 - t * 0.58) + 0.5 * sin(p.y * 1.75 + t * 0.52)
    );
    vec2 q1 = p + warp * 0.46 + vec2(t * 0.14, t * 0.09);
    vec2 q2 = p * 1.38 - warp * 0.38 + vec2(-t * 0.11, t * 0.13);

    float w1 = sin(q1.x * 2.1 + sin(q1.y * 1.9)) * cos(q1.y * 2.3 - cos(q1.x * 1.7));
    float w2 = sin(q2.x * 2.4 - cos(q2.y * 2.0)) * cos(q2.y * 2.1 + sin(q2.x * 1.8));
    float ridge1 = pow(clamp(1.0 - abs(w1), 0.0, 1.0), 3.6);
    float ridge2 = pow(clamp(1.0 - abs(w2), 0.0, 1.0), 3.6);
    return (ridge1 * 0.55 + ridge2 * 0.45) * uCausticStr;
  }

  vec3 applyUnderwaterFog(vec3 color, vec3 worldPos, vec3 camPos) {
    vec3 toFrag = worldPos - camPos;
    float dist = length(toFrag);
    vec3 rayDir = toFrag / max(dist, 0.0001);

    // When viewing underwater kelp/seabed from ABOVE the ocean surface, only attenuate
    // along the true submerged path length beneath y = 12.2!
    if (camPos.y >= 12.2) {
      float subFrac = clamp((12.2 - worldPos.y) / max(0.05, camPos.y - worldPos.y), 0.0, 1.0);
      float subDist = dist * subFrac;
      vec3 trans = exp(-uSigma * subDist * 1.35);
      vec3 deepScatter = mix(vec3(0.018, 0.14, 0.19), vec3(0.04, 0.28, 0.30), exp(-subDist * 0.10)) * uSunIntensity;
      float fogAmt = 1.0 - exp(-subDist * 0.11);
      return mix(color * trans, deepScatter, clamp(fogAmt, 0.0, 0.96));
    }

    float dEff = max(0.0, dist - 4.4);
    vec3 trans = exp(-uSigma * dEff * 0.86);
    vec3 scatter = getWaterVolumeColor(rayDir);

    float fogAmt = 1.0 - exp(-dEff * 0.036);
    vec3 attenuated = color * mix(vec3(1.0), trans, 0.76);
    return mix(attenuated, scatter, clamp(fogAmt, 0.0, 0.94));
  }
`;

const _texLoader = new THREE.TextureLoader();

function loadRealScanTex(url, isColor = true) {
  const tex = _texLoader.load(url);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  return tex;
}

export const SEABED_SCANS = {
  sandColor: loadRealScanTex(SEABED_SCAN_URIS.sandColor, true),
  sandNor:   loadRealScanTex(SEABED_SCAN_URIS.sandNor, false),
  sandRough: loadRealScanTex(SEABED_SCAN_URIS.sandRough, false),
  rockColor: loadRealScanTex(SEABED_SCAN_URIS.rockColor, true),
  rockNor:   loadRealScanTex(SEABED_SCAN_URIS.rockNor, false),
  rockRough: loadRealScanTex(SEABED_SCAN_URIS.rockRough, false),
};

export function applySeabedAnisotropy(maxAniso) {
  const a = Math.min(8, Math.max(1, maxAniso || 1));
  Object.values(SEABED_SCANS).forEach((t) => { t.anisotropy = a; });
}
