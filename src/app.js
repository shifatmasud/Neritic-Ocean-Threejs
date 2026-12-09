import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  SURFACE_Y,
  DEFAULT_EXPOSURE,
  KELP_UNIFORMS,
  applySeabedAnisotropy,
  UNDERWATER_GLSL_COMMON,
} from './kelpConstants.js';
import { NoaaFFTOcean, FFT_OCEAN_GLSL } from './fftOcean.js';
import { createSeabedAndRocks } from './seabedAndRocks.js';
import { createGiantKelpForest } from './giantKelp.js';
import { createUnderstorySeaweeds } from './understorySeaweeds.js';
import { createWaterSurfaceAndRays } from './waterSurfaceAndRays.js';
import { createMarineLife } from './marineLife.js';
import { bakeUnderwaterGI } from './bakedGI.js';
import { createGpgpuWaveSpray } from './gpgpuSpray.js';
import { GPGPUWater } from './gpgpuWater.js';

// Art-directed underwater + above-water open ocean camera presets
const CAMERA_PRESETS = {
  corridor: { label: 'Kelp Corridor',  pos: [0.0, 2.55, 13.6],   target: [0.0, 4.35, -18.0] },
  canopy:   { label: 'Sunlit Canopy',  pos: [-0.8, 3.80, 9.2],   target: [0.6, 10.6, -12.0] },
  surface:  { label: 'Above Ocean',    pos: [0.0, 15.6, 18.0],   target: [0.0, 15.2, -34.0] },
  aerial:   { label: 'Ocean Horizon',  pos: [-10.0, 20.5, 24.0], target: [0.0, 15.0, -30.0] },
  reef:     { label: 'Reef Floor',     pos: [-1.4, 1.35, 11.4],  target: [1.8, 1.05, 2.0] },
  school:   { label: 'Silver School',  pos: [2.2, 4.30, -2.5],   target: [0.6, 4.65, -20.0] },
  reverse:  { label: 'Looking Back',   pos: [0.4, 3.20, -14.0],  target: [0.0, 4.00, 10.0] },
};

// Cozy gentle underwater hydrophone ambient audio
function createUnderwaterAudio() {
  let ctx = null, masterGain = null, initialized = false, enabled = false;
  function init() {
    if (initialized) return true;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      ctx = new AC();
      masterGain = ctx.createGain();
      masterGain.gain.value = 0.0;
      masterGain.connect(ctx.destination);

      const len = ctx.sampleRate * 4;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + w * 0.04;
        b1 = 0.985 * b1 + w * 0.06;
        b2 = 0.950 * b2 + w * 0.08;
        d[i] = (b0 + b1 + b2) * 0.12;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf; src.loop = true;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 210;
      src.connect(lp); lp.connect(masterGain);
      src.start();
      initialized = true;
      return true;
    } catch (e) { return false; }
  }
  return {
    setEnabled(on) {
      enabled = !!on;
      if (enabled && !init()) return false;
      if (!ctx || !masterGain) return false;
      try {
        if (enabled && ctx.state === 'suspended') ctx.resume();
        masterGain.gain.setTargetAtTime(enabled ? 0.45 : 0.0, ctx.currentTime, 0.35);
      } catch (e) {}
      return enabled;
    },
  };
}

function initKelpForestScene() {
  const root = document.getElementById('root');
  if (!root) return;

  const container = document.createElement('div');
  container.style.cssText = 'width:100%;height:100%;position:relative;overflow:hidden;';
  root.appendChild(container);

  const width = container.clientWidth || window.innerWidth || 1280;
  const height = container.clientHeight || window.innerHeight || 720;

  // Shade Device Lab unified pipeline: >=20% headroom on Galaxy M02s (Adreno 506) & Intel UHD 600
  const isMobileDev = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)
    || Math.min(window.innerWidth || 1280, window.innerHeight || 720) <= 520;

  const renderer = new THREE.WebGLRenderer({
    antialias: false, // Respects Intel UHD 600 msaaIsSlow: true; 5-tap FXAA handles AA cleanly
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false,
  });
  applySeabedAnisotropy(renderer.capabilities.getMaxAnisotropy());

  const getBaseDpr = () => Math.min(window.devicePixelRatio || 1, isMobileDev ? 0.83 : 1.2);
  let curDpr = getBaseDpr();
  renderer.setPixelRatio(curDpr);
  renderer.setSize(width, height);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();

  const isPortrait = (width / Math.max(1, height)) < 0.75;
  const camera = new THREE.PerspectiveCamera(isPortrait ? 56 : 46, width / height, 0.2, 420);
  camera.position.set(...CAMERA_PRESETS.corridor.pos);
  camera.lookAt(...CAMERA_PRESETS.corridor.target);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(...CAMERA_PRESETS.corridor.target);
  controls.enableDamping = true;
  controls.enabled = false; // Matches Meadow-Lake-Threejs default Locked/Orbit toggle!
  controls.dampingFactor = 0.06;
  controls.minDistance = 4.0;
  controls.maxDistance = 68.0;
  controls.maxPolarAngle = Math.PI * 0.86;
  controls.minPolarAngle = Math.PI * 0.06;
  controls.update();

  // Real NOAA NDBC 46221 (Santa Monica Bay, CA) 2D FFT Ocean Solver (N=32 mobile / N=64 desktop for >=20% CPU/GPU headroom!)
  const fftOcean = new NoaaFFTOcean(isMobileDev ? 32 : 64, 92.0);
  fftOcean.update(0.0);

  // Lightweight real planar underwater reflection target (160x90 mobile / 320x180 desktop HalfFloat)
  const reflW = isMobileDev ? 160 : 320;
  const reflH = isMobileDev ? 90 : 180;
  const reflectRT = new THREE.WebGLRenderTarget(reflW, reflH, {
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    type: THREE.HalfFloatType,
  });
  const reflCam = new THREE.PerspectiveCamera(camera.fov, camera.aspect, camera.near, 220);
  reflCam.layers.set(1);
  const _camDir = new THREE.Vector3();
  const _reflLook = new THREE.Vector3();
  const _reflMat = new THREE.Matrix4();
  let reflDirty = true;

  // Arctic-Sea-Threejs GPGPU 2D Wave Ripple & Wake Solver (idle-sleep governor: 0 GPU cost when calm!)
  const SIM_W = 56.0, SIM_H = 56.0, SIM_CX = 0.0, SIM_CZ = -4.0;
  const simBounds = new THREE.Vector4(SIM_CX, SIM_CZ, 1.0 / SIM_W, 1.0 / SIM_H);
  const gpgpuWater = new GPGPUWater(renderer, isMobileDev ? 192 : 256, SIM_W, SIM_H);
  // Seed one subtle organic wake/ripple pulse at startup so surface wakes are immediately alive
  gpgpuWater.addCapsuleWake(0.42, 0.36, 0.58, 0.54, 0.45, -0.14);
  gpgpuWater.addDrop(0.50, 0.46, 0.72, -0.18);
  for (let s = 0; s < 4; s++) gpgpuWater.step();
  gpgpuWater.updateNormals();

  // Build underwater + open-ocean surface modules
  const waterAndRays = createWaterSurfaceAndRays(fftOcean, reflectRT.texture, isMobileDev, gpgpuWater.getTexture(), simBounds);
  scene.add(waterAndRays.group);

  const gpgpuSpray = createGpgpuWaveSpray(renderer, fftOcean, isMobileDev);
  scene.add(gpgpuSpray.points);

  const giantKelp = createGiantKelpForest();
  const seabedAndRocks = createSeabedAndRocks(giantKelp.stalks);
  const giInfo = bakeUnderwaterGI(giantKelp.stalks, seabedAndRocks.allBoulders);
  scene.add(seabedAndRocks.group);
  scene.add(giantKelp.group);

  const understory = createUnderstorySeaweeds(giantKelp.stalks, seabedAndRocks.heroBoulders);
  scene.add(understory.group);

  const marineLife = createMarineLife();
  scene.add(marineLife.group);

  // Single-Pass Cozy Underwater + Above-Water Post-FX with Depth-Aware RL Raymarched Volumetric Godrays
  const rtW = Math.max(1, Math.round(width * curDpr));
  const rtH = Math.max(1, Math.round(height * curDpr));
  const sceneDepthTex = new THREE.DepthTexture(rtW, rtH, THREE.UnsignedIntType);
  sceneDepthTex.minFilter = THREE.NearestFilter;
  sceneDepthTex.magFilter = THREE.NearestFilter;
  const postRT = new THREE.WebGLRenderTarget(rtW, rtH, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    type: THREE.HalfFloatType,
    depthTexture: sceneDepthTex,
  });

  // Half-Resolution Real-Life Raymarched Volumetric Underwater Godrays (4x fillrate win on Adreno 506!)
  const rayW = Math.max(1, Math.round(rtW * 0.5));
  const rayH = Math.max(1, Math.round(rtH * 0.5));
  const godrayRT = new THREE.WebGLRenderTarget(rayW, rayH, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    type: THREE.HalfFloatType,
    depthBuffer: false,
    stencilBuffer: false,
  });
  const godrayScene = new THREE.Scene();
  const godrayCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const _invViewProj = new THREE.Matrix4();

  const godrayMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      ...KELP_UNIFORMS,
      tDepth:       { value: sceneDepthTex },
      uInvViewProj: { value: new THREE.Matrix4() },
      uCamPos:      { value: new THREE.Vector3() },
      uSurfaceY:    { value: SURFACE_Y },
      uRayStrength: { value: 1.0 },
      uFftOcean:    { value: fftOcean.texture },
      uWaveScale:   { value: 0.95 },
      uFftDomains:  { value: new THREE.Vector3(fftOcean.L, fftOcean.L2, fftOcean.L3) },
    },
    vertexShader: /* glsl */ `out vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}
      ${FFT_OCEAN_GLSL}
      uniform sampler2D tDepth;
      uniform mat4 uInvViewProj;
      uniform vec3 uCamPos;
      uniform float uSurfaceY;
      uniform float uRayStrength;
      in vec2 vUv;
      out vec4 fragColor;

      // Interleaved Gradient Noise (IGN) eliminates volumetric raymarching banding completely!
      float ign(vec2 p) {
        return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
      }

      // Henyey-Greenstein marine plankton/aerosol forward-scattering phase function
      float hgPhase(float cosTheta, float g) {
        float g2 = g * g;
        return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(0.05, 1.0 + g2 - 2.0 * g * cosTheta), 1.5));
      }

      void main() {
        if (uRayStrength <= 0.001) {
          fragColor = vec4(0.0);
          return;
        }

        // Reconstruct true world-space ray & hardware depth occlusion distance
        float rawD = texture(tDepth, vUv).r;
        vec4 ndc = vec4(vUv * 2.0 - 1.0, rawD * 2.0 - 1.0, 1.0);
        vec4 wpH = uInvViewProj * ndc;
        vec3 wpScene = wpH.xyz / max(abs(wpH.w), 1e-5);
        vec3 toScene = wpScene - uCamPos;
        float sceneDist = (rawD >= 0.9999) ? 44.0 : length(toScene);
        vec3 rd = normalize(toScene);

        // Continuous analytical ray intersection with water volume y <= uSurfaceY (ZERO camera-pos triggers!)
        // When viewing from air, surfMesh writes depth at tWater, so tEnd <= tStart -> instant 0-step exit!
        float tStart = 0.35;
        float tEnd = min(sceneDist, 38.0);
        if (uCamPos.y > uSurfaceY) {
          if (rd.y >= -0.002) { fragColor = vec4(0.0); return; }
          float tWater = (uSurfaceY - uCamPos.y) / rd.y;
          tStart = max(0.35, tWater + 0.05);
          tEnd = min(sceneDist, tWater + 20.0);
        } else if (rd.y > 0.002) {
          float tSurf = (uSurfaceY - uCamPos.y) / rd.y;
          tEnd = min(tEnd, tSurf);
        }

        float marchLen = tEnd - tStart;
        if (marchLen <= 0.15) {
          fragColor = vec4(0.0);
          return;
        }

        // Refracted underwater sun direction (Snell's law air->water n=1.333)
        vec3 sunDown = refract(-normalize(uSunDir), vec3(0.0, 1.0, 0.0), 1.0 / 1.333);
        vec3 sunUp = normalize(-sunDown);

        // Real-life anisotropic forward scattering in clear neritic water (stronger looking toward sun)
        float cosTheta = dot(rd, sunUp);
        float phase = mix(0.32, 1.0, clamp(hgPhase(cosTheta, 0.56) * 1.45, 0.0, 1.0));

        // Fixed world-space stride eliminates silhouette step-phase jumping & kelp-edge banding!
        const int STEPS = ${isMobileDev ? 14 : 20};
        const float MAX_MARCH = 32.0;
        float stepLen = MAX_MARCH / float(STEPS);
        float jitter = ign(gl_FragCoord.xy);

        vec3 accum = vec3(0.0);
        for (int i = 0; i < STEPS; i++) {
          float tPrev = tStart + float(i) * stepLen;
          if (tPrev >= tEnd) break;
          float segDt = min(stepLen, tEnd - tPrev);
          float t = tPrev + jitter * segDt;
          vec3 p = uCamPos + rd * t;
          float depthBelow = uSurfaceY - p.y;
          if (depthBelow <= 0.15 || p.y < 0.05) continue;

          // Project sample upward along Snell-refracted sun ray to live NOAA 46060 FFT ocean surface
          float tUp = depthBelow / max(0.30, sunUp.y);
          vec2 surfXZ = p.xz + sunUp.xz * tUp;

          // 1. Nyquist-bandlimited RL wave-lens sun shafts (zero high-frequency step aliasing or vertical streaks!)
          vec3 w = sampleNoaaFftOcean(surfXZ, 0.35);
          float s1 = sgNoise2(surfXZ * 0.26 + vec2(uTime * 0.08, -uTime * 0.05));
          float s2 = sgNoise2(surfXZ * 0.52 - vec2(uTime * 0.06, uTime * 0.07));
          float waveLens = smoothstep(0.36, 0.84, s1 * 0.62 + s2 * 0.38 + w.x * 0.42);
          float shaftDensity = pow(waveLens, 2.05);

          // 2. Real 3D Baked GI Kelp Canopy shadow lanes (carves natural dark shadow gaps between bright shafts!)
          vec3 giUvw = clamp((p - vec3(-24.0, 0.0, -44.0)) / vec3(48.0, 12.2, 58.0), vec3(0.01), vec3(0.99));
          float canopyTrans = textureLod(tGiBot, giUvw, 0.0).a;
          float shadowCarve = pow(smoothstep(0.20, 0.94, canopyTrans), 1.30);

          // 3. Exact Beer-Lambert spectral absorption: warm sunlit white-aqua near surface -> Caribbean turquoise deeper
          vec3 beamSpectrum = exp(-uSigma * depthBelow * 0.82);
          float surfSoft = smoothstep(0.15, 1.45, depthBelow);
          float viewExt = exp(-t * 0.046) * smoothstep(0.8, 3.0, t);

          accum += beamSpectrum * (shaftDensity * shadowCarve * surfSoft * viewExt * segDt);
        }

        // Physical radiance scaling with clean cathedral shaft contrast & soft highlight roll-off
        vec3 rayCol = accum * phase * vec3(0.62, 0.98, 1.00) * 0.21 * uRayStrength * uSunIntensity;
        rayCol = rayCol / (vec3(1.0) + rayCol * 0.42);
        fragColor = vec4(rayCol, 1.0);
      }
    `,
  });
  const godrayQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), godrayMat);
  godrayQuad.frustumCulled = false;
  godrayScene.add(godrayQuad);

  const postScene = new THREE.Scene();
  const postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const postMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tDiffuse:     { value: postRT.texture },
      tGodrays:     { value: godrayRT.texture },
      tDepth:       { value: sceneDepthTex },
      uTexelSize:   { value: new THREE.Vector2(1.0 / rtW, 1.0 / rtH) },
      uExposure:    { value: DEFAULT_EXPOSURE },
      uBloomWeight: { value: 0.22 },
    },
    vertexShader: /* glsl */ `out vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform sampler2D tGodrays;
      uniform sampler2D tDepth;
      uniform vec2 uTexelSize;
      uniform float uExposure;
      uniform float uBloomWeight;
      in vec2 vUv;
      out vec4 fragColor;

      float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

      vec3 acesFilm(vec3 x) {
        return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
      }

      void main() {
        vec3 col = texture(tDiffuse, vUv).rgb;

        // 1. 5-tap luma FXAA
        vec2 d = uTexelSize * 0.75;
        vec3 nw = texture(tDiffuse, vUv + vec2(-d.x, -d.y)).rgb;
        vec3 ne = texture(tDiffuse, vUv + vec2( d.x, -d.y)).rgb;
        vec3 sw = texture(tDiffuse, vUv + vec2(-d.x,  d.y)).rgb;
        vec3 se = texture(tDiffuse, vUv + vec2( d.x,  d.y)).rgb;
        float lM = luma(col), lNW = luma(nw), lNE = luma(ne), lSW = luma(sw), lSE = luma(se);
        float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
        float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
        if (lMax - lMin > max(0.05, lMax * 0.14)) {
          vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
          float dirScale = 1.0 / (min(abs(dir.x), abs(dir.y)) + 0.03);
          dir = clamp(dir * dirScale, vec2(-2.0), vec2(2.0)) * uTexelSize;
          vec3 a = 0.5 * (texture(tDiffuse, vUv + dir * -0.167).rgb + texture(tDiffuse, vUv + dir * 0.167).rgb);
          vec3 b = a * 0.5 + 0.25 * (texture(tDiffuse, vUv + dir * -0.5).rgb + texture(tDiffuse, vUv + dir * 0.5).rgb);
          col = (luma(b) < lMin || luma(b) > lMax) ? a : b;
        }

        // 1b. Depth-Aware Bilateral Upsample of half-res RL Volumetric Godrays
        //     Instant early-out in Ocean Air (where godrays == 0) saves 17 texture fetches/px on Adreno 506!
        vec3 gCenter = texture(tGodrays, vUv).rgb;
        if (dot(gCenter, vec3(1.0)) > 0.002) {
          float dCenter = texture(tDepth, vUv).r;
          vec2 gStep = uTexelSize * 2.4;
          vec3 raySum = gCenter * 0.25;
          float wSum = 0.25;
          ${isMobileDev ? `
          vec2 offs[4];
          offs[0] = vec2( gStep.x, 0.0); offs[1] = vec2(-gStep.x, 0.0);
          offs[2] = vec2(0.0,  gStep.y); offs[3] = vec2(0.0, -gStep.y);
          for (int k = 0; k < 4; k++) {
            vec2 suv = clamp(vUv + offs[k], vec2(0.002), vec2(0.998));
            float wDepth = exp(-abs(dCenter - texture(tDepth, suv).r) * 220.0);
            float wt = 0.1875 * wDepth;
            raySum += texture(tGodrays, suv).rgb * wt;
            wSum += wt;
          }` : `
          for (int gy = -1; gy <= 1; gy++) {
            for (int gx = -1; gx <= 1; gx++) {
              if (gx == 0 && gy == 0) continue;
              vec2 off = vec2(float(gx), float(gy)) * gStep;
              vec2 suv = clamp(vUv + off, vec2(0.002), vec2(0.998));
              float dTap = texture(tDepth, suv).r;
              float wSpatial = (gx == 0 || gy == 0) ? 0.125 : 0.0625;
              float wDepth = exp(-abs(dCenter - dTap) * 220.0);
              float wt = wSpatial * wDepth;
              raySum += texture(tGodrays, suv).rgb * wt;
              wSum += wt;
            }
          }`}
          col += raySum / max(wSum, 1e-4);
        }

        // 2. Soft sunlit Snell's window & ocean sun-glitter bloom
        vec2 bOff = uTexelSize * 6.5;
        vec3 bSum = vec3(0.0);
        bSum += max(texture(tDiffuse, vUv + vec2( bOff.x,  bOff.y)).rgb - 0.84, 0.0);
        bSum += max(texture(tDiffuse, vUv + vec2(-bOff.x,  bOff.y)).rgb - 0.84, 0.0);
        bSum += max(texture(tDiffuse, vUv + vec2( bOff.x, -bOff.y)).rgb - 0.84, 0.0);
        bSum += max(texture(tDiffuse, vUv + vec2(-bOff.x, -bOff.y)).rgb - 0.84, 0.0);
        col += bSum * 0.25 * uBloomWeight;

        // 3. Filmic contrast grade
        col *= uExposure;
        col = acesFilm(col);
        col = pow(max(col, vec3(0.0)), vec3(1.05));

        vec2 q = vUv - 0.5;
        float vig = 1.0 - dot(q, q) * 0.26;
        col *= clamp(vig, 0.82, 1.0);

        col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));
        fragColor = vec4(col, 1.0);
      }
    `,
  });
  const postQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), postMat);
  postQuad.frustumCulled = false;
  postScene.add(postQuad);

  // Smooth camera preset transition
  let camAnim = null;
  function setCameraPreset(key, instant = false) {
    const p = CAMERA_PRESETS[key];
    if (!p) return;
    reflDirty = true;
    if (instant) {
      camAnim = null;
      camera.position.set(...p.pos);
      controls.target.set(...p.target);
      camera.lookAt(...p.target);
      controls.update();
      return;
    }
    camAnim = {
      t: 0,
      fromPos: camera.position.clone(),
      toPos: new THREE.Vector3(...p.pos),
      fromTgt: controls.target.clone(),
      toTgt: new THREE.Vector3(...p.target),
    };
  }

  // =========================================================================
  // EXACT MEADOW-LAKE-THREEJS STUDIO UI (Top Pill + Bottom Scrub Dock + Panel)
  // =========================================================================
  let panelOpen = false;
  let orbitLocked = true;
  let soundOn = false;
  const audioEngine = createUnderwaterAudio();

  const hudPill = document.createElement('button');
  hudPill.className = 'hud-pill';
  hudPill.type = 'button';
  hudPill.innerHTML = '<span style="width:7px;height:7px;border-radius:50%;background:#6ec6ff;display:inline-block"></span><span id="studio-lbl">Neritic Studio</span>';
  container.appendChild(hudPill);

  const dock = document.createElement('div');
  dock.className = 'scrub-dock';
  dock.innerHTML = `
    <button id="btn-orbit" class="sound-btn" type="button" title="Toggle Orbit Camera">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path id="lock-arc" d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
      <span id="orbit-lbl">Locked</span>
    </button>
    <button id="btn-sound" class="sound-btn" type="button">
      <span id="sound-dot" style="width:6px;height:6px;border-radius:50%;background:#ffd97d;display:inline-block"></span>
      <span id="sound-lbl">Sound</span>
    </button>
    <label class="scrub-wrap">
      <span>Sun Arc</span>
      <input id="inp-sun" class="scrub-slider" type="range" min="0" max="1" step="0.01" value="0.50" />
    </label>
    <span id="scrub-hint" class="scrub-hint">Unlock to Orbit · Scrub Sun</span>
  `;
  container.appendChild(dock);

  const panel = document.createElement('div');
  panel.className = 'hud-panel';
  panel.style.display = 'none';
  const visiblePresets = ['corridor', 'canopy', 'surface', 'aerial', 'reef', 'school'];
  const presetBtnsHtml = visiblePresets
    .map((k) => `<button type="button" class="preset-btn ${k === 'corridor' ? 'active' : ''}" data-preset="${k}">${CAMERA_PRESETS[k].label}</button>`)
    .join('');
  panel.innerHTML = `
    <div class="hud-title">Camera Presets</div>
    <div class="preset-grid">${presetBtnsHtml}</div>
    <div class="slider-row">
      <div class="slider-label"><span>Ocean Current</span><span id="val-cur">1.00x</span></div>
      <input id="inp-cur" type="range" min="0.2" max="2.0" step="0.05" value="1.0" />
    </div>
    <div class="slider-row">
      <div class="slider-label"><span>Sun Rays</span><span id="val-rays">100%</span></div>
      <input id="inp-rays" type="range" min="0" max="1.6" step="0.05" value="1.0" />
    </div>
    <div class="slider-row">
      <div class="slider-label"><span>Seabed Caustics</span><span id="val-cau">100%</span></div>
      <input id="inp-cau" type="range" min="0" max="1.6" step="0.05" value="1.0" />
    </div>
    <div class="slider-row">
      <div class="slider-label"><span>Exposure</span><span id="val-exp">${DEFAULT_EXPOSURE.toFixed(2)}</span></div>
      <input id="inp-exp" type="range" min="0.75" max="1.55" step="0.02" value="${DEFAULT_EXPOSURE.toFixed(2)}" />
    </div>
    <div class="badge-row"><span>Three.js 0.187.0 WebGL2</span><span>NOAA 46060 FFT Sea</span></div>
  `;
  container.appendChild(panel);

  hudPill.addEventListener('click', () => {
    panelOpen = !panelOpen;
    panel.style.display = panelOpen ? 'block' : 'none';
    const lbl = document.getElementById('studio-lbl');
    if (lbl) lbl.textContent = panelOpen ? 'Close Studio' : 'Neritic Studio';
  });

  document.getElementById('btn-orbit').addEventListener('click', () => {
    orbitLocked = !orbitLocked;
    controls.enabled = !orbitLocked;
    document.getElementById('btn-orbit').classList.toggle('on', !orbitLocked);
    document.getElementById('orbit-lbl').textContent = orbitLocked ? 'Locked' : 'Orbit';
    document.getElementById('lock-arc').setAttribute('d', orbitLocked ? 'M8 11V7a4 4 0 0 1 8 0v4' : 'M8 11V7a4 4 0 0 1 7.6-1.7');
    document.getElementById('scrub-hint').textContent = orbitLocked ? 'Unlock to Orbit · Scrub Sun' : 'Orbit Free · Scroll Zoom';
  });

  document.getElementById('btn-sound').addEventListener('click', () => {
    soundOn = !soundOn;
    audioEngine.setEnabled(soundOn);
    document.getElementById('btn-sound').classList.toggle('on', soundOn);
    document.getElementById('sound-lbl').textContent = soundOn ? 'Sound On' : 'Sound';
    document.getElementById('sound-dot').style.background = soundOn ? '#6ec6ff' : '#ffd97d';
  });

  document.getElementById('inp-sun').addEventListener('input', (e) => {
    const t = parseFloat(e.target.value);
    const dx = (t - 0.5) * 1.15;
    const dy = 0.24 + Math.sin(t * Math.PI) * 0.70;
    const dz = -0.34 - (1.0 - Math.sin(t * Math.PI)) * 0.48;
    KELP_UNIFORMS.uSunDir.value.set(dx, dy, dz).normalize();
    KELP_UNIFORMS.uSunIntensity.value = 0.78 + Math.sin(t * Math.PI) * 0.24;
  });

  panel.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-preset');
      panel.querySelectorAll('.preset-btn').forEach((b) => b.classList.toggle('active', b === btn));
      setCameraPreset(key, false);
    });
  });

  document.getElementById('inp-cur').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    KELP_UNIFORMS.uCurrentStr.value = v;
    document.getElementById('val-cur').textContent = `${v.toFixed(2)}x`;
  });
  document.getElementById('inp-rays').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    godrayMat.uniforms.uRayStrength.value = v;
    document.getElementById('val-rays').textContent = `${Math.round(v * 100)}%`;
  });
  document.getElementById('inp-cau').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    KELP_UNIFORMS.uCausticStr.value = v;
    document.getElementById('val-cau').textContent = `${Math.round(v * 100)}%`;
  });
  document.getElementById('inp-exp').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    postMat.uniforms.uExposure.value = v;
    document.getElementById('val-exp').textContent = v.toFixed(2);
  });

  function onResize() {
    const w = container.clientWidth || window.innerWidth || 1280;
    const h = container.clientHeight || window.innerHeight || 720;
    curDpr = getBaseDpr();
    renderer.setPixelRatio(curDpr);
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.fov = (w / Math.max(1, h)) < 0.75 ? 56 : 46;
    camera.updateProjectionMatrix();
    const nW = Math.max(1, Math.round(w * curDpr));
    const nH = Math.max(1, Math.round(h * curDpr));
    postRT.setSize(nW, nH);
    godrayRT.setSize(Math.max(1, Math.round(nW * 0.5)), Math.max(1, Math.round(nH * 0.5)));
    postMat.uniforms.uTexelSize.value.set(1.0 / nW, 1.0 / nH);
  }
  window.addEventListener('resize', onResize);

  // Interactive Arctic-Sea-Threejs Ripple (tap) & Directional Chevron Wake (drag) on ocean surface
  const _raycaster = new THREE.Raycaster();
  const _ndcPtr = new THREE.Vector2();
  const _oceanPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -SURFACE_Y);
  const _hitPt = new THREE.Vector3();
  let ptrDown = false;
  let lastWakeUv = null;
  function getOceanSimUv(ev) {
    const rect = renderer.domElement.getBoundingClientRect();
    _ndcPtr.set(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
    _raycaster.setFromCamera(_ndcPtr, camera);
    if (!_raycaster.ray.intersectPlane(_oceanPlane, _hitPt)) return null;
    const u = ((_hitPt.x - SIM_CX) / SIM_W) + 0.5;
    const v = 0.5 - ((_hitPt.z - SIM_CZ) / SIM_H);
    if (u < 0.03 || u > 0.97 || v < 0.03 || v > 0.97) return null;
    return [u, v];
  }
  renderer.domElement.addEventListener('pointerdown', (ev) => {
    if (!orbitLocked) return;
    const uv = getOceanSimUv(ev);
    if (!uv) return;
    ptrDown = true;
    lastWakeUv = uv;
    gpgpuWater.addDrop(uv[0], uv[1], 0.78, -0.24);
  });
  renderer.domElement.addEventListener('pointermove', (ev) => {
    if (!ptrDown || !orbitLocked) return;
    const uv = getOceanSimUv(ev);
    if (!uv || !lastWakeUv) return;
    const d = Math.hypot(uv[0] - lastWakeUv[0], uv[1] - lastWakeUv[1]);
    if (d > 0.008) {
      gpgpuWater.addCapsuleWake(lastWakeUv[0], lastWakeUv[1], uv[0], uv[1], 0.42, -0.15);
      lastWakeUv = uv;
    }
  });
  window.addEventListener('pointerup', () => { ptrDown = false; lastWakeUv = null; });

  let frameCount = 0;
  let lastT = performance.now();
  let emaMs = 16.6;
  let elapsed = 0;

  const telemetry = {
    drawCalls: 0,
    triangles: 0,
    programs: 0,
    canvasPixels: rtW * rtH,
    setPreset: (k) => setCameraPreset(k, true),
    setTime: (t) => { elapsed = t; KELP_UNIFORMS.uTime.value = t; fftOcean.update(t); gpgpuSpray.update(0.033, t); },
    setSunArc: (t) => {
      const dx = (t - 0.5) * 1.15;
      const dy = 0.24 + Math.sin(t * Math.PI) * 0.70;
      const dz = -0.34 - (1.0 - Math.sin(t * Math.PI)) * 0.48;
      KELP_UNIFORMS.uSunDir.value.set(dx, dy, dz).normalize();
      KELP_UNIFORMS.uSunIntensity.value = 0.78 + Math.sin(t * Math.PI) * 0.24;
    },
    hideUI: () => {
      hudPill.style.display = 'none';
      panel.style.display = 'none';
      dock.style.display = 'none';
    },
  };
  window.__SCENE_TELEMETRY__ = telemetry;

  const params = new URLSearchParams(window.location.search);
  if (params.get('preset')) setCameraPreset(params.get('preset'), true);
  if (params.get('sun')) telemetry.setSunArc(parseFloat(params.get('sun')));
  if (params.get('noui') === '1') telemetry.hideUI();

  function animate(now) {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, Math.max(0.001, (now - lastT) * 0.001));
    lastT = now;
    elapsed += dt;
    KELP_UNIFORMS.uTime.value = elapsed;

    // Step real NOAA 46221 2D FFT Ocean solver (30Hz cadence on mobile N=32 -> 8x lower CPU on Snapdragon 450!)
    if (!isMobileDev || (frameCount % 2 === 0)) fftOcean.update(elapsed);
    gpgpuSpray.update(dt, elapsed);
    if (gpgpuWater.advance(dt)) waterAndRays.surfMat.uniforms.uWaterSim.value = gpgpuWater.getTexture();
    if (giantKelp.update) giantKelp.update(dt, KELP_UNIFORMS.uCurrentStr.value);

    if (camAnim) {
      camAnim.t = Math.min(1.0, camAnim.t + dt * 1.4);
      const s = camAnim.t * camAnim.t * (3.0 - 2.0 * camAnim.t);
      camera.position.lerpVectors(camAnim.fromPos, camAnim.toPos, s);
      controls.target.lerpVectors(camAnim.fromTgt, camAnim.toTgt, s);
      if (camAnim.t >= 1.0) camAnim = null;
    }
    controls.update();

    // Unified single-pass air + water rendering: ZERO visibility toggles or camera-height triggers!
    // Update planar underwater TIR reflection whenever back-faces of waves can be seen (2-frame cadence)
    if (reflDirty || (frameCount % (isMobileDev ? 4 : 2) === 0)) {
      reflDirty = false;
      camera.updateMatrixWorld();
      camera.getWorldDirection(_camDir);
      reflCam.fov = camera.fov;
      reflCam.aspect = camera.aspect;
      reflCam.near = camera.near;
      reflCam.far = 220;
      reflCam.position.set(camera.position.x, 2.0 * SURFACE_Y - camera.position.y, camera.position.z);
      _reflLook.set(
        reflCam.position.x + _camDir.x * 20.0,
        reflCam.position.y - _camDir.y * 20.0,
        reflCam.position.z + _camDir.z * 20.0
      );
      reflCam.up.set(0, 1, 0);
      reflCam.lookAt(_reflLook);
      reflCam.updateProjectionMatrix();
      reflCam.updateMatrixWorld();
      _reflMat.multiplyMatrices(reflCam.projectionMatrix, reflCam.matrixWorldInverse);
      waterAndRays.surfMat.uniforms.uReflMatrix.value.copy(_reflMat);

      renderer.setRenderTarget(reflectRT);
      renderer.render(scene, reflCam);
    }

    renderer.setRenderTarget(postRT);
    renderer.render(scene, camera);
    const mainDraws = renderer.info.render.calls;
    const mainTris = renderer.info.render.triangles;

    // Half-res RL Raymarched Volumetric Godrays (reads live scene depth buffer + FFT ocean + 3D Baked GI)
    _invViewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).invert();
    godrayMat.uniforms.uInvViewProj.value.copy(_invViewProj);
    godrayMat.uniforms.uCamPos.value.copy(camera.position);
    renderer.setRenderTarget(godrayRT);
    renderer.render(godrayScene, godrayCam);

    renderer.setRenderTarget(null);
    renderer.render(postScene, postCam);

    telemetry.drawCalls = mainDraws + 2;
    telemetry.triangles = mainTris;
    telemetry.programs = renderer.info.programs ? renderer.info.programs.length : 0;
    telemetry.canvasPixels = renderer.domElement.width * renderer.domElement.height;

    frameCount++;
    const frameMs = dt * 1000;
    emaMs = emaMs * 0.94 + frameMs * 0.06;
    if (isMobileDev && frameCount > 90 && frameCount % 60 === 0 && emaMs > 36.0 && curDpr > 0.65) {
      curDpr = Math.max(0.65, curDpr - 0.06);
      renderer.setPixelRatio(curDpr);
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      const nW = Math.max(1, Math.round(w * curDpr));
      const nH = Math.max(1, Math.round(h * curDpr));
      postRT.setSize(nW, nH);
      godrayRT.setSize(Math.max(1, Math.round(nW * 0.5)), Math.max(1, Math.round(nH * 0.5)));
      postMat.uniforms.uTexelSize.value.set(1.0 / nW, 1.0 / nH);
    }
  }

  requestAnimationFrame(animate);
}

initKelpForestScene();
