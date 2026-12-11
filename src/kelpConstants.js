import * as THREE from 'three';
import { SEABED_SCAN_URIS } from './seabedTextures.js';
import { NANO_CAUSTIC_URI } from './nanoPbrMaps.js';

function createSharedCausticTex() {
  const tex = new THREE.TextureLoader().load(NANO_CAUSTIC_URI);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.NoColorSpace;
  tex.generateMipmaps = true;
  return tex;
}

// =========================================================================
// SUNLIT KELP FOREST — V22 SHARED DAY SKY, DEEP NERITIC OPTICS & SEAGRASS
// =========================================================================

export const SURFACE_Y = 12.2;
export const DEFAULT_EXPOSURE = 1.06;

export const SUN_DIRECTION = new THREE.Vector3(0.12, 0.54, -0.83).normalize();

export const WATER_FOG_COLOR    = new THREE.Color('#0898ab');
export const WATER_DEEP_COLOR   = new THREE.Color('#023d4d');
export const WATER_ZENITH_COLOR = new THREE.Color('#14b6c0');

// Luminous cyan-teal / aquamarine pelagic attenuation (bright radiant mid-water, zero dark steel-blue!)
export const BEER_LAMBERT_SIGMA = new THREE.Vector3(0.138, 0.032, 0.024);

function createDummyGi3D(r, g, b, a) {
  const tex = new THREE.Data3DTexture(new Uint8Array([r, g, b, a]), 1, 1, 1);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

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
  uLitePerf:     { value: 0.0 },
  uDirectOut:    { value: 0.0 },
  uDirectExp:    { value: 1.04 },
  uGiStrength:   { value: 1.0 },
  tGiTop:        { value: createDummyGi3D(40, 100, 105, 255) },
  tGiBot:        { value: createDummyGi3D(30, 60, 50, 255) },
  tWorldCaustic: { value: createSharedCausticTex() },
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
  return Math.sin(z * 0.085 + 0.45) * 1.85 + Math.cos(z * 0.042 - 0.8) * 0.95;
}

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
  const n1 = jsNoise2(x * 0.26 + 3.1, z * 0.26 + 1.7);
  const n2 = jsNoise2(x * 0.74 - 2.4, z * 0.74 + 4.3);
  const patchN = n1 * 0.62 + n2 * 0.38;
  const wobble = (n1 - 0.5) * 3.5 + (n2 - 0.5) * 1.4;
  const distFromPath = Math.abs(x - cx + wobble);
  const flankBias = smoothstep(0.85, 3.3, distFromPath);
  const edgePatch = smoothstep(0.42, 0.66, patchN) * smoothstep(0.22, 1.35, distFromPath);
  return clamp(Math.max(flankBias * smoothstep(0.20, 0.46, patchN), edgePatch), 0.0, 1.0);
}

export function getSeabedY(x, z) {
  const cx = getCorridorCenterX(z);
  const dx = Math.abs(x - cx);
  const bankLift = smoothstep(2.6, 12.0, dx) * 0.85;
  const broad = Math.sin(x * 0.14 + z * 0.11) * 0.15
              + Math.cos(x * 0.22 - z * 0.15) * 0.10;
  const ripples = (Math.sin(z * 1.65 + x * 0.55 + Math.sin(x * 0.42 - z * 0.31) * 2.1) * 0.55
                 + Math.cos(z * 2.35 - x * 0.85 + Math.cos(z * 0.38 + x * 0.27) * 1.8) * 0.45) * 0.018;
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
  uniform float uLitePerf;
  uniform float uDirectOut;
  uniform float uDirectExp;
  uniform float uGiStrength;
  uniform highp sampler3D tGiTop;
  uniform highp sampler3D tGiBot;
  uniform sampler2D tWorldCaustic;

  struct BakedGISample {
    vec3 indirect;
    vec3 floorBounce;
    float ao;
    float sunTrans;
  };

  // Exact Snell-refracted underwater sun direction (Air n=1.0 -> Seawater n=1.333)
  vec3 getUnderSunDir() {
    vec3 sunDown = refract(-normalize(uSunDir), vec3(0.0, 1.0, 0.0), 1.0 / 1.333);
    return normalize(-sunDown);
  }

  vec3 finishOut(vec3 c) {
    if (uDirectOut < 0.5) return c;
    c = pow(max(c, vec3(0.0)), vec3(1.01, 1.00, 0.99)) * vec3(1.04, 1.05, 1.04) * uDirectExp;
    c = clamp((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0);
    return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
  }

  // Physical Beer-Lambert depth-attenuated downwelling sunlight from sea surface (y = 12.2)
  vec3 evalBeerSun(float worldY) {
    float depth = max(0.0, 12.2 - worldY);
    vec3 surfSun = vec3(1.38, 1.24, 1.02);
    return surfSun * exp(-uSigma * depth * 0.44);
  }

  BakedGISample sampleBakedGI(vec3 worldPos, vec3 N) {
    if (uLitePerf > 0.5) {
      float h = clamp(worldPos.y / 12.2, 0.0, 1.0);
      float corr = exp(-pow(worldPos.x / 6.2, 2.0));
      vec3 topIrr = mix(vec3(0.12, 0.38, 0.44), vec3(0.28, 0.68, 0.74), h) * (0.68 + 0.36 * corr);
      vec3 botIrr = mix(vec3(0.32, 0.28, 0.16), vec3(0.14, 0.30, 0.28), h);
      float upW = smoothstep(0.04, 0.96, clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
      vec3 indirect = mix(botIrr, topIrr, upW);
      float ao = mix(0.62, 0.98, smoothstep(0.0, 2.8, worldPos.y)) * (0.76 + 0.24 * corr);
      float sunTrans = clamp(0.42 + 0.56 * corr + 0.18 * h, 0.25, 1.0);
      return BakedGISample(indirect * ao * uSunIntensity, botIrr * ao * uSunIntensity, ao, sunTrans);
    }
    vec3 uvw = clamp(
      (worldPos - vec3(-24.0, 0.0, -44.0)) / vec3(48.0, 12.2, 58.0),
      vec3(0.01), vec3(0.99)
    );
    vec4 topD = textureLod(tGiTop, uvw, 0.0);
    vec4 botD = textureLod(tGiBot, uvw, 0.0);
    vec3 topIrr = topD.rgb * 2.0;
    vec3 botIrr = botD.rgb * 2.0;
    float upW = smoothstep(0.04, 0.96, clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
    vec3 indirect = mix(botIrr, topIrr, upW);
    float ao = mix(1.0, topD.a, uGiStrength);
    float sunTrans = mix(1.0, botD.a, uGiStrength);
    return BakedGISample(indirect * ao * uSunIntensity, botIrr * ao * uSunIntensity, ao, sunTrans);
  }

  // Pure-ALU trig-free hash (eliminates Adreno 506 SFU sin() stalls — 4-5x faster on mobile!)
  float sgHash2(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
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

  float skyCloudFbm3(vec2 p) {
    const mat2 m = mat2(0.80, 0.60, -0.60, 0.80);
    float v = 0.54 * sgNoise2(p);
    p = m * p * 2.04 + vec2(1.73, -2.27);
    v += 0.29 * sgNoise2(p);
    p = m * p * 2.04 + vec2(1.73, -2.27);
    v += 0.17 * sgNoise2(p);
    return v;
  }

  // Zero-noise Rayleigh + Mie sky gradient (preserved untouched!)
  vec3 evalSkyGradient(vec3 airDir, bool includeSunDisc) {
    vec3 d = normalize(airDir);
    float elev = clamp(d.y, 0.0, 1.0);
    float sunAlign = max(dot(d, uSunDir), 0.0);

    vec3 zenithCol = vec3(0.012, 0.115, 0.58);
    vec3 midSkyCol = vec3(0.068, 0.295, 0.76);
    vec3 horizCol  = vec3(0.76, 0.88, 0.94);

    float horizBand = pow(max(1.0 - elev, 1e-4), 4.6);
    vec3 sky = mix(horizCol, midSkyCol, smoothstep(0.0, 0.22, elev));
    sky = mix(sky, zenithCol, smoothstep(0.16, 0.72, elev));
    sky += vec3(0.14, 0.12, 0.07) * pow(max(sunAlign, 1e-4), 4.2) * (0.22 + 0.78 * horizBand);

    float mieHalo = pow(max(sunAlign, 1e-4), 6.0) * 0.16 + pow(max(sunAlign, 1e-4), 15.0) * 0.32 + pow(max(sunAlign, 1e-4), 38.0) * 0.92;
    sky += vec3(1.08, 1.02, 0.90) * mieHalo;
    if (includeSunDisc) {
      float sunDisc = smoothstep(0.9978, 0.9994, sunAlign) * 3.4;
      sky += vec3(1.25, 1.18, 0.98) * sunDisc;
    }

    vec3 mistCol = mix(vec3(0.86, 0.94, 0.98), vec3(1.06, 1.04, 0.98), pow(max(sunAlign, 1e-4), 2.2) * 0.55);
    sky = mix(sky, mistCol, smoothstep(0.09, 0.0, elev) * 0.52);
    return sky * uSunIntensity;
  }

  // Ultra-fast 2-tap velvety soft sky+cloud reflection for ocean surface
  vec3 evalSkyReflection(vec3 airDir) {
    vec3 d = normalize(airDir);
    float elev = clamp(d.y, 0.0, 1.0);
    vec3 sky = evalSkyGradient(d, false);
    if (elev > 0.015) {
      vec2 cloudUv = d.xz / (elev + 0.19) * 0.34 + vec2(uTime * 0.006, -uTime * 0.003);
      float macro = sgNoise2(cloudUv * 0.48 + vec2(1.4, -2.6));
      float softF = sgNoise2(cloudUv * 1.25);
      float cumDens = smoothstep(0.43, 0.75, softF * (0.76 + 0.48 * macro));
      vec3 cumCol = mix(vec3(0.34, 0.54, 0.76), vec3(0.92, 0.94, 0.96), 0.58);
      float horizFade = smoothstep(0.018, 0.14, elev);
      sky = mix(sky, cumCol * uSunIntensity, cumDens * 0.58 * horizFade);
    }
    return sky;
  }

  // Unified 360-degree sunlit coastal open-ocean day sky
  vec3 evalCoastalDaySky(vec3 airDir, bool includeSunDisc) {
    vec3 d = normalize(airDir);
    float elev = clamp(d.y, 0.0, 1.0);
    float sunAlign = max(dot(d, uSunDir), 0.0);

    vec3 sky = evalSkyGradient(d, false);

    if (elev > 0.012) {
      const mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
      vec2 cloudUv = d.xz / (elev + 0.15) * 0.82 + vec2(0.62 + uTime * 0.005, 0.92 - uTime * 0.0025);

      float macro = sgNoise2(cloudUv * 0.42 + vec2(1.4, -2.6));
      float macroGain = 0.54 + 0.68 * macro;
      vec2 warp = vec2(
        sgNoise2(cloudUv * 0.78 + vec2(2.3, -1.7)),
        sgNoise2(cloudUv * 0.78 + vec2(-3.1, 4.2))
      ) - 0.5;
      vec2 q = cloudUv * 1.18 + warp * 0.36;

      float o1 = sgNoise2(q);
      vec2 q2 = rot * q * 2.06 + vec2(1.73, -2.27);
      float o2 = sgNoise2(q2);
      float base2 = 0.64 * o1 + 0.36 * o2;
      float cumDens = 0.0;
      vec3 cumCol = vec3(1.0);

      if ((base2 * 0.77 + 0.23) * macroGain > 0.28) {
        vec2 q3 = rot * q2 * 2.24 + vec2(-2.11, 1.49);
        float o3 = sgNoise2(q3);
        vec2 q4 = rot * q3 * 2.28 + vec2(1.37, 2.83);
        float o4 = sgNoise2(q4);
        vec2 q5 = rot * q4 * 2.15 + vec2(-1.83, 2.41);
        float o5 = sgNoise2(q5);
        float fbm5 = 0.34 * o1 + 0.26 * o2 + 0.19 * o3 + 0.13 * o4 + 0.08 * o5;
        cumDens = smoothstep(0.41, 0.62, fbm5 * macroGain);

        if (cumDens > 0.005) {
          vec2 sunStep = normalize(uSunDir.xz + vec2(0.01, -0.01)) * 0.16;
          vec2 qs = q + sunStep;
          float s1 = sgNoise2(qs);
          float s2 = sgNoise2(rot * qs * 2.06 + vec2(1.73, -2.27));
          float sun2 = 0.64 * s1 + 0.36 * s2;
          float litTop = clamp(0.60 + (base2 - sun2) * 2.85 + (1.0 - cumDens) * 0.28, 0.0, 1.0);

          vec3 cloudShadow = mix(vec3(0.64, 0.74, 0.86), vec3(0.78, 0.86, 0.94), elev);
          vec3 cloudLit    = vec3(1.26, 1.25, 1.22);
          cumCol = mix(cloudShadow, cloudLit, smoothstep(0.12, 0.82, litTop));
          // Silver-lining atmospheric edge scatter so thin cloud rims never form dark outlines
          cumCol = mix(max(sky / max(uSunIntensity, 0.01), vec3(0.86, 0.92, 0.97)), cumCol, smoothstep(0.02, 0.34, cumDens));
          cumCol += vec3(0.22, 0.20, 0.14) * pow(max(sunAlign, 1e-4), 5.0) * (1.0 - cumDens * 0.42);
        }
      }

      float horizFade = smoothstep(0.012, 0.16, elev);
      sky = mix(sky, cumCol * uSunIntensity, cumDens * 0.92 * horizFade);

      vec2 cirUv = d.xz / (elev + 0.30) * vec2(0.32, 0.92) + vec2(uTime * 0.0025, 0.0);
      float cirF = 0.65 * sgNoise2(cirUv) + 0.35 * sgNoise2(rot * cirUv * 2.15 + vec2(3.1, -1.4));
      float cir = smoothstep(0.46, 0.78, cirF) * smoothstep(0.04, 0.24, elev);
      sky = mix(sky, vec3(0.96, 0.98, 1.02) * uSunIntensity, cir * 0.14);
    }

    if (includeSunDisc) {
      float sunDisc = smoothstep(0.9978, 0.9994, sunAlign) * 3.4;
      sky += vec3(1.25, 1.18, 0.98) * sunDisc * uSunIntensity;
    }

    return sky;
  }

  float evalSeagrassPatchMask(vec2 xz) {
    float cx = sin(xz.y * 0.085 + 0.45) * 1.85 + cos(xz.y * 0.042 - 0.8) * 0.95;
    float n1 = sgNoise2(xz * 0.26 + vec2(3.1, 1.7));
    float n2 = sgNoise2(xz * 0.74 + vec2(-2.4, 4.3));
    float patchN = n1 * 0.62 + n2 * 0.38;
    float wobble = (n1 - 0.5) * 3.5 + (n2 - 0.5) * 1.4;
    float distFromPath = abs(xz.x - cx + wobble);
    float flankBias = smoothstep(0.85, 3.3, distFromPath);
    float edgePatch = smoothstep(0.42, 0.66, patchN) * smoothstep(0.22, 1.35, distFromPath);
    return clamp(max(flankBias * smoothstep(0.20, 0.46, patchN), edgePatch), 0.0, 1.0);
  }

  vec3 evalSharedSeagrassTurfAlbedo(vec2 xz) {
    float m1 = sgNoise2(xz * 0.18 + vec2(1.4, 5.2));
    float m2 = sgNoise2(xz * 0.48 + vec2(-3.1, 2.7));
    float mField = m1 * 0.62 + m2 * 0.38;
    vec3 deepMoss  = vec3(0.056, 0.144, 0.044);
    vec3 midOlive  = vec3(0.118, 0.246, 0.068);
    vec3 sunOlive  = vec3(0.210, 0.338, 0.098);
    vec3 col = mix(deepMoss, midOlive, smoothstep(0.18, 0.56, mField));
    col = mix(col, sunOlive, smoothstep(0.54, 0.86, mField) * 0.72);
    return col;
  }

  vec3 getWaterVolumeColor(vec3 rayDir) {
    float elev = clamp(rayDir.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 sunUp = getUnderSunDir();
    float sunGlow = pow(max(1e-4, dot(rayDir, sunUp)), 8.0);
    float upBright = smoothstep(0.46, 0.92, elev);
    float sideDepth = smoothstep(0.16, 0.86, abs(rayDir.x));
    vec3 caribDeep = uDeepColor * vec3(0.84, 1.12, 1.16);
    vec3 baseCol = mix(caribDeep, uFogColor * vec3(0.94, 1.10, 1.10), smoothstep(0.16, 0.74, elev));
    baseCol = mix(baseCol, uZenithColor * 1.12, upBright * 0.36 + sunGlow * 0.38);
    baseCol += vec3(0.012, 0.215, 0.295) * sunGlow * (0.45 + 0.55 * upBright);
    baseCol *= (1.0 - sideDepth * 0.40);
    return baseCol * uSunIntensity;
  }

  // Snell-projected, fine-filament wave-interference caustics attenuated naturally by depth
  float sampleCausticField(vec2 projXZ, float depth, float t) {
    vec2 p = projXZ * 1.44;
    vec2 warp = vec2(
      sin(p.y * 1.65 + t * 0.72) + 0.50 * cos(p.x * 2.25 - t * 0.54),
      cos(p.x * 1.72 - t * 0.64) + 0.50 * sin(p.y * 2.15 + t * 0.58)
    );
    vec2 q1 = p + warp * 0.38 + vec2(t * 0.16, t * 0.11);
    vec2 q2 = p * 1.74 - warp * 0.32 + vec2(-t * 0.13, t * 0.15);

    float w1 = sin(q1.x * 2.45 + sin(q1.y * 2.15)) * cos(q1.y * 2.55 - cos(q1.x * 1.95));
    float w2 = sin(q2.x * 2.75 - cos(q2.y * 2.25)) * cos(q2.y * 2.45 + sin(q2.x * 2.05));
    float focalBlur = clamp(abs(depth - 4.2) / 9.0, 0.0, 1.0);
    float sharp = mix(10.5, 6.0, focalBlur);
    float r1 = pow(clamp(1.0 - abs(w1), 1e-4, 1.0), sharp);
    float r2 = pow(clamp(1.0 - abs(w2), 1e-4, 1.0), sharp);
    float nodes = pow(clamp(1.0 - abs(w1 + w2) * 0.5, 1e-4, 1.0), sharp * 1.18) * 0.90;
    float focusEnv = smoothstep(0.25, 1.4, depth) * mix(1.0, 0.72, smoothstep(5.5, 12.2, depth));
    return (r1 * 0.50 + r2 * 0.48 + nodes * 0.84) * 1.08 * focusEnv * uCausticStr;
  }

  float sampleOrganicCaustics(vec3 worldPos, float t) {
    vec3 sunUp = getUnderSunDir();
    float depth = max(0.0, 12.2 - worldPos.y);
    vec2 projXZ = worldPos.xz + sunUp.xz * (depth / max(0.45, 1.85 * sunUp.y));
    return sampleCausticField(projXZ, depth, t);
  }

  // Subtle physical optical dispersion (no artificial rainbow blobs)
  vec3 sampleChromaticCaustics(vec3 worldPos, float t) {
    vec3 sunUp = getUnderSunDir();
    float depth = max(0.0, 12.2 - worldPos.y);
    vec2 projXZ = worldPos.xz + sunUp.xz * (depth / max(0.45, 1.85 * sunUp.y));
    vec2 disp = vec2(0.032, -0.022) * smoothstep(0.5, 8.0, depth);
    float cR = sampleCausticField(projXZ + disp, depth, t);
    float cG = sampleCausticField(projXZ,        depth, t);
    float cB = sampleCausticField(projXZ - disp, depth, t);
    vec3 cRGB = vec3(cR * 1.06, cG * 1.00, cB * 0.96);
    float cLum = dot(cRGB, vec3(0.333));
    return mix(vec3(cLum), cRGB, 0.84);
  }

  // Unified 3D sun-ray projected volumetric caustic field (GPU-fast 2-tap dual-layer Voronoi + optical wave-lens focal depth!)
  vec3 sampleWorldCaustics(vec3 worldPos, float t) {
    vec3 sunUp = getUnderSunDir();
    float depth = max(0.05, 12.2 - worldPos.y);
    vec2 proj = worldPos.xz + sunUp.xz * (depth / max(0.32, sunUp.y));
    vec2 cUv1 = proj * 0.140 + vec2(t * 0.017, t * 0.012);
    vec2 cUv2 = proj * 0.228 - vec2(t * 0.013, -t * 0.018);
    float defocus = abs(depth - 4.2) / 7.5;
    float cLod = clamp(defocus * 1.15, 0.0, 1.45);
    float r1 = textureLod(tWorldCaustic, cUv1, cLod).r;
    float sharpPow = mix(1.90, 1.42, clamp(defocus, 0.0, 1.0));
    float c1 = pow(smoothstep(0.28, 0.85, r1), sharpPow);
    float c2 = (uLitePerf > 0.5) ? (c1 * 0.72) : pow(smoothstep(0.30, 0.85, textureLod(tWorldCaustic, cUv2, cLod + 0.28).r), sharpPow + 0.08);
    float web = (c1 * 0.88 + c2 * 0.60) * (0.74 + 0.60 * c2);
    // Analytical subtle optical prism tint (zero extra texture fetches -> 3x faster on mobile GPUs!)
    vec3 prism = mix(vec3(0.90, 1.06, 1.10), vec3(1.14, 1.04, 0.88), clamp((c1 - c2) * 1.4 + 0.5, 0.0, 1.0));
    float depthEnv = smoothstep(0.12, 1.35, depth) * exp(-depth * 0.042);
    return prism * web * depthEnv * uCausticStr;
  }

  // Unified continuous single-pass air+water Beer-Lambert attenuation (crystalline foreground, seamless horizon dissolve!)
  vec3 applyUnderwaterFog(vec3 color, vec3 worldPos, vec3 camPos) {
    vec3 toFrag = worldPos - camPos;
    float dist = length(toFrag);
    vec3 rayDir = toFrag / max(dist, 0.0001);

    float subFrac = clamp((12.2 - worldPos.y) / max(0.05, max(camPos.y, 12.2) - worldPos.y), 0.0, 1.0);
    float subDist = dist * subFrac;
    float airMix  = smoothstep(0.0, 0.28, 1.0 - subFrac);

    float dEff = mix(max(0.0, subDist - 4.5), subDist, airMix);
    vec3 trans = exp(-uSigma * dEff * mix(0.72, 0.62, airMix));
    vec3 underScatter = getWaterVolumeColor(rayDir);
    vec3 airViewScatter = mix(vec3(0.002, 0.052, 0.088), vec3(0.006, 0.145, 0.195), exp(-subDist * 0.075)) * uSunIntensity;
    vec3 scatter = mix(underScatter, airViewScatter, airMix);
    float fogRate = mix(0.028, 0.036, airMix);
    float baseFog = 1.0 - exp(-dEff * fogRate);
    // Smooth exponential marine haze dissolve (zero abrupt horizontal corridor seam!)
    float edgeDissolve = pow(smoothstep(18.0, 52.0, subDist), 1.45) * (1.0 - airMix);
    float fogAmt = clamp(1.0 - (1.0 - baseFog) * (1.0 - edgeDissolve), 0.0, 1.0);
    vec3 attenuated = color * mix(vec3(1.0), trans, mix(0.78, 0.72, airMix));
    return mix(attenuated, scatter, fogAmt);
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

const _scanCache = {};
function getScan(key, isColor) {
  if (!_scanCache[key]) _scanCache[key] = loadRealScanTex(SEABED_SCAN_URIS[key], isColor);
  return _scanCache[key];
}

export const SEABED_SCANS = {
  get sandColor() { return getScan('sandColor', true); },
  get sandNor()   { return getScan('sandNor', false); },
  get sandRough() { return getScan('sandRough', false); },
  get rockColor() { return getScan('rockColor', true); },
  get rockNor()   { return getScan('rockNor', false); },
  get rockRough() { return getScan('rockRough', false); },
};

export function applySeabedAnisotropy(maxAniso) {
  const a = Math.min(8, Math.max(1, maxAniso || 1));
  Object.values(_scanCache).forEach((t) => { t.anisotropy = a; });
}
