import * as THREE from 'three';
import {
  SURFACE_Y,
  KELP_UNIFORMS,
  UNDERWATER_GLSL_COMMON,
  createRng,
} from './kelpConstants.js';
import { FFT_OCEAN_GLSL } from './fftOcean.js';
import { NANO_OCEAN_NORMAL_URI, NANO_FOAM_LACE_URI, NANO_SPLIT_SKY_URI, NANO_MICRO_CHOP_NORMAL_URI, NANO_AIR_SKY_URI } from './nanoPbrMaps.js';

function loadNanoPbrTex(uri, isMobileDev = false) {
  const tex = new THREE.TextureLoader().load(uri);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = isMobileDev ? 1 : 8;
  tex.colorSpace = THREE.NoColorSpace;
  tex.generateMipmaps = true;
  return tex;
}

// =========================================================================
// DUAL-DOMAIN OPEN OCEAN SURFACE (ABOVE + BELOW WATER) & SEAMLESS GODRAYS
// =========================================================================


// Synthesize seamless 256x256 single-channel R8 Voronoi cellular bubble-lace foam mask (Stage 7 R8 + Crest OceanFoam.hlsl)
function createFoamLaceR8Tex() {
  const N = 256;
  const data = new Uint8Array(N * N);
  const makeCells = (grid, seedInit) => {
    let s = seedInit;
    const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    const pts = [];
    for (let cy = 0; cy < grid; cy++) {
      for (let cx = 0; cx < grid; cx++) {
        pts.push([cx + 0.15 + r() * 0.7, cy + 0.15 + r() * 0.7]);
      }
    }
    return { grid, pts };
  };
  const c1 = makeCells(10, 42421);
  const c2 = makeCells(22, 91827);
  const worleyEdge = (u, v, c) => {
    const g = c.grid;
    const gx = u * g, gy = v * g;
    const ix = Math.floor(gx), iy = Math.floor(gy);
    let d1 = 9.0, d2 = 9.0;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const nx = (ix + ox + g) % g;
        const ny = (iy + oy + g) % g;
        const p = c.pts[ny * g + nx];
        const px = p[0] + (ix + ox - nx);
        const py = p[1] + (iy + oy - ny);
        const d = Math.hypot(gx - px, gy - py);
        if (d < d1) { d2 = d1; d1 = d; }
        else if (d < d2) { d2 = d; }
      }
    }
    // Crisp lacy ridge along Voronoi cell boundaries (real sea-foam filaments!)
    return Math.max(0.0, Math.min(1.0, 1.0 - (d2 - d1) * 2.6));
  };
  for (let y = 0; y < N; y++) {
    const v = y / N;
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const e1 = worleyEdge(u, v, c1);
      const e2 = worleyEdge(u, v, c2);
      const lace = Math.min(1.0, Math.pow(e1, 1.35) * 0.72 + Math.pow(e2, 1.65) * 0.48);
      data[y * N + x] = Math.round(lace * 255);
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RedFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// Synthesize seamless tileable 256x256 2D IFFT Phillips/JONSWAP directional ocean normal map
// True 65,536-frequency spectral ocean wavelets: ZERO cross-hatching, ZERO corduroy striping, ZERO bubbly static!
function fft1D(re, im, inv) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (inv ? 2.0 : -2.0) * Math.PI / len;
    const wlenR = Math.cos(ang), wlenI = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wR = 1.0, wI = 0.0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const uR = re[i + j], uI = im[i + j];
        const vR = re[i + j + half] * wR - im[i + j + half] * wI;
        const vI = re[i + j + half] * wI + im[i + j + half] * wR;
        re[i + j] = uR + vR; im[i + j] = uI + vI;
        re[i + j + half] = uR - vR; im[i + j + half] = uI - vI;
        const nwR = wR * wlenR - wI * wlenI;
        wI = wR * wlenI + wI * wlenR;
        wR = nwR;
      }
    }
  }
  if (inv) {
    const invN = 1.0 / n;
    for (let i = 0; i < n; i++) { re[i] *= invN; im[i] *= invN; }
  }
}

function ifft2D(re, im, N) {
  const rowR = new Float32Array(N), rowI = new Float32Array(N);
  for (let y = 0; y < N; y++) {
    const off = y * N;
    for (let x = 0; x < N; x++) { rowR[x] = re[off + x]; rowI[x] = im[off + x]; }
    fft1D(rowR, rowI, true);
    for (let x = 0; x < N; x++) { re[off + x] = rowR[x]; im[off + x] = rowI[x]; }
  }
  for (let x = 0; x < N; x++) {
    for (let y = 0; y < N; y++) { rowR[y] = re[y * N + x]; rowI[y] = im[y * N + x]; }
    fft1D(rowR, rowI, true);
    for (let y = 0; y < N; y++) { re[y * N + x] = rowR[y]; im[y * N + x] = rowI[y]; }
  }
}

function createCapillaryNormalTex(isMobileDev = false) {
  const N = 256;
  const rng = createRng(449281);
  const gauss = () => {
    const u1 = Math.max(1e-6, rng());
    const u2 = rng();
    return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  };

  // Build complex Phillips/JONSWAP directional capillary spectrum H(kx, kz)
  // Compute exact analytical slopes dh/dx = IFFT(i*kx*H) and dh/dz = IFFT(i*kz*H)
  const gxRe = new Float32Array(N * N), gxIm = new Float32Array(N * N);
  const gzRe = new Float32Array(N * N), gzIm = new Float32Array(N * N);
  const L = 14.0;       // dominant wind-wave scale
  const lDamp = 0.016;  // crisp micro-capillary wind ripples without Nyquist pixel static
  const windX = 0.14, windZ = 0.99; // subtle natural wind axis (mostly along Z)

  for (let iy = 0; iy < N; iy++) {
    const kz = (iy <= N / 2) ? iy : iy - N;
    for (let ix = 0; ix < N; ix++) {
      const kx = (ix <= N / 2) ? ix : ix - N;
      const k2 = kx * kx + kz * kz;
      if (k2 === 0) continue;
      const k = Math.sqrt(k2);
      // Band-limit extreme Nyquist energy so ripples stay liquid-glass smooth
      if (k > (isMobileDev ? 60 : 82)) continue;

      const kHatX = kx / k, kHatZ = kz / k;
      const kDotW = Math.abs(kHatX * windX + kHatZ * windZ);
      // Smooth ocean directional spreading: elongated horizontal wavelets + organic 3D facets
      const dirSpread = 0.32 + 0.68 * Math.pow(kDotW, 1.55);
      const capBoost = 1.0 + 0.55 * Math.min(1.0, Math.max(0.0, (k - 10.0) / 22.0));
      const phillips = (Math.exp(-1.0 / (k2 * L * L)) / (k2 * k2)) * dirSpread * capBoost * Math.exp(-k2 * lDamp * lDamp);
      const amp = Math.sqrt(phillips) * 18.0;

      const hR = gauss() * amp;
      const hI = gauss() * amp;
      const idx = iy * N + ix;
      // Multiply by i*kx and i*kz: i*(hR + i*hI) = (-hI + i*hR)
      gxRe[idx] = -hI * kx;
      gxIm[idx] =  hR * kx;
      gzRe[idx] = -hI * kz;
      gzIm[idx] =  hR * kz;
    }
  }

  ifft2D(gxRe, gxIm, N);
  ifft2D(gzRe, gzIm, N);

  // Normalize RMS slope cleanly so normal map contrast is calibrated and physical
  let sumSq = 0.0;
  for (let i = 0; i < N * N; i++) {
    sumSq += gxRe[i] * gxRe[i] + gzRe[i] * gzRe[i];
  }
  const rms = Math.sqrt(sumSq / (N * N) + 1e-8);
  const slopeGain = 0.48 / rms;

  const data = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    const dx = gxRe[i] * slopeGain;
    const dy = gzRe[i] * slopeGain;
    const invLen = 1.0 / Math.hypot(dx, dy, 1.0);
    const nx = -dx * invLen;
    const ny = -dy * invLen;
    const nz = invLen;
    const idx = i * 4;
    data[idx]     = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
    data[idx + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
    data[idx + 2] = Math.max(0, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));
    data[idx + 3] = 255;
  }

  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = isMobileDev ? 1 : 8;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export function createWaterSurfaceAndRays(fftOcean, underwaterReflTex = null, isMobileDev = false, waterSimTex = null, simBounds = new THREE.Vector4(0, -4, 1/56, 1/56), refractTex = null, refractDepthTex = null) {
  const group = new THREE.Group();
  const dummyTexW = isMobileDev ? (() => { const t = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1, THREE.RGBAFormat); t.needsUpdate = true; return t; })() : null;
  const foamLaceTex = loadNanoPbrTex(NANO_FOAM_LACE_URI, isMobileDev);
  const capNormalTex = loadNanoPbrTex(NANO_OCEAN_NORMAL_URI, isMobileDev);
  const splitSkyTex = isMobileDev ? dummyTexW : (() => {
    const t = new THREE.TextureLoader().load(NANO_SPLIT_SKY_URI);
    t.wrapS = THREE.ClampToEdgeWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.minFilter = THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  })();
  const microChopTex = isMobileDev ? dummyTexW : loadNanoPbrTex(NANO_MICRO_CHOP_NORMAL_URI, isMobileDev);
  const airSkyTex = (() => {
    const t = new THREE.TextureLoader().load(NANO_AIR_SKY_URI);
    t.wrapS = THREE.ClampToEdgeWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.minFilter = THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  })();

  const domeGeo = new THREE.SphereGeometry(310, 32, 20);
  const domeMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      ...KELP_UNIFORMS,
      uSurfaceY: { value: SURFACE_Y },
      uSplitSkyTex: { value: splitSkyTex },
      uAirSkyTex: { value: airSkyTex },
      uInvViewProj: { value: new THREE.Matrix4() },
      uFftOcean: { value: fftOcean.texture },
      uWaveScale: { value: 1.12 },
      uFftDomains: { value: new THREE.Vector3(fftOcean.L, fftOcean.L2, fftOcean.L3) },
    },
    vertexShader: /* glsl */ `
      ${UNDERWATER_GLSL_COMMON}
      uniform float uSurfaceY;
      out vec3 vWorldDir;
      out float vWorldY;
      out vec4 vClipPos;
      out vec3 vDomeUnderCol;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        wp.x += cameraPosition.x;
        wp.z += cameraPosition.z;
        vWorldDir = normalize(wp.xyz - cameraPosition);
        vWorldY = wp.y;
        vDomeUnderCol = (cameraPosition.y < uSurfaceY - 2.6) ? finishOut(getWaterVolumeColor(vWorldDir)) : vec3(0.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
        if (cameraPosition.y < uSurfaceY - 2.6) gl_Position = gl_Position.xyww;
        vClipPos = gl_Position;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}
      ${FFT_OCEAN_GLSL}
      uniform float uSurfaceY;
      uniform sampler2D uSplitSkyTex;
      uniform sampler2D uAirSkyTex;
      uniform mat4 uInvViewProj;
      in vec3 vWorldDir;
      in float vWorldY;
      in vec4 vClipPos;
      in vec3 vDomeUnderCol;
      out vec4 fragColor;
      void main() {
        if (cameraPosition.y < uSurfaceY - 2.6) {
          fragColor = vec4(vDomeUnderCol, 1.0);
          return;
        }
        vec3 dir = normalize(vWorldDir);
        vec2 sUvDome = (vClipPos.xy / max(vClipPos.w, 1e-5)) * 0.5 + 0.5;
        vec4 nearClipD = uInvViewProj * vec4(sUvDome * 2.0 - 1.0, -0.6665, 1.0);
        vec3 nearPosD = nearClipD.xyz / max(nearClipD.w, 1e-5);
        vec3 wNearD = sampleNoaaFftOcean(nearPosD.xz, 1.0);
        GerstnerResult gwNearD = evalGerstnerGravityWaves(nearPosD.xz, uTime, 0.96, 0.20);
        float nearWdD = nearPosD.y - (uSurfaceY + wNearD.x * 1.15 + gwNearD.disp.y);
        float airMask = smoothstep(-0.0012, 0.0012, nearWdD);
        vec3 waterCol = (airMask < 0.995) ? getWaterVolumeColor(dir) : vec3(0.0);
        vec3 procSky  = (airMask > 0.005) ? evalCoastalDaySky(vec3(dir.x, max(0.0, dir.y), dir.z), true) : vec3(0.0);
        vec3 skyCol   = procSky;
        if (airMask > 0.005) {
          // ONE unified sunlit coastal cumulus/cirrus sky across Air, Split, and Underwater!
          // Smooth zenith & azimuth feathering into procedural azure sky kills portrait mobile UV-clamp streaks!
          float az = atan(dir.x, -dir.z);
          float elev = asin(clamp(dir.y, 0.0, 1.0));
          float skyU = clamp(az / 1.56 + 0.50, 0.005, 0.995);
          float skyV = clamp(elev / 0.36, 0.005, 0.985);
          float azFade = 1.0 - smoothstep(0.64, 0.92, abs(az));
          float zenithFade = 1.0 - smoothstep(0.24, 0.35, elev);
          float photoMask = azFade * zenithFade;
          vec3 rawSky = texture(uSplitSkyTex, vec2(skyU, skyV)).rgb;
          vec3 ySky = clamp(rawSky * 0.99, vec3(0.0), vec3(0.95));
          vec3 aA = 2.51 - 2.43 * ySky;
          vec3 bA = 0.03 - 0.59 * ySky;
          vec3 cA = -0.14 * ySky;
          vec3 gradedSky = (-bA + sqrt(max(vec3(0.0), bA * bA - 4.0 * aA * cA))) / (2.0 * max(aA, vec3(1e-4)));
          // Warm coastal sun glow matching uSunDir
          float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
          float sunGlow = pow(sunDot, 120.0) * 1.45 + pow(sunDot, 14.0) * 0.24;
          gradedSky += vec3(1.10, 1.04, 0.90) * sunGlow;
          skyCol = mix(procSky, gradedSky * uSunIntensity, photoMask * 0.94);
          // Soft coastal atmospheric horizon mist so sky meets ocean without a ruler-sharp cut
          float horizMist = exp(-max(0.0, dir.y) * 20.0);
          vec3 mistCol = vec3(0.76, 0.85, 0.90) * uSunIntensity;
          skyCol = mix(skyCol, mistCol, horizMist * 0.58);
        }
        fragColor = vec4(finishOut(mix(waterCol, skyCol, airMask)), 1.0);
      }
    `,
  });
  if (isMobileDev) {
    domeMat.depthTest = true;
    domeMat.depthFunc = THREE.LessEqualDepth;
  }
  const domeMesh = new THREE.Mesh(domeGeo, domeMat);
  domeMesh.renderOrder = isMobileDev ? 15 : -10;
  domeMesh.frustumCulled = false;
  domeMesh.matrixAutoUpdate = false;
  domeMesh.updateMatrix();
  domeMesh.layers.enable(1);
  group.add(domeMesh);

  // Direct mobile-safe sky dome (depthTest/depthWrite false -> zero FBO blit black sky on Adreno/Mali)
  const directSkyMat = domeMat.clone();
  directSkyMat.depthTest = false;
  directSkyMat.depthWrite = false;
  const directSkyMesh = new THREE.Mesh(domeGeo, directSkyMat);
  directSkyMesh.renderOrder = -10;
  directSkyMesh.frustumCulled = false;
  directSkyMesh.matrixAutoUpdate = false;
  directSkyMesh.updateMatrix();

  const OCEAN_SIZE = 740.0;
  const oceanSegs = isMobileDev ? 36 : 96;
  const surfGeo = new THREE.PlaneGeometry(OCEAN_SIZE, OCEAN_SIZE, oceanSegs, oceanSegs);
  surfGeo.rotateX(-Math.PI * 0.5);
  const pos = surfGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const nx = pos.getX(i) / (OCEAN_SIZE * 0.5);
    const nz = pos.getZ(i) / (OCEAN_SIZE * 0.5);
    const x = Math.sign(nx) * Math.pow(Math.abs(nx), 2.75) * (OCEAN_SIZE * 0.5);
    const z = Math.sign(nz) * Math.pow(Math.abs(nz), 2.75) * (OCEAN_SIZE * 0.5);
    pos.setX(i, x);
    pos.setY(i, SURFACE_Y);
    pos.setZ(i, z);
  }
  pos.needsUpdate = true;

  const surfMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: true,
    // Identical RGB alpha-blending, while writing 0.0 into postRT.a to tag exact surfMesh pixels for zero-ghost dome-port meniscus!
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendEquationAlpha: THREE.AddEquation,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.ZeroFactor,
    uniforms: {
      ...KELP_UNIFORMS,
      uSurfaceY:       { value: SURFACE_Y },
      uFftOcean:       { value: fftOcean.texture },
      uWaveScale:      { value: 1.12 },
      uFftDomains:     { value: new THREE.Vector3(fftOcean.L, fftOcean.L2, fftOcean.L3) },
      tUnderwaterRefl: { value: underwaterReflTex },
      uReflMatrix:     { value: new THREE.Matrix4() },
      uHasRefl:        { value: underwaterReflTex ? 1.0 : 0.0 },
      uInvViewProj:    { value: new THREE.Matrix4() },
      uWaterSim:       { value: waterSimTex },
      uSimBounds:      { value: simBounds },
      uHasSim:         { value: waterSimTex ? 1.0 : 0.0 },
      uFoamLaceTex:    { value: foamLaceTex },
      uCapNormalTex:   { value: capNormalTex },
      uMicroChopTex:   { value: microChopTex },
      tRefract:        { value: refractTex },
      tRefractDepth:   { value: refractDepthTex },
      uHasRefract:     { value: (refractTex && refractDepthTex) ? 1.0 : 0.0 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uCurrentStr;
      uniform float uSurfaceY;
      uniform mat4 uReflMatrix;
      uniform sampler2D uWaterSim;
      uniform vec4 uSimBounds;
      uniform float uHasSim;
      uniform sampler2D uFoamLaceTex;
      ${FFT_OCEAN_GLSL}

      out vec3 vWorldPos;
      out vec3 vGeoNormal;
      out vec4 vReflClip;
      out float vWaveH;
      out vec2 vSimUv;
      out vec4 vClipPos;
      out float vJacobian;

      void main() {
        // Keep the ultra-dense inner mesh core centered on the camera (zero split-view near-plane clip!)
        vec2 camSnap = cameraPosition.xz;
        vec3 p = vec3(position.x + camSnap.x, position.y, position.z + camSnap.y);
        float distCam = length(p.xz - cameraPosition.xz);
        float hFade = (1.0 - smoothstep(62.0, 225.0, distCam)) * clamp(uCurrentStr, 0.3, 1.8);
        float medW = 1.0 - smoothstep(38.0, 138.0, distCam);

        vec2 simUv = vec2(
          (p.x - uSimBounds.x) * uSimBounds.z + 0.5,
          0.5 - (p.z - uSimBounds.y) * uSimBounds.w
        );
        vSimUv = simUv;
        float inSim = uHasSim * step(0.01, simUv.x) * step(simUv.x, 0.99) * step(0.01, simUv.y) * step(simUv.y, 0.99);
        float simH = (inSim > 0.5) ? texture(uWaterSim, clamp(simUv, vec2(0.01), vec2(0.99))).r * 0.22 : 0.0;

        vec3 w0 = sampleNoaaFftOcean(p.xz, medW);
        GerstnerResult gw = evalGerstnerGravityWaves(p.xz, uTime, 0.96 * hFade, distCam);
        float isSplitV = 0.0; // Unified physical ocean heightfield
        // Split-only: keep left/near wave strictly BELOW the flat horizon (zero tall teal wall!) while exposing receding multi-scale 3D swells!
        float splitFarFlat = 1.0 - smoothstep(24.0, 58.0, distCam);
        float splitLeftSafe = mix(1.0, 0.58, smoothstep(2.2, 10.0, distCam) * smoothstep(2.0, -3.5, p.x));
        // Broad organic 3D rolling swells + secondary diagonal wavelets (zero flat horizontal striping!)
        float splitWaveBoost = mix(1.0, mix(0.32, 0.24, smoothstep(4.0, 24.0, distCam)) * splitLeftSafe * splitFarFlat, isSplitV);
        float swellEnv = smoothstep(0.6, 3.4, distCam) * (1.0 - smoothstep(30.0, 62.0, distCam)) * isSplitV;
        float ph1 = p.z * 0.38 + p.x * 0.22 + uTime * 0.40 + 0.45;
        float ph2 = p.z * 0.26 - p.x * 0.21 + uTime * 0.28 - 0.65;
        float ph3 = p.z * 0.78 + p.x * 0.54 - uTime * 0.52 + 1.10;
        float splitSwellY = (0.19 * sin(ph1) + 0.12 * sin(ph2) + 0.055 * sin(ph3)) * swellEnv;
        // Strong near-foreground rolling wave normal sculpting so left trough alternates sharply between dark-teal ridges & crisp silver-blue reflections!
        float nearBoost = mix(1.55, 1.0, smoothstep(1.5, 8.5, distCam));
        vec2 splitSwellGrad = (0.22 * cos(ph1) * vec2(0.22, 0.38) + 0.14 * cos(ph2) * vec2(-0.21, 0.26) + 0.075 * cos(ph3) * vec2(0.54, 0.78)) * swellEnv * 3.65 * nearBoost;
        // TRUE SINGLE-SURFACE SPLIT WAVE CREST: with 8+ ultra-dense vertex rows in dz = 0.18..3.7m, the single 3D water mesh
        // crests right at the dome port and rolls smoothly down into a natural 3D wave trough (vUv.y ~ 0.485), then rises
        // seamlessly back into the receding ocean swells — exposing its REAL 3D BACKSIDE (!gl_FrontFacing) below the meniscus!
        float dxCam = p.x - cameraPosition.x;
        float dzCam = -(p.z - cameraPosition.z); // positive in front of camera (-z)
        float frontMask = smoothstep(0.08, 0.95, dzCam);
        float crestProfileX = smoothstep(-2.35, 0.35, dxCam);
        // Smooth, wide S-curve 3D dome-port wave crest & trough (meets left meniscus cleanly with ZERO kink & drops trough fold below Snell dissolve!)
        float camAnchorDecay = 1.0 - smoothstep(1.9, 5.4, dzCam);
        float camAnchorY = (cameraPosition.y - uSurfaceY) * camAnchorDecay;
        float nearRawDamp = mix(1.0, smoothstep(0.65, 3.0, dzCam), isSplitV);
        float crestDecay = exp(-max(0.0, dzCam - 0.10) * 1.60) * smoothstep(-0.45, 0.04, dzCam);
        float domeCrest  = mix(-0.18, 0.112, crestProfileX) * crestDecay;
        // Smooth far-left meniscus seat (pulls left foreground down to meet left meniscus with zero floating gap or kink! Box 4!)
        float leftMenSeat = -0.26 * (1.0 - crestProfileX) * (1.0 - smoothstep(1.8, 5.8, dzCam));
        // Closer 3D wave trough (center dz=1.65m, -0.58..-0.46m) keeps the 3D fold well below vUv.y=0.50 (at vUv.y ~ 0.36)
        // AND puts the entire TIR ceiling at dz=0.24..1.15m IN FRONT of foreground kelp fronds (kills x=0.82/0.97 clipping specks via hardware depthTest! Loop 153 Box 4!)
        float tNorm = (dzCam - 1.48) / 1.02;
        float troughExp = exp(-tNorm * tNorm);
        float troughWaveUndul = 0.062 * sin(p.x * 1.65 + uTime * 0.55)
                              + 0.035 * cos(p.x * 3.45 - p.z * 1.35 - uTime * 0.72)
                              + w0.x * 0.24;
        float troughAmp = mix(-0.56, -0.45, crestProfileX) + troughWaveUndul;
        float nearTrough = troughAmp * troughExp * frontMask;
        float splitSingleWave = (camAnchorY + domeCrest + leftMenSeat + nearTrough) * isSplitV;
        float dCrest_ddz  = -1.60 * domeCrest;
        float dTrough_ddz = troughAmp * troughExp * (-2.0 * tNorm / 1.02) * frontMask;
        vec2 splitSingleGrad = vec2(0.0, -(dCrest_ddz + dTrough_ddz)) * isSplitV;
        float rawDy = ((w0.x * 1.15 * hFade + gw.disp.y) * splitWaveBoost + splitSwellY) * nearRawDamp;
        float dy = mix(rawDy, min(rawDy, 0.175), isSplitV) + splitSingleWave;
        float nearExact = smoothstep(0.35, 2.2, distCam);
        float domeSloshV = (0.015 * sin(p.x * 7.2 + p.z * 4.5 + uTime * 1.15)
                          + 0.008 * cos(p.x * 15.8 - p.z * 8.4 - uTime * 1.65)
                          + 0.004 * sin(p.x * 29.0 + uTime * 2.1)) * (1.0 - smoothstep(0.45, 1.85, distCam));
        vec2 dHoriz = (-w0.yz * 0.72 * hFade + gw.disp.xz) * nearExact;
        vec2 totGrad = (w0.yz * 1.22 * hFade + gw.grad) * mix(1.0, splitWaveBoost, 0.72) + splitSwellGrad + splitSingleGrad;
        vec3 displaced = vec3(p.x + dHoriz.x, uSurfaceY + dy + domeSloshV + simH * nearExact, p.z + dHoriz.y);
        vWaveH = dy + simH;
        vJacobian = gw.jacobian;
        vGeoNormal = normalize(vec3(-totGrad.x, 1.0, -totGrad.y));

        vec4 wp = modelMatrix * vec4(displaced, 1.0);
        vWorldPos = wp.xyz;
        vReflClip = uReflMatrix * vec4(wp.x, uSurfaceY, wp.z, 1.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
        vClipPos = gl_Position;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}
      ${FFT_OCEAN_GLSL}

      uniform sampler2D tUnderwaterRefl;
      uniform float uHasRefl;
      uniform mat4 uInvViewProj;
      uniform float uCurrentStr;
      uniform float uSurfaceY;
      uniform sampler2D uWaterSim;
      uniform float uHasSim;
      uniform sampler2D uFoamLaceTex;
      uniform sampler2D uCapNormalTex;
      uniform sampler2D uMicroChopTex;

      uniform sampler2D tRefract;
      uniform sampler2D tRefractDepth;
      uniform float uHasRefract;
      in vec3 vWorldPos;
      in vec3 vGeoNormal;
      in vec4 vReflClip;
      in float vWaveH;
      in vec2 vSimUv;
      in vec4 vClipPos;
      in float vJacobian;

      float linearizeWaterDepth(float d) {
        float nearP = 0.2, farP = 420.0;
        return (2.0 * nearP * farP) / (farP + nearP - (d * 2.0 - 1.0) * (farP - nearP));
      }
      out vec4 fragColor;

      // Acerola / GodotOceanWaves (GDC 2019 Atlas) roughness-modulated Schlick Fresnel (eliminates waxy distant sheen!)
      float evalAtlasRoughFresnel(float cosThetaI, float rough) {
        float ci = clamp(cosThetaI, 0.0, 1.0);
        float R0 = 0.02;
        float num = pow(max(1.0 - ci, 1e-4), 5.0 * exp(-2.69 * rough));
        return clamp(R0 + (1.0 - R0) * num / (1.0 + 22.7 * pow(max(rough, 1e-4), 1.5)), 0.02, 1.0);
      }

      // Smith masking-shadowing lambda (GodotOceanWaves / Acerola) for physically bounded GGX & SSS!
      float evalSmithLambda(float cosTheta, float alpha) {
        float c = clamp(cosTheta, 0.001, 0.9999);
        float a = c / max(alpha * sqrt(max(1e-4, 1.0 - c * c)), 1e-4);
        float a2 = a * a;
        return (a < 1.6) ? (1.0 - 1.259 * a + 0.396 * a2) / max(3.535 * a + 2.181 * a2, 1e-4) : 0.0;
      }

      // 3-cascade 2D IFFT Phillips/JONSWAP capillary normal field with crisp near-field micro-facets & clean far LOD
      vec2 evalCapillaryWaveGrad(vec2 xz, float t, float dist, float viewSlope) {
        float globalFade = 1.0 - smoothstep(95.0, 320.0, dist);
        if (globalFade <= 0.005) return vec2(0.0);

        const mat2 rotA = mat2(0.990,  0.139, -0.139, 0.990);
        const mat2 rotB = mat2(0.961, -0.276,  0.276, 0.961);
        const mat2 rotC = mat2(0.985,  0.174, -0.174, 0.985);

        // Nano Banana 3 512x512 seamless liquid-glass capillary normal map across 3 wind-aligned octaves
        vec2 uv1 = (rotA * xz) * vec2(0.078, 0.098) + vec2(t * 0.012, -t * 0.028);
        vec2 uv2 = (rotB * xz) * vec2(0.220, 0.275) + vec2(-t * 0.019, -t * 0.050);
        vec2 uv3 = (rotC * xz) * vec2(0.560, 0.680) + vec2(t * 0.026, -t * 0.072);

        float isSplit = 0.0; // Unified ocean normal spectrum
        // Distance-gated grazing foreshortening mip-LOD: crisp near-field capillary facets in Split & Air, zero far moire!
        float farGrazeW = smoothstep(7.0, 32.0, dist);
        float grazeLod = clamp(-log2(max(viewSlope, 0.06)) * 0.55, 0.0, 2.2) * farGrazeW;
        float lod1 = clamp(log2(max(dist * 0.055, 1.0)) + mix(-0.22, 0.35, farGrazeW) + grazeLod * 0.65, 0.0, 4.2);
        float lod2 = clamp(log2(max(dist * 0.145, 1.0)) + mix(-0.10, 0.45, farGrazeW) + grazeLod * 0.82, 0.0, 4.5);
        float lod3 = clamp(log2(max(dist * 0.250, 1.0)) + mix(-0.05, 0.68, farGrazeW) + grazeLod * 0.98, 0.0, 4.7);

        vec2 n1 = rotA * (textureLod(uCapNormalTex, uv1, lod1).xy * 2.0 - 1.0);
        vec2 n2 = rotB * (textureLod(uCapNormalTex, uv2, lod2).xy * 2.0 - 1.0);
        vec2 n3Air = rotC * (textureLod(uMicroChopTex, uv3 * 0.78, max(0.0, lod3 - 0.22)).xy * 2.0 - 1.0) * 1.05;
        vec2 n3 = mix(n3Air, n3Air * 0.12, isSplit);

        float fineW2 = 1.0 - smoothstep(18.0, 68.0, dist);
        float fineW3 = 1.0 - smoothstep(8.0, 46.0, dist);
        float nearAirBoost = mix(1.0 + 0.30 * (1.0 - smoothstep(4.0, 42.0, dist)), 1.0, isSplit);
        float gust   = 0.86 + 0.30 * sgNoise2(xz * 0.14 + vec2(t * 0.020, -t * 0.030));

        return (n1 * mix(0.80, 0.84, isSplit) + n2 * mix(0.64, 0.58, isSplit) * fineW2 + n3 * 0.42 * fineW3) * nearAirBoost * gust * globalFade;
      }

      float evalUnderwaterFresnel(float cosThetaI, float n1) {
        float n2 = 1.0;
        float ci = clamp(cosThetaI, 0.0, 1.0);
        float eta = n1 / n2;
        float sin2T = eta * eta * max(0.0, 1.0 - ci * ci);
        if (sin2T >= 1.0) return 1.0;
        float ct = sqrt(max(0.0, 1.0 - sin2T));
        float rs = (n1 * ci - n2 * ct) / max(n1 * ci + n2 * ct, 1e-5);
        float rp = (n1 * ct - n2 * ci) / max(n1 * ct + n2 * ci, 1e-5);
        return clamp(0.5 * (rs * rs + rp * rp), 0.02, 1.0);
      }

      void main() {
        vec3 toFrag = vWorldPos - cameraPosition;
        float dist = length(toFrag);
        vec3 rayDir = toFrag / max(dist, 0.0001);
        vec3 V = -rayDir;

        vec2 simN = vec2(0.0);
        float simWakeFoam = 0.0;
        bool renderAbove = gl_FrontFacing;
        float splitNearDelta = 0.0;
        if (cameraPosition.y < uSurfaceY - 2.2) {
          if (gl_FrontFacing) discard;
          renderAbove = false;
        } else {
          float simEdgeFade = uHasSim
            * smoothstep(0.01, 0.08, vSimUv.x) * smoothstep(0.99, 0.92, vSimUv.x)
            * smoothstep(0.01, 0.08, vSimUv.y) * smoothstep(0.99, 0.92, vSimUv.y);
          vec4 simSample = (simEdgeFade > 0.005) ? texture(uWaterSim, clamp(vSimUv, vec2(0.01), vec2(0.99))) : vec4(0.0);
          simN = simSample.ba * simEdgeFade;
          simWakeFoam = smoothstep(0.20, 0.52, length(simN) + max(0.0, simSample.r) * 0.55) * simEdgeFade;
          if (cameraPosition.y <= uSurfaceY + 1.5) {
            vec2 sUvOpt = (vClipPos.xy / max(vClipPos.w, 1e-5)) * 0.5 + 0.5;
            vec4 nearClipS = uInvViewProj * vec4(sUvOpt * 2.0 - 1.0, -0.6665, 1.0);
            vec3 nearPosS = nearClipS.xyz / max(nearClipS.w, 1e-5);
            vec3 wNearS = sampleNoaaFftOcean(nearPosS.xz, 1.0);
            GerstnerResult gwNearS = evalGerstnerGravityWaves(nearPosS.xz, uTime, 0.96, 0.25);
            float wlFadeS = 1.0 - smoothstep(0.35, 1.05, abs(cameraPosition.y - uSurfaceY));
            float domeSloshS = (0.015 * sin(nearPosS.x * 7.2 + nearPosS.z * 4.5 + uTime * 1.15)
                             + 0.008 * cos(nearPosS.x * 15.8 - nearPosS.z * 8.4 - uTime * 1.65)
                             + 0.004 * sin(nearPosS.x * 29.0 + uTime * 2.1)
                             + 0.022 * smoothstep(-0.02, 0.22, nearPosS.x - cameraPosition.x)) * wlFadeS;
            float nearWd = nearPosS.y - (uSurfaceY + wNearS.x * 1.15 + gwNearS.disp.y + domeSloshS);
            if (nearWd > 0.0012 && !gl_FrontFacing) {
              if (dist < 14.0) { renderAbove = true; } else { discard; }
            }
            if (nearWd < -0.0012 && gl_FrontFacing) discard;
            splitNearDelta = nearWd;
          } else if (!gl_FrontFacing) {
            discard;
          }
        }

        if (renderAbove) {
          // =====================================================================
          // PASS 12: CARIBBEAN JEWEL-TONE OPTICS + CREST NORMAL MAPPING & LACY FOAM
          // Crisp 48-harmonic capillary spectrum normal map (zero blobs!) +
          // luminous turquoise-aqua shallow reef -> sapphire outer swells +
          // backlit emerald wave-crest SSS + delicate R8 Voronoi lacy whitecaps
          // =====================================================================
          float distFade = 1.0 - smoothstep(64.0, 235.0, dist);
          float medWN    = 1.0 - smoothstep(42.0, 148.0, dist);
          vec3 geoN      = normalize(vGeoNormal);
          if (geoN.y < 0.0) geoN = -geoN;

          // Stage 7: Vertex-only distant normals (0 fragment FFT fetches beyond 92m!)
          float fragFftW = 1.0 - smoothstep(60.0, 125.0, dist);
          vec3 wCont     = (fragFftW > 0.01) ? sampleNoaaFftOcean(vWorldPos.xz, medWN) : vec3(vWaveH / 1.62, -geoN.x / 1.68, -geoN.z / 1.68);
          GerstnerResult gwF = GerstnerResult(vec3(0.0), vec2(0.0), vJacobian);
          if (fragFftW > 0.01) {
            gwF = evalGerstnerGravityWaves(vWorldPos.xz, uTime, 0.96 * distFade, dist);
          }
          vec2 contGrad  = wCont.yz * 1.08 * distFade + gwF.grad;
          vec3 contN     = (fragFftW > 0.01) ? normalize(vec3(-contGrad.x, 1.0, -contGrad.y)) : geoN;

          // Macro gravity + Gerstner swell normal + silky fine-rippled mipmapped capillary micro-facets
          float isSplitCam = 0.0; // Unified ocean surface shading
          vec3 macroN = normalize(mix(geoN, contN, clamp(fragFftW * 1.15, 0.0, 1.0)) + vec3(simN.x * 1.15, 0.0, simN.y * 1.15));
          vec2 capG   = evalCapillaryWaveGrad(vWorldPos.xz, uTime, dist, max(abs(rayDir.y), 0.06));
          // Organic glassy wavelets in Split View (breaks up uniform horizontal striping without looking choppy!)
          float capGain = mix(0.92, 0.18, smoothstep(16.0, 110.0, dist));
          vec3 microN = normalize(macroN + vec3(-capG.x * capGain, 0.0, -capG.y * capGain));
          float grazeDamp = mix(0.76, 1.0, smoothstep(0.02, 0.22, max(dot(macroN, V), 0.0)));
          vec3 N      = normalize(vec3(microN.x * grazeDamp, max(0.32, microN.y), microN.z * grazeDamp));

          // Stage 7: LEAN / Toksvig sub-pixel normal variance -> roughness filtering
          vec3 dNdx = dFdx(N);
          vec3 dNdy = dFdy(N);
          float toksvigVar = clamp(dot(dNdx, dNdx) + dot(dNdy, dNdy), 0.0, 0.45);

          float NdotV = max(dot(N, V), 0.001);
          float NdotL = max(dot(N, uSunDir), 0.001);
          float macroNdotV = max(dot(macroN, V), 0.001);
          float surfRough = clamp(mix(0.012, 0.088, smoothstep(10.0, 175.0, dist)) + sqrt(toksvigVar) * 0.18, 0.012, 0.20);
          float F = evalAtlasRoughFresnel(NdotV, surfRough);
          float viewMask  = evalSmithLambda(NdotV, max(0.04, surfRough));
          float lightMask = evalSmithLambda(NdotL, max(0.04, surfRough));
          float smithG    = 1.0 / (1.0 + viewMask + lightMask);
          vec3 refrDir    = refract(-V, macroN, 1.0 / 1.333);

          // Glossy Fresnel sky reflection with rich dark-teal wave-trough self-reflection (eliminates milky Split sheet!)
          vec3 reflDirRaw = reflect(-V, N);
          vec3 reflDirSky = vec3(reflDirRaw.x, max(reflDirRaw.y, 0.055), reflDirRaw.z);
          vec3 skySample = evalSkyReflection(reflDirSky) * mix(0.72, 1.00, smoothstep(0.05, 0.34, reflDirSky.y));
          float selfReflMask = mix(0.16, 1.0, smoothstep(-0.20, 0.16, reflDirRaw.y));
          vec3 troughSelfRefl = mix(vec3(0.003, 0.036, 0.056), vec3(0.002, 0.024, 0.042), smoothstep(0.0, 0.45, 1.0 - max(V.y, 0.0))) * uSunIntensity;
          vec3 skyRefl = mix(troughSelfRefl, skySample * 0.92, selfReflMask);

          // Subtle drifting cloud shadows
          vec2 cloudShadowUv = (vWorldPos.xz + uSunDir.xz * (85.0 / max(0.25, uSunDir.y))) * 0.0085 + vec2(uTime * 0.006, -uTime * 0.003);
          float cloudCover = smoothstep(0.50, 0.82, sgNoise2(cloudShadowUv));
          float sunVis = mix(1.0, 0.68, cloudCover * 0.55);

          // Radiant Caribbean turquoise-aqua shallow reef water -> deep sapphire-cerulean offshore swells
          float waveElev = mix(vWaveH, wCont.x * 1.56 * distFade, 0.65 * fragFftW);
          vec2 bedXZ = vWorldPos.xz + refrDir.xz * (9.5 / max(0.32, -refrDir.y));
          float cxB = sin(bedXZ.y * 0.085 + 0.45) * 1.85 + cos(bedXZ.y * 0.042 - 0.8) * 0.95;
          float corridorDist = abs(bedXZ.x - cxB);
          float bedY = smoothstep(2.6, 12.0, corridorDist) * 0.85
                     + sin(bedXZ.x * 0.14 + bedXZ.y * 0.11) * 0.15
                     + smoothstep(-16.0, -52.0, bedXZ.y) * 0.65;
          float optDepth = mix(9.6, 1.8, smoothstep(-0.45, 0.45, waveElev)) / max(0.32, -refrDir.y);
          float shelfDrop = smoothstep(28.0, 175.0, dist);
          vec3 beerVol = exp(-uSigma * (optDepth + shelfDrop * 9.5) * 1.02);
          float slopeShade = mix(0.64, 0.54, smoothstep(8.0, 48.0, dist)) + 0.40 * max(dot(macroN, uSunDir), 0.0);

          vec3 deepSapphire  = vec3(0.003, 0.030, 0.054);
          vec3 midTurquoise  = vec3(0.007, 0.082, 0.092);
          vec3 crystalAqua   = vec3(0.014, 0.132, 0.120);
          float farDeep = smoothstep(18.0, 145.0, dist);
          vec3 nearTroughTeal = mix(vec3(0.004, 0.046, 0.066), deepSapphire, smoothstep(14.0, 105.0, dist));
          float nearTame = smoothstep(4.0, 16.0, dist);
          float crestGate = smoothstep(0.06, 0.42, waveElev);
          vec3 waterBody = mix(nearTroughTeal, midTurquoise, clamp(pow(max(beerVol.g, 1e-4), 1.55) * mix(0.28, 0.52, nearTame) * (0.28 + 0.72 * crestGate) * (1.0 - farDeep * 0.82), 0.0, 1.0));
          waterBody = mix(waterBody, crystalAqua, clamp(pow(max(beerVol.r, 1e-4), 2.15), 0.0, 1.0) * mix(0.10, 0.24, nearTame) * crestGate * (1.0 - farDeep * 0.86));
          // In Split View, deep weighty slate-teal wave troughs (#1D4552-#2E5D6B) contrasting sharply with silver-white Fresnel sky reflections
          // Rich dark slate-teal swell front troughs (#12303B) contrasting with silky sky-reflective backs!
          float splitTroughSlope = smoothstep(-0.08, 0.26, N.z);
          float splitFaceShade = mix(0.16, 1.15, clamp(dot(N, uSunDir) * 0.5 + 0.5, 0.0, 1.0)) * mix(1.0, 0.36, splitTroughSlope);
          vec3 splitBody = mix(vec3(0.008, 0.028, 0.038), vec3(0.016, 0.044, 0.058), smoothstep(8.0, 48.0, dist));
          waterBody = mix(waterBody, splitBody * splitFaceShade, isSplitCam * 0.96);
          float capShade = clamp(0.84 + 0.28 * dot(N, uSunDir), 0.74, 1.18);
          // Translucent glassy emerald-teal troughs (no heavy dark-navy crush in bottom-right!)
          waterBody *= mix(0.68, 1.24, smoothstep(-0.34, 0.44, waveElev)) * slopeShade * capShade * sunVis * uSunIntensity;

          // Sunlit carbonate reef sand bounce glowing through shallow near-camera water
          float shallowMask = (1.0 - smoothstep(10.0, 44.0, dist)) * (1.0 - smoothstep(4.0, 20.0, corridorDist));
          if (shallowMask > 0.02) {
            float bedCaustic = dot(sampleWorldCaustics(vec3(bedXZ.x, bedY, bedXZ.y), uTime), vec3(0.333)) * 0.35;
            vec3 sandBounce = vec3(0.09, 0.44, 0.48) * (1.0 + bedCaustic) * beerVol * shallowMask * sunVis * uSunIntensity;
            float kelpShadowCue = smoothstep(0.32, 0.72, sgNoise2(bedXZ * 0.55 + vec2(1.4, -2.1))) * (1.0 - smoothstep(4.0, 15.0, dist)) * (1.0 - isSplitCam);
            waterBody = mix(waterBody + sandBounce * 0.10, vec3(0.014, 0.048, 0.022), kelpShadowCue * 0.58);
          }

          // Broad luminous mint-turquoise / pale-aqua subsurface sheen across mid-ground wave faces
          float waveCrest = smoothstep(0.10, 0.50, waveElev);
          float upperLip  = smoothstep(0.16, 0.52, waveElev);
          float faceSlope = clamp(1.0 - macroN.y, 0.0, 1.0);
          float faceSteep = smoothstep(0.06, 0.32, length(macroN.xz));
          vec3 sssLightDir = normalize(vec3(uSunDir.x, uSunDir.y * 0.38, uSunDir.z) + macroN * 0.50);
          float cosBack = clamp(dot(V, -sssLightDir), 0.0, 1.0);
          float backScatter = pow(max(cosBack, 1e-4), 2.2) * 1.05 + pow(max(cosBack, 1e-4), 5.0) * 1.25;
          float faceTrans = pow(max(clamp(dot(macroN, uSunDir) * 0.5 + 0.5, 0.0, 1.0), 1e-4), 1.45) * (0.35 + 0.65 * (1.0 - macroNdotV));
          float atlasK1 = max(0.0, waveElev + 0.08) * pow(max(dot(uSunDir, -V), 1e-4), 3.0) * pow(max(0.5 - 0.5 * dot(uSunDir, macroN), 1e-4), 2.0) / (1.0 + lightMask);
          vec3 sssAqua = vec3(0.006, 0.26, 0.28);
          vec3 sssApex = vec3(0.028, 0.50, 0.48);
          float sssDistFade = 1.0 - smoothstep(22.0, 105.0, dist);
          float tightCrest = pow(max(waveCrest, 1e-4), 2.35);
          float sssAmt = (tightCrest * (0.26 * faceTrans + 0.84 * backScatter) + faceSlope * tightCrest * 0.65 + upperLip * faceSteep * backScatter * 0.58 + atlasK1 * 0.70) * sssDistFade * sunVis * uSunIntensity;
          vec3 waveSSS = mix(sssAqua, sssApex, clamp(pow(max(waveCrest, 1e-4), 1.95) + upperLip * 0.38, 0.0, 1.0)) * sssAmt * mix(0.46, 0.32, isSplitCam);

          // REAL-LIFE OPTICAL WATER SPECULAR: crisp mirror sun-disc glints + razor-tight liquid GGX (ZERO plastic Phong blobs!)
          vec3 H = normalize(uSunDir + V);
          float NdotH = max(dot(N, H), 0.0);
          vec3 R_sun = reflect(-V, N);
          float cosSunRefl = max(dot(R_sun, uSunDir), 0.0);
          // Crisp liquid water micro-roughness (pinpoint diamond glints, zero broad blurry oval!)
          float baseGgxRough = mix(0.0016, 0.013, smoothstep(8.0, 175.0, dist));
          float ggxRough = sqrt(baseGgxRough * baseGgxRough + toksvigVar * 0.11);
          float ggxA = ggxRough * ggxRough;
          float a2 = ggxA * ggxA;
          float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
          float ggxNdf = a2 / max(3.14159265 * denom * denom, 1e-7);
          float rawSpec = (F * smithG * ggxNdf) / max(4.0 * NdotV * NdotL + 0.12, 0.12) * 0.007;
          float specGlint = rawSpec / (1.0 + rawSpec * 0.65);
          vec2 sUvEarly = (vClipPos.xy / max(vClipPos.w, 1e-5)) * 0.5 + 0.5;
          float botEdgeFade = smoothstep(0.0, 0.025, sUvEarly.y);
          // Razor-crisp pinpoint liquid sun glitter (kills blurry white specular smears in Split & Air!)
          float nearQuiet = smoothstep(4.2, 11.5, dist);
          float sunDiscRefl = smoothstep(0.9994, 0.99996, cosSunRefl) * (1.15 + 3.60 * F) * smithG;
          float airGlitterCorridor = exp(-pow((sUvEarly.x - 0.56) / 0.16, 2.0));
          float ribbonGlint = pow(max(NdotH, 1e-4), 480.0) * (0.52 + 1.35 * F) * smithG * (1.0 - smoothstep(18.0, 110.0, dist)) * (0.35 + 1.45 * airGlitterCorridor) * (1.0 - isSplitCam);
          float tightSparkle = pow(max(NdotH, 1e-4), 1150.0) * (0.48 + 1.40 * F) * smithG * (0.15 + 1.85 * airGlitterCorridor) * (1.0 - smoothstep(95.0, 210.0, dist)) * (1.0 - isSplitCam * 0.85);
          float airCenterPath = mix(0.24, 2.25, exp(-pow((sUvEarly.x - 0.52) / 0.12, 2.0)));
          float splitFarKill = 1.0 - smoothstep(14.0, 32.0, dist) * isSplitCam;
          float horizGlitter = pow(max(NdotH, 1e-4), 760.0) * smoothstep(20.0, 78.0, dist) * (1.0 - smoothstep(140.0, 260.0, dist)) * (0.42 + 1.25 * F) * smithG * mix(airCenterPath, 0.15, isSplitCam) * splitFarKill;
          float sunAzAlign = max(dot(normalize(vec2(rayDir.x, rayDir.z)), normalize(vec2(uSunDir.x, uSunDir.z))), 0.0);
          float airHorizBand = pow(sunAzAlign, 36.0) * smoothstep(55.0, 185.0, dist) * (1.0 - smoothstep(235.0, 310.0, dist));
          // Compact white-gold horizon sun core aligned directly above the right crest (x = 0.735) + crisp downward-tapering diamond V-column!
          float splitSunAxisCore = exp(-pow((sUvEarly.x - 0.735) / 0.015, 2.0)) * isSplitCam;
          float splitSunAxisMid  = exp(-pow((sUvEarly.x - 0.735) / 0.028, 2.0)) * isSplitCam;
          float splitSunAxisWide = exp(-pow((sUvEarly.x - 0.735) / 0.052, 2.0)) * isSplitCam;
          float splitHorizEdge   = smoothstep(115.0, 235.0, dist);
          float splitSparkTaper  = smoothstep(28.0, 96.0, dist);
          float splitTokDamp = 1.0 / (1.0 + toksvigVar * 0.50);
          vec2 glitN1 = (textureLod(uCapNormalTex, vWorldPos.xz * 1.35 + vec2(uTime * 0.04, -uTime * 0.06), 0.0).xy * 2.0 - 1.0) * 0.34;
          vec2 glitN2 = (textureLod(uMicroChopTex, vWorldPos.xz * 3.10 - vec2(uTime * 0.05, uTime * 0.07), 0.0).xy * 2.0 - 1.0) * 0.28;
          vec3 Nglit = normalize(vec3(N.x + glitN1.x + glitN2.x, max(0.38, N.y), N.z + glitN1.y + glitN2.y));
          float NdotHGlit = max(dot(Nglit, H), 0.0);
          float fN1 = sgNoise2(vWorldPos.xz * 2.85 + vec2(uTime * 0.22, -uTime * 0.30));
          float fN2 = sgNoise2(vWorldPos.xz * 7.40 - vec2(uTime * 0.35, uTime * 0.18));
          float sparkleCluster = smoothstep(0.46, 0.86, fN1 * 0.56 + fN2 * 0.44);
          float diamondPinpoint = smoothstep(0.64, 0.90, fN1 * 0.40 + fN2 * 0.60);
          // Compact radiant white-gold core right on the horizon line (zero wide bar!)
          float horizHotCore = (0.28 + 2.10 * sparkleCluster + 4.20 * diamondPinpoint) * splitHorizEdge * splitSunAxisCore * 4.4;
          // Crisp discrete diamond sparkles cascading downward toward the crest
          float splitHorizSpark = (pow(max(NdotHGlit, 1e-4), 460.0) * 210.0 + pow(max(NdotHGlit, 1e-4), 1400.0) * 840.0) * (0.12 + 1.85 * diamondPinpoint) * splitSparkTaper * splitTokDamp;
          float forwardColumn = (2.80 * pow(diamondPinpoint, 1.65)) * splitSparkTaper * splitSunAxisMid * 2.25;
          float splitSparkle = min((splitHorizSpark * (1.55 + 3.60 * F) * smithG * splitSunAxisWide + horizHotCore + forwardColumn), 20.0);
          float splitNoNearBlob = mix(1.0, smoothstep(26.0, 52.0, dist), isSplitCam);
          float airHorizSpark = airHorizBand * (0.32 + 1.85 * sparkleCluster + 2.40 * diamondPinpoint) * (0.45 + 0.55 * F);
          float totalGlint = (specGlint * mix(0.26, 0.015, isSplitCam) + sunDiscRefl * mix(0.78, 0.55, isSplitCam) * splitNoNearBlob * mix(1.0, splitSunAxisWide, isSplitCam) + ribbonGlint + tightSparkle + horizGlitter + airHorizSpark + splitSparkle) * botEdgeFade;
          vec3 sunGleam = mix(vec3(1.22, 1.15, 1.04), vec3(1.52, 1.44, 1.26), isSplitCam) * (totalGlint / (1.0 + totalGlint * 0.18)) * sunVis * uSunIntensity;

          // STAGE 4 WATER DYNAMICS: Jacobian Breaking Crests + Persistent Trailing Foam Lifecycle + Air Entrainment + Langmuir Streaks!
          float jacobian = mix(vJacobian, gwF.jacobian, 0.65 * fragFftW);
          float slopeMag = length(contGrad);
          float breakFade = 1.0 - smoothstep(34.0, 145.0, dist);

          // Fast advected trailing foam memory (0 extra Gerstner trig loops per pixel -> huge mobile GPU shading win!)
          float trailLag1 = 0.0;
          float trailLag2 = 0.0;
          if (fragFftW > 0.05 && breakFade > 0.02) {
            float trN1 = sgNoise2(vWorldPos.xz * 0.24 - vec2(0.06, 0.42) * uTime);
            float trN2 = sgNoise2(vWorldPos.xz * 0.16 - vec2(0.10, 0.28) * uTime + vec2(3.7, -2.1));
            float wakeGate = smoothstep(0.76, 0.22, jacobian) * smoothstep(-0.12, 0.40, waveElev);
            trailLag1 = clamp(wakeGate * 0.65 + smoothstep(0.42, 0.82, trN1) * smoothstep(-0.08, 0.36, waveElev) * 0.55, 0.0, 1.0);
            trailLag2 = clamp(smoothstep(0.46, 0.84, trN2) * smoothstep(-0.14, 0.34, waveElev) * 0.48, 0.0, 1.0);
          }

          float crestPinch = smoothstep(0.65, 0.22, jacobian) * smoothstep(0.11, 0.44, waveElev);
          float steepBreak = smoothstep(0.38, 0.80, slopeMag + max(0.0, waveElev) * 0.54) * smoothstep(0.12, 0.44, waveElev);
          float freshWhitewater = max(crestPinch, steepBreak * 0.86) * breakFade;
          float trailingPatches = (trailLag1 * 0.42 + trailLag2 * 0.20) * breakFade;

          // Delicate breaking-crest whitewater & lacy trailing veins
          float foamDrive = clamp(max(freshWhitewater, trailingPatches * 0.48), 0.0, 1.0);

          // Subsurface Air Entrainment (glowing turquoise aerated microbubble clouds beneath & behind breaking crests!)
          float subBubble = clamp(max(smoothstep(0.76, 0.24, jacobian) * smoothstep(0.0, 0.45, waveElev), trailLag1 * 0.72 + trailLag2 * 0.55) * breakFade, 0.0, 1.0);
          if (subBubble > 0.02) {
            float subN = sgNoise2(vWorldPos.xz * 0.62 - vec2(uTime * 0.10, uTime * 0.32));
            waterBody += vec3(0.04, 0.44, 0.48) * subBubble * (0.35 + 0.65 * subN) * 0.18 * sunVis * uSunIntensity;
          }

          // TRUE COHESIVE PHYSICAL SNELL-REFRACTED, WAVE-DISTORTED TRANSPARENT WATER:
          float nearSplitClear = 0.0;
          vec3 transmittedBody = waterBody + waveSSS;
          if (uHasRefract > 0.5) {
            vec2 screenUv = clamp((vClipPos.xy / max(vClipPos.w, 1e-5)) * 0.5 + 0.5, vec2(0.001), vec2(0.999));
            float surfLinD = linearizeWaterDepth(gl_FragCoord.z);
            vec2 edgeGuard = smoothstep(vec2(0.0, 0.0), vec2(0.04, 0.06), screenUv) * smoothstep(vec2(1.0), vec2(0.96), screenUv);
            vec3 camRight = normalize(cross(vec3(0.0, 1.0, 0.0), V));
            vec3 camUpVec = normalize(cross(V, camRight));
            vec2 nScreen = vec2(dot(N, camRight), dot(N, camUpVec));
            float distScale = mix(0.095, 0.028, smoothstep(2.0, 48.0, dist));
            vec2 rawOff = nScreen * distScale * edgeGuard;
            // Prevent upward UV refraction from ever sampling above-water sky across the horizon!
            float maxUpOff = mix(0.003, 0.022, smoothstep(0.45, 0.12, screenUv.y));
            rawOff.y = min(rawOff.y, maxUpOff);
            vec2 refrUv = clamp(screenUv + rawOff, vec2(0.001), vec2(0.999));
            float rawRefrD = texture(tRefractDepth, refrUv).r;
            float refrLinD = linearizeWaterDepth(rawRefrD);
            if (refrLinD <= surfLinD + 0.03) {
              refrUv = screenUv;
              rawRefrD = texture(tRefractDepth, screenUv).r;
              refrLinD = linearizeWaterDepth(rawRefrD);
            }
            float hasGeo = (1.0 - smoothstep(0.9985, 0.9996, rawRefrD)) * smoothstep(surfLinD - 0.05, surfLinD + 0.25, refrLinD);
            float waterThick = mix(14.0, max(0.10, refrLinD - surfLinD), hasGeo);
            // Balanced optical refraction filter (crisp refracted olive-gold kelp fronds without speckling!)
            vec2 blurR = vec2(0.0022, 0.0028) * mix(1.0, 0.35, smoothstep(2.0, 30.0, dist)) * edgeGuard;
            vec3 r1 = texture(tRefract, clamp(refrUv + vec2( blurR.x,  blurR.y), vec2(0.001), vec2(0.999))).rgb;
            vec3 r2 = texture(tRefract, clamp(refrUv + vec2(-blurR.x,  blurR.y), vec2(0.001), vec2(0.999))).rgb;
            vec3 r3 = texture(tRefract, clamp(refrUv + vec2( blurR.x, -blurR.y), vec2(0.001), vec2(0.999))).rgb;
            vec3 r4 = texture(tRefract, clamp(refrUv + vec2(-blurR.x, -blurR.y), vec2(0.001), vec2(0.999))).rgb;
            vec3 refrScene = min((r1 + r2 + r3 + r4) * 0.25, vec3(1.50));
            // Cohesive Caribbean turquoise-aqua transmission: refracted underwater world shines clearly through!
            vec3 beerTrans = exp(-vec3(0.088, 0.030, 0.022) * min(waterThick, 22.0));
            vec3 refractedUnder = refrScene * beerTrans;
            // Physical 3D Fresnel viewing-angle refraction gate (follows 3D wave normals — ZERO horizontal screen-space shelf seam!)
            float steepRefr = smoothstep(0.18, 0.58, NdotV);
            float refrValid = hasGeo * steepRefr * (1.0 - smoothstep(22.0, 72.0, dist));
            float farOceanMix = smoothstep(12.0, 120.0, dist);
            float botCenterClear = exp(-pow((sUvEarly.x - 0.50) / 0.24, 2.0)) * smoothstep(0.32, 0.02, sUvEarly.y) * (1.0 - isSplitCam);
            float bodyBlend = clamp(mix(1.0, mix(0.06, 0.78, farOceanMix) * (1.0 - hasGeo * 0.82) * (1.0 - botCenterClear * 0.42), refrValid), 0.03, 1.0);
            bodyBlend = mix(bodyBlend, max(bodyBlend, 0.88), isSplitCam);
            transmittedBody = mix(refractedUnder, waterBody, bodyBlend) + waveSSS * (1.0 - isSplitCam * 0.90);
          }
          // 3-Tier Volumetric Sea-Foam System (NB Volumetric Target):
          // (1) Milky-turquoise aerated subsurface micro-bubble plumes under translucent crests,
          // (2) Sweeping organic lacy spiderweb foam ribbons across foreground/midground slopes,
          // (3) Billowy 3D volumetric breaking-crest whitecaps with directional sun-offset self-shadowing!
          float wf = 0.0;
          float volCapThickness = 0.0;
          float volSelfShade = 0.5;
          float frothRelief = 0.5;
          float foamRangeMask = smoothstep(1.8, 4.2, dist) * (1.0 - smoothstep(42.0, 96.0, dist));
          // Tight high-threshold crest-break gate: keeps ~80% of swells crystal-clear radiant Caribbean turquoise!
          float crestLipDrive = clamp(freshWhitewater * 1.15 + smoothstep(0.28, 0.54, waveElev) * smoothstep(0.22, 0.46, slopeMag) * 0.95, 0.0, 1.0);
          float veinDrive = clamp(trailingPatches * 0.95 + smoothstep(0.08, 0.38, waveElev) * 0.42 + freshWhitewater * 0.65, 0.0, 1.0);
          if ((crestLipDrive > 0.05 || veinDrive > 0.14) && isSplitCam < 0.5 && foamRangeMask > 0.02) {
            vec2 fUv = vWorldPos.xz;
            float warpA = sgNoise2(fUv * vec2(0.72, 0.56) - vec2(uTime * 0.045, uTime * 0.11));
            float warpB = sgNoise2(fUv * vec2(2.35, 1.95) + vec2(warpA * 1.15, -uTime * 0.15));
            // Sparse organic wind-streaked cluster envelopes (lacy ribbons + isolated breaking whitecaps, zero snow blankets)
            float patchMask = smoothstep(0.46, 0.78, sgNoise2(fUv * vec2(0.22, 0.18) + vec2(warpA * 0.60, -uTime * 0.025)));
            float crestCluster = smoothstep(0.44, 0.78, sgNoise2(fUv * vec2(0.32, 0.26) - vec2(warpA * 0.45, uTime * 0.04)));
            vec2 laceUv1 = fUv * 0.22 + vec2(warpA * 0.26, -uTime * 0.018);
            vec2 laceUv2 = fUv * 0.64 + vec2(warpA * 0.36, warpB * 0.26);
            float laceBroad = texture(uFoamLaceTex, laceUv1).r;
            float laceFine  = texture(uFoamLaceTex, laceUv2).r;
            float laceCell  = mix(laceBroad, laceFine, 0.58);

            // Tier 1: Delicate milky-turquoise aerated subsurface micro-bubble plumes tucked strictly beneath breaking crests & foam ribbons
            float subPlume = clamp((crestLipDrive * 0.85 * crestCluster + veinDrive * 0.42 * patchMask) * smoothstep(0.28, 0.74, warpA * 0.5 + laceBroad * 0.5), 0.0, 1.0) * foamRangeMask;
            vec3 aerateCol = mix(vec3(0.03, 0.34, 0.42), vec3(0.14, 0.56, 0.60), smoothstep(0.22, 0.80, subPlume));
            transmittedBody += aerateCol * smoothstep(0.08, 0.68, subPlume) * 0.30 * sunVis * uSunIntensity;

            // Tier 2: Razor-crisp delicate cellular spiderweb foam ribbons stretching across clear turquoise swells
            float veinRidge = pow(smoothstep(0.36, 0.72, laceCell), 1.62) * smoothstep(0.24, 0.60, warpB);
            float veinAlpha = smoothstep(0.14, 0.52, veinDrive) * veinRidge * patchMask * 0.88;

            // Tier 3: Sculpted frothy 3D volumetric breaking-crest whitecaps with directional sun-offset self-shadowing
            float billowRaw = sgNoise2(fUv * vec2(1.75, 1.45) + vec2(warpA * 0.82, -uTime * 0.12));
            float frothCut  = smoothstep(0.30, 0.74, mix(billowRaw, laceCell, 0.62));
            float capCore   = smoothstep(0.28, 0.68, crestLipDrive) * frothCut * crestCluster;
            // Sun-direction shifted height sample for real 3D volumetric self-shadowing (creamy top vs cool slate-cyan underside)
            vec2 sunShift = normalize(uSunDir.xz + vec2(1e-4)) * 0.14;
            float billowSun = sgNoise2((fUv + sunShift) * vec2(1.75, 1.45) + vec2(warpA * 0.82, -uTime * 0.12));
            float laceSun   = texture(uFoamLaceTex, laceUv1 + sunShift * 0.22).r;
            float hNow = billowRaw * 0.52 + laceBroad * 0.48;
            float hSun = billowSun * 0.52 + laceSun * 0.48;
            float reliefSlope = clamp((hNow - hSun) * 3.8, -0.58, 0.68);
            volCapThickness = clamp(capCore * 1.15 * foamRangeMask, 0.0, 1.0);
            volSelfShade = clamp(0.46 + reliefSlope * 0.90 + 0.26 * (laceFine - 0.5), 0.0, 1.0);

            float lipAlpha = clamp(capCore * 0.94 + smoothstep(0.22, 0.60, crestLipDrive) * pow(smoothstep(0.34, 0.70, laceCell), 1.40) * (0.45 + 0.55 * crestCluster) * 0.62, 0.0, 0.94);
            wf = clamp(max(veinAlpha, lipAlpha) * foamRangeMask, 0.0, 0.94);
            frothRelief = clamp(0.40 + 0.60 * laceFine, 0.0, 1.0);
          }
          // Subtle, airy high-threshold cellular micro-froth strictly on fast drag crests (zero opaque paint on taps!)
          if (simWakeFoam > 0.02) {
            float wakeLace1 = texture(uFoamLaceTex, vWorldPos.xz * 0.88 + vec2(uTime * 0.05, -uTime * 0.04)).r;
            float wakeLace2 = texture(uFoamLaceTex, vWorldPos.xz * 1.95 - vec2(uTime * 0.08, uTime * 0.03)).r;
            float fineLace = smoothstep(0.46, 0.78, wakeLace1 * 0.55 + wakeLace2 * 0.45);
            wf = max(wf, clamp(simWakeFoam * fineLace * 0.28, 0.0, 0.26));
          }

          // Glossy ribbon-like Fresnel in Air View + dark slate-teal front slopes vs crisp grazing crests in Split View
          float airFarCap = mix(0.70, 0.74, smoothstep(55.0, 200.0, dist));
          float airNearSoft = mix(0.46, airFarCap, smoothstep(3.0, 24.0, dist));
          float splitGrazing = smoothstep(0.50, 0.02, NdotV);
          // Sharp sculptural trough-to-reflection contrast: dark-teal wave front ridges alternate crisply with glossy silver-blue sky-reflecting wave backs!
          float splitSkyFacing = smoothstep(-0.10, 0.16, -N.z);
          float nearRidgeContrast = mix(0.55 + 0.45 * smoothstep(-0.08, 0.18, sin(vWorldPos.z * 1.85 + vWorldPos.x * 0.65 + uTime * 0.65)), 1.0, smoothstep(1.2, 6.5, dist));
          float splitReflScale = mix(0.14, 0.96, pow(splitGrazing, 1.05)) * mix(0.18, 1.0, splitSkyFacing) * nearRidgeContrast;
          vec3 splitFarHorizonTint = mix(vec3(0.86, 0.96, 1.03), vec3(0.42, 0.56, 0.66), smoothstep(68.0, 170.0, dist));
          vec3 splitCoolSky = min(skyRefl, vec3(1.38));
          float splitSkyLum = dot(splitCoolSky, vec3(0.2126, 0.7152, 0.0722));
          splitCoolSky = mix(vec3(splitSkyLum), splitCoolSky, 0.78) * splitFarHorizonTint;
          vec3 tunedSkyRefl = mix(skyRefl * mix(vec3(1.0), vec3(0.94, 0.99, 1.02), smoothstep(75.0, 210.0, dist)), splitCoolSky, isSplitCam);
          float reflMix = clamp(F * mix(airNearSoft, splitReflScale, isSplitCam) * (1.0 - wf * 0.85), 0.03, mix(airNearSoft, 0.92, isSplitCam));
          // Deep oceanic dark-teal absorption in trough faces vs cool steel-blue sky reflection on swell backs
          vec3 splitDeepTealBody = mix(transmittedBody, transmittedBody * vec3(0.68, 1.18, 1.14) + vec3(0.004, 0.022, 0.026), isSplitCam * 0.65);
          vec3 baseWaterSplit = mix(splitDeepTealBody, tunedSkyRefl, reflMix);
          float baseLum = dot(baseWaterSplit, vec3(0.2126, 0.7152, 0.0722));
          vec3 steelTealSplit = mix(vec3(baseLum), baseWaterSplit, 0.82) * vec3(0.88, 1.00, 1.03);
          float nearWaterlineTame = mix(1.0, smoothstep(1.2, 5.2, dist), 0.55);
          vec3 surfCol = mix(baseWaterSplit, steelTealSplit, isSplitCam) + sunGleam * mix(1.52, 2.10, isSplitCam) * nearWaterlineTame * (1.0 - wf * 0.92);

          if (wf > 0.01) {
            // 3D volumetric whitecap shading: sunlit creamy-white crowns + cool slate-cyan shadowed undersides + mint-teal thin rims
            float baseSun = clamp(0.28 + 0.58 * NdotL + 0.22 * frothRelief, 0.0, 1.0);
            float volShade = mix(baseSun, clamp(0.22 + 0.44 * NdotL + 0.56 * volSelfShade, 0.0, 1.0), volCapThickness);
            vec3 foamShadow = mix(vec3(0.40, 0.74, 0.80), vec3(0.34, 0.54, 0.68), volCapThickness);
            vec3 foamBright = mix(vec3(0.96, 0.99, 1.00), vec3(1.00, 0.99, 0.96), volCapThickness);
            vec3 foamLit = mix(foamShadow, foamBright, volShade) * sunVis * uSunIntensity;
            // Subtle emerald-aqua subsurface scatter along thin translucent foam edges
            float thinRim = smoothstep(0.02, 0.35, wf) * (1.0 - smoothstep(0.35, 0.82, wf));
            foamLit += vec3(0.04, 0.24, 0.28) * thinRim * sunVis * uSunIntensity;
            surfCol = mix(surfCol, foamLit, wf);
          }

          // Exact 1:1 Rayleigh/Mie horizon aerial haze matching evalSkyGradient (zero dark horizon outline!)
          float horizFog = pow(smoothstep(78.0, 275.0, dist), 1.25);
          vec3 horizSky = evalSkyGradient(normalize(vec3(rayDir.x, 0.015, rayDir.z)), false);
          surfCol = mix(surfCol, horizSky, clamp(horizFog * 0.98, 0.0, 0.98));

          // UNIFIED SINGLE-MESH WATERLINE (Upper Meniscus Bevel): organic wave-slope thickness & broken specular glints (Loop 155 Box 4!)
          if (isSplitCam > 0.5) {
            float sxA = sUvEarly.x * 2.0 - 1.0;
            float menCutA = 0.494 + 0.090 * sin((sxA - 0.04) * 2.50) + 0.0055 * sin(sUvEarly.x * 15.0 + uTime * 1.1) + 0.0028 * cos(sUvEarly.x * 31.0 - uTime * 1.4) + 0.0018 * sin(sUvEarly.x * 46.0 + uTime * 1.6);
            float dMenA = sUvEarly.y - menCutA;
            // Shallow-DOF translucent sea-glass meniscus with natural flank glare falloff (Loop 168 Boxes 3 & 4!)
            float waveThickMod = 0.76 + 0.42 * smoothstep(-0.35, 0.45, N.z + capG.y * 0.76 + 0.20 * sin(sUvEarly.x * 19.0 + uTime * 0.7));
            float leftBevelA = 1.0 - smoothstep(0.46, 0.66, sUvEarly.x);
            float rightFlankDampA = 1.0 - 0.44 * smoothstep(0.80, 0.98, sUvEarly.x);
            float leftFlankDampA  = 1.0 - 0.36 * smoothstep(0.64, 0.46, sUvEarly.x);
            float menThickA = (0.0060 + 0.0020 * smoothstep(0.46, 0.84, sUvEarly.x)) * waveThickMod;
            if (dMenA > -0.005 && dMenA < menThickA * 3.2) {
              float sunCrestA = exp(-pow((sUvEarly.x - 0.705) / 0.125, 2.0));
              float crestApexA = exp(-pow((sUvEarly.x - 0.775) / 0.240, 2.0));
              float rightRimA = smoothstep(0.58, 0.98, sUvEarly.x);
              float glintBreak = 0.46 + 0.54 * pow(0.5 + 0.5 * sin(sUvEarly.x * 36.0 + N.x * 2.8 + uTime * 0.8) * cos(sUvEarly.x * 68.0 - N.z * 2.2), 1.25);
              // Wider shallow-DOF optical feathering on both flanks (kills over-crisp left/right rim! Boxes 3 & 4!)
              float upperBevelA = exp(-pow((dMenA - menThickA * 0.46) / (menThickA * 0.50), 2.0));
              float upperSpecA  = exp(-pow((dMenA - menThickA * 0.26) / (menThickA * 0.25), 2.0));
              float innerTuckA  = exp(-pow((dMenA - menThickA * 0.02) / (menThickA * 0.16), 2.0));
              // Soft backlit silver bokeh glints along sun-facing crest
              float sunGlint1 = exp(-pow((sUvEarly.x - 0.692) / 0.016, 2.0)) * pow(0.5 + 0.5 * sin(sUvEarly.x * 240.0 + uTime * 0.9), 2.0);
              float sunGlint2 = exp(-pow((sUvEarly.x - 0.718) / 0.018, 2.0)) * pow(0.5 + 0.5 * cos(sUvEarly.x * 195.0 - uTime * 0.7), 2.2);
              float sunGlintCluster = sunGlint1 * 1.10 + sunGlint2 * 0.72;
              vec3 bevelGlassCol = mix(vec3(0.62, 0.80, 0.84), vec3(0.91, 0.95, 0.97), sunCrestA * 0.58 + crestApexA * 0.24 + rightRimA * 0.10);
              surfCol = mix(surfCol, bevelGlassCol, clamp(upperBevelA * (0.20 + 0.14 * crestApexA + 0.16 * sunCrestA + 0.06 * rightRimA) * leftFlankDampA * rightFlankDampA * (0.78 + 0.22 * glintBreak), 0.0, 0.40));
              // Soft silver-white Fresnel bevel with natural brightness falloff on left & right flanks (Boxes 3 & 4!)
              surfCol = mix(surfCol, vec3(0.94, 0.97, 0.98), clamp(upperSpecA * (0.22 + 0.34 * sunCrestA + 0.08 * rightRimA) * leftFlankDampA * rightFlankDampA * glintBreak, 0.0, 0.50));
              surfCol += vec3(1.15, 1.20, 1.18) * exp(-pow((dMenA - menThickA * 0.25) / (menThickA * 0.15), 2.0)) * sunGlintCluster;
              // Soft translucent sea-teal internal bend (gentle on left flank!)
              surfCol = mix(surfCol, vec3(0.026, 0.112, 0.122), innerTuckA * mix(0.18, 0.08, leftBevelA));
              // Softly defocused sunlit silver glints along sun-facing crest
              float gS1 = exp(-pow((sUvEarly.x - 0.684) / 0.0054, 2.0)) * 0.90;
              float gS2 = exp(-pow((sUvEarly.x - 0.696) / 0.0066, 2.0)) * 1.38;
              float gS3 = exp(-pow((sUvEarly.x - 0.709) / 0.0054, 2.0)) * 0.98;
              float gS4 = exp(-pow((sUvEarly.x - 0.724) / 0.0058, 2.0)) * 0.60;
              surfCol += vec3(2.2, 2.4, 2.5) * (gS1 + gS2 + gS3 + gS4) * upperSpecA;
            }
          }

          // Dome-port waterline boundary & reflective meniscus handled at exact wd==0 in postMat.
          // Composite is already physically refractive & transparent via tRefract; alpha=1 prevents unrefracted double-vision!
          float alpha = (uHasRefract > 0.5) ? 1.0 : clamp(0.45 + F * 0.55, 0.45, 1.0);
          fragColor = vec4(finishOut(surfCol), alpha);
          return;
        }

        // =====================================================================
        // PATH B: PHOTOREALISTIC UNDERWATER SURFACE FROM BELOW (PASS 21)
        // =====================================================================
        // Underside near-plane clipping is now handled cleanly by the exact dome-port nearDelta test above.
        float hFadeN   = 1.0 - smoothstep(42.0, 120.0, dist);
        float medWN    = 1.0 - smoothstep(26.0, 92.0, dist);
        float fragFftB = 1.0 - smoothstep(58.0, 78.0, dist);
        vec3 wCont     = ${isMobileDev ? "vec3(0.0, -vGeoNormal.x / 1.52, -vGeoNormal.z / 1.52)" : "(fragFftB > 0.01) ? sampleNoaaFftOcean(vWorldPos.xz, medWN) : vec3(0.0, -vGeoNormal.x / 1.52, -vGeoNormal.z / 1.52)"};

        // Crisp rippled underside refraction (1-tap on isLitePerf for 4x faster Adreno 506 shading!)
        ${isMobileDev ? `
        vec3 capRawU = texture(uCapNormalTex, vWorldPos.xz * 0.22 + vec2(uTime * 0.032, -uTime * 0.024)).xyz * 2.0 - 1.0;
        vec2 underCapG = capRawU.xy * 0.48 * hFadeN;` : `
        vec2 underCapG = evalCapillaryWaveGrad(vWorldPos.xz, uTime, dist, max(abs(rayDir.y), 0.22)) * 0.42;`}
        vec2 totalSlope = wCont.yz * 1.42 * hFadeN + simN * 1.00 + underCapG;
        vec3 contN   = normalize(vec3(totalSlope.x, -1.0, totalSlope.y));
        vec3 geoN    = -normalize(vGeoNormal);
        if (geoN.y > 0.0) geoN = -geoN;
        vec3 N       = normalize(mix(geoN, contN, 0.88 * fragFftB + 0.12));

        float cosThetaI = max(dot(N, V), 0.0);
        float sin2T_mid = (1.333 * 1.333) * max(0.0, 1.0 - cosThetaI * cosThetaI);

        // Cohesive glossy Snell's window transition (smooth liquid-glass boundary without noisy clipped blotches!)
        float F_R = evalUnderwaterFresnel(cosThetaI, 1.329);
        float F_G = evalUnderwaterFresnel(cosThetaI, 1.333);
        float F_B = evalUnderwaterFresnel(cosThetaI, 1.338);
        float critSoft = smoothstep(0.68, 0.96, sin2T_mid);
        vec3 F = clamp(mix(vec3(F_R, F_G, F_B), vec3(critSoft), 0.28), vec3(0.02), vec3(1.0));

        vec3 refrR = refract(rayDir, N, 1.329);
        vec3 refrG = refract(rayDir, N, 1.333);
        vec3 refrB = refract(rayDir, N, 1.338);

        // Intense top-center blazing Snell's Window aperture (outer ceiling drops cleanly into deep cerulean-teal!)
        vec3 skyRefracted = vec3(0.0);
        if (dot(refrG, refrG) > 0.001) {
          float sunAlign = max(dot(refrG, uSunDir), 0.0);
          float centerFocus = pow(max(sunAlign, 1e-4), 5.20);
          vec3 baseSky = evalSkyGradient(refrG, true) * mix(0.05, 2.45, centerFocus);
          ${isMobileDev ? `
          skyRefracted = baseSky * vec3(1.0, 1.03, 1.05);` : `
          float dispR = (dot(refrR, refrR) > 0.001) ? evalSkyGradient(refrR, false).r * mix(0.50, 2.15, centerFocus) : baseSky.r;
          float dispB = (dot(refrB, refrB) > 0.001) ? evalSkyGradient(refrB, false).b * mix(0.50, 2.15, centerFocus) : baseSky.b;
          skyRefracted = vec3(mix(baseSky.r, dispR, 0.25), baseSky.g * 1.03, mix(baseSky.b, dispB, 0.25) * 1.05);`}
          float sunCore  = pow(max(sunAlign, 1e-4), 7.5) * 3.60 + pow(max(sunAlign, 1e-4), 3.2) * 1.15;
          vec3 coreGlow  = vec3(1.18, 1.24, 1.20) * sunCore * uSunIntensity;
          skyRefracted  += coreGlow / (vec3(1.0) + coreGlow * 0.42);
          float radialSnell = smoothstep(0.42, 0.86, max(dot(rayDir, getUnderSunDir()), 0.0));
          skyRefracted *= vec3(0.96, 1.02, 1.03) * mix(0.18, 1.0, radialSnell);
        }

        // Luminous Caribbean aqua-turquoise prismatic critical-angle sheen along Snell's window edge
        float critBand = smoothstep(0.80, 0.99, sin2T_mid) * smoothstep(1.14, 0.99, sin2T_mid);
        vec3 snellSheen = vec3(0.32, 0.92, 0.95) * critBand * 0.36 * uSunIntensity;

        // RADIANT CARIBBEAN TURQUOISE-AQUAMARINE LIQUID GLASS UNDERSIDE (TIR ceiling framing Snell's window!)
        float slopeRidge = clamp(length(totalSlope) * 1.45, 0.0, 1.0);
        float sunFace    = pow(max(dot(-N, uSunDir), 0.0), 2.1);
        float waveShade  = clamp(dot(-N, normalize(vec3(0.35, 0.85, -0.4))), 0.0, 1.0);
        vec3 deepCaribbean   = vec3(0.008, 0.165, 0.235) * (0.54 + 0.46 * waveShade) * uSunIntensity;
        vec3 brightCaribbean = mix(vec3(0.028, 0.385, 0.455), vec3(0.42, 0.92, 0.94), pow(max(slopeRidge, 1e-4), 1.42)) * uSunIntensity;
        vec3 reflFallback    = mix(deepCaribbean, brightCaribbean, smoothstep(0.08, 0.82, slopeRidge * 0.58 + sunFace * 0.42));
        vec3 reflectedCol    = reflFallback;

        if (${isMobileDev ? 'false' : 'uHasRefl > 0.5 && vReflClip.w > 0.001'}) {
          vec2 projUv = (vReflClip.xy / max(vReflClip.w, 0.0001)) * 0.5 + 0.5;
          vec2 waveWarp = totalSlope * vec2(0.055, 0.072) * (1.0 - smoothstep(22.0, 88.0, dist));
          vec2 reflUv = projUv + waveWarp;

          float edgeX = smoothstep(0.04, 0.18, reflUv.x) * smoothstep(0.96, 0.82, reflUv.x);
          float edgeY = smoothstep(0.04, 0.18, reflUv.y) * smoothstep(0.96, 0.82, reflUv.y);
          float inBounds = edgeX * edgeY;

          float reflLod = mix(0.45, 1.45, pow(1.0 - cosThetaI, 1.05)) + smoothstep(16.0, 56.0, dist) * 0.55;
          vec2 uvC = clamp(reflUv, vec2(0.015), vec2(0.985));
          vec3 planarLiquid = pow(max(textureLod(tUnderwaterRefl, uvC, reflLod).rgb, vec3(0.0)), vec3(0.96)) * vec3(0.36, 0.86, 0.92);

          // Fade planar TIR cleanly near horizon/waterline to prevent vertical projection streaks in split view
          float reflVis = inBounds * smoothstep(0.12, 0.32, rayDir.y) * mix(0.58, 0.30, smoothstep(18.0, 58.0, dist));
          reflectedCol = mix(reflFallback, mix(planarLiquid, brightCaribbean, 0.42 + slopeRidge * 0.34), reflVis);
        }

        // SPLIT-VIEW SINGLE-SURFACE REAL 3D BACKSIDE (strictly gated; Underwater View 100% untouched!)
        if (false) { // Unified Path B Snell + TIR
          vec2 screenUvB = clamp((vClipPos.xy / max(vClipPos.w, 1e-5)) * 0.5 + 0.5, vec2(0.002), vec2(0.998));
          // Smooth interpolated 3D geometric backside normal (kills flat-triangle rectangular stair-stepping along Snell edge!)
          vec3 dpdx = dFdx(vWorldPos);
          vec3 dpdy = dFdy(vWorldPos);
          vec3 triN = normalize(cross(dpdx, dpdy));
          if (dot(triN, V) < 0.0) triN = -triN;
          vec3 smoothBackN = -normalize(vGeoNormal);
          if (dot(smoothBackN, V) < 0.0) smoothBackN = -smoothBackN;
          vec3 geoBackN = normalize(mix(triN, smoothBackN, 0.85));
          if (dot(geoBackN, V) < 0.0) geoBackN = smoothBackN;

          // Broad, cohesive 3D liquid-mercury swell concavities & curved wave-belly dimples (kills grazing scanline streaks! Box 3!)
          float leftSilkyB = smoothstep(0.56, 0.26, screenUvB.x);
          float rightFlankB = smoothstep(0.56, 0.94, screenUvB.x);
          float geoNV = max(dot(smoothBackN, V), 0.0);
          float grazeFilter = smoothstep(0.04, 0.28, geoNV);
          // Silky translucent shallow-DOF liquid-glass wavelets (+8° / -11° -> calm right flank, zero crumpled foil! Loop 168 Boxes 2 & 4!)
          mat2 rotB8   = mat2(0.9903, -0.1392, 0.1392, 0.9903);
          mat2 rotBm11 = mat2(0.9816,  0.1908, -0.1908, 0.9816);
          float rightCalmB = 1.0 - 0.35 * smoothstep(0.84, 1.00, screenUvB.x);
          vec2 domWarpB = wCont.yz * 0.22 + vec2(sin(vWorldPos.z * 0.50 + uTime * 0.25), cos(vWorldPos.x * 0.40 - uTime * 0.20)) * 0.16;
          vec2 pWarpB = vWorldPos.xz + domWarpB;
          vec2 swellB  = (textureLod(uCapNormalTex, pWarpB * vec2(0.22, 1.32) + vec2(uTime * 0.012, -uTime * 0.018), 0.56).xy * 2.0 - 1.0) * (2.15 * rightCalmB);
          ${isMobileDev ? `
          vec2 swellB2 = swellB * 0.52;
          vec2 midB    = swellB * 0.25;
          vec2 fineB   = (textureLod(uMicroChopTex, pWarpB * vec2(1.32, 5.40) + vec2(-uTime * 0.020, uTime * 0.014), 1.02).xy * 2.0 - 1.0) * (0.32 * rightCalmB * (0.48 + 0.52 * grazeFilter));` : `
          vec2 swellB2 = (textureLod(uCapNormalTex, (rotB8 * pWarpB) * vec2(0.40, 2.25) - vec2(uTime * 0.015, uTime * 0.019), 0.66).xy * 2.0 - 1.0) * (1.38 * rightCalmB);
          vec2 midB    = (textureLod(uCapNormalTex, (rotBm11 * pWarpB) * vec2(0.76, 3.60) - vec2(uTime * 0.016, uTime * 0.022), 0.78).xy * 2.0 - 1.0) * (0.76 * rightCalmB * (0.58 + 0.42 * grazeFilter));
          vec2 fineB   = (textureLod(uMicroChopTex, pWarpB * vec2(1.32, 5.40) + vec2(-uTime * 0.020, uTime * 0.014), 1.02).xy * 2.0 - 1.0) * (0.26 * rightCalmB * (0.48 + 0.52 * grazeFilter));`}
          vec2 capB    = evalCapillaryWaveGrad(vWorldPos.xz, uTime, dist, max(abs(rayDir.y), 0.16)) * (0.38 * rightCalmB * (0.45 + 0.55 * grazeFilter));
          // EXACT 1:1 parity with splitCutY
          float sxB = screenUvB.x * 2.0 - 1.0;
          float menCutB = 0.494 + 0.090 * sin((sxB - 0.04) * 2.50) + 0.0055 * sin(screenUvB.x * 15.0 + uTime * 1.1) + 0.0028 * cos(screenUvB.x * 31.0 - uTime * 1.4) + 0.0018 * sin(screenUvB.x * 46.0 + uTime * 1.6);
          // Smooth grazing wave slope near meniscus lip
          float menSlopeDamp = smoothstep(0.002, 0.016, menCutB - screenUvB.y);
          vec2 broadSlopeB = (wCont.yz * 1.25 * hFadeN + swellB * 1.20 + swellB2 * 0.84) * (0.56 + 0.44 * menSlopeDamp);
          vec2 slopeB = broadSlopeB + (midB + fineB + capB) * (0.54 + 0.46 * menSlopeDamp);
          vec3 Nb = normalize(geoBackN + vec3(slopeB.x * mix(1.26, 1.04, leftSilkyB), 0.0, slopeB.y * mix(1.88, 1.52, leftSilkyB)));
          float nvB = max(dot(Nb, V), 0.0);

          // Real physical underwater Fresnel TIR
          float tirF = evalUnderwaterFresnel(nvB, 1.333);

          // Softly feathered Snell/TIR boundary (eliminates sharp right scalloping! Loop 168 Box 4!)
          float dzCamB = -(vWorldPos.z - cameraPosition.z);
          float rightTaperB = smoothstep(0.82, 1.00, screenUvB.x);
          float ridgeCrest = smoothstep(-0.04, 0.64, swellB.y * 0.48 + swellB2.y * 0.42 + midB.y * 0.44 + fineB.y * 0.22);
          float swellDimple = smoothstep(0.32, -0.46, swellB.y * 0.54 + swellB2.y * 0.46 + midB.y * 0.36);
          float archCurve = 0.12 * smoothstep(0.54, 0.96, screenUvB.x) - 0.10 * smoothstep(0.62, 0.46, screenUvB.x);
          float edgeWave = clamp(
            (swellB.y * 0.16 + swellB2.y * 0.13 + midB.y * 0.10 + fineB.y * 0.06 +
             sin(vWorldPos.x * 2.65 + uTime * 0.40) * 0.15 +
             cos(vWorldPos.x * 5.40 - uTime * 0.55) * 0.09) * (1.0 - 0.45 * rightTaperB) +
            archCurve,
            -0.30, 0.30
          );
          float rightSwellArch = -0.006 * sin((screenUvB.x - 0.78) * 12.0) * smoothstep(0.76, 0.92, screenUvB.x);
          float targetDepthB = mix(0.025, 0.064, smoothstep(0.46, 0.72, screenUvB.x)) * (1.0 - 0.18 * smoothstep(0.84, 1.00, screenUvB.x)) + rightSwellArch;
          float snellWaveY = (menCutB - targetDepthB)
            + (0.007 * sin(vWorldPos.x * 2.65 + uTime * 0.40)
             + 0.005 * cos(vWorldPos.x * 5.20 - uTime * 0.55)
             + 0.011 * swellB.y
             + 0.009 * swellB2.y
             + 0.008 * midB.y
             + 0.004 * fineB.y) * (1.0 - 0.55 * rightTaperB);
          float rippleEdgeMod = (ridgeCrest - swellDimple) * 0.0108 + midB.y * 0.0040;
          float leftSoftSlope = 1.0 - smoothstep(0.46, 0.62, screenUvB.x);
          float edgeSoftY = mix(0.0115, 0.0165, max(rightTaperB, leftSoftSlope * 0.75));
          float snellFeatherY = smoothstep(snellWaveY - 0.0032, snellWaveY + edgeSoftY, screenUvB.y + rippleEdgeMod * (1.0 - 0.50 * rightTaperB));
          float silAA = (1.0 - smoothstep(0.54 + edgeWave, 1.18 + edgeWave, dzCamB)) * snellFeatherY;
          // Anti-aliased top meniscus seam fade (zero 1px jagged black stair-stepping!)
          float seamW = max(fwidth(splitNearDelta) * 1.6, 0.00035);
          float topSeamAA = 1.0 - smoothstep(-seamW, seamW * 0.45, splitNearDelta);
          float backAlpha = clamp(mix(0.87, 0.96, tirF) * smoothstep(0.0, 0.92, silAA) * topSeamAA, 0.0, 0.96);
          if (backAlpha < 0.005) discard;

          // Heavily blurred, strictly darker warm amber-ochre inverted kelp reflection absorbed into teal-slate glass (Loop 168 Box 1!)
          float troughBaseY = menCutB - targetDepthB;
          float dyMir = max(0.0, screenUvB.y - troughBaseY);
          float upperRimClean = smoothstep(0.002, 0.016, menCutB - screenUvB.y);
          vec2 rippleSlice = midB * vec2(0.024, 0.044) + fineB * vec2(0.008, 0.018);
          vec2 waveWarp = clamp(broadSlopeB * vec2(0.036, 0.046) + rippleSlice, vec2(-0.048, -0.060), vec2(0.048, 0.060));
          vec2 mirUv = vec2(
            clamp(screenUvB.x + waveWarp.x, 0.01, 0.99),
            clamp(troughBaseY - 0.020 - dyMir * 1.40 + waveWarp.y, 0.02, troughBaseY - 0.008)
          );
          float lodB = 2.48 + smoothstep(0.0, 0.07, dyMir) * 0.80;
          ${isMobileDev ? `
          vec3 invScene = min(textureLod(tRefract, mirUv, lodB + 0.85).rgb, vec3(0.70));` : `
          vec3 refTap = vec3(0.0);
          float refW = 0.0;
          for (int iy = -1; iy <= 1; iy++) {
            for (int ix = -2; ix <= 2; ix++) {
              float w = exp(-(float(ix * ix) / 4.2 + float(iy * iy) / 1.4));
              vec2 tUv = clamp(mirUv + vec2(float(ix) * 0.0135, float(iy) * 0.0042), vec2(0.005), vec2(0.995));
              refTap += min(textureLod(tRefract, tUv, lodB).rgb, vec3(0.70)) * w;
              refW += w;
            }
          }
          vec3 invScene = refTap / max(refW, 1e-4);`}
          vec3 leftBounceTap = min(textureLod(tRefract, clamp(mirUv + vec2(0.075, -0.015), vec2(0.01), vec2(0.99)), 3.10).rgb, vec3(0.68));
          float leftMidZone = smoothstep(0.50, 0.62, screenUvB.x) * (1.0 - smoothstep(0.76, 0.88, screenUvB.x));
          invScene = mix(invScene, max(invScene, leftBounceTap * 0.88), leftMidZone * 0.58);

          // Translucent slate-teal trough eddies (lifted darkest trough floor — ZERO near-black foil crevices! Box 2!)
          vec3 L_under = normalize(vec3(-0.22, -0.34, 0.91));
          float ndUnder = clamp(dot(Nb, L_under), 0.0, 1.0);
          float bowlCurve = smoothstep(0.08, 0.72, length(swellB + swellB2 * 0.52)) * smoothstep(0.84, 0.14, ndUnder);
          float troughDark = clamp(smoothstep(0.84, 0.14, ndUnder) * 0.42 + swellDimple * 0.36 + bowlCurve * 0.24, 0.0, 0.68);

          // Subdued, strictly darker warm amber-ochre canopy reflection (~38% lower luminance than Loop 167! Box 1!)
          float warmK = smoothstep(0.006, 0.095, invScene.r - invScene.b * 0.30);
          float edgeAtten = smoothstep(snellWaveY - 0.003, snellWaveY + 0.016, screenUvB.y);
          float rippleBreakup = (0.50 + 0.56 * smoothstep(0.16, 0.82, ridgeCrest * 0.58 + ndUnder * 0.42)) * (1.0 - troughDark * 0.32);
          float kSignal = max(0.0, invScene.r * 1.36 + invScene.g * 0.22 - invScene.b * 0.48 - 0.008) * warmK;
          float kTone = (kSignal * 2.55) / (0.44 + kSignal * 3.45);
          float centerCanopyBoost = 1.0 + 0.62 * smoothstep(0.88, 0.50, screenUvB.x);
          vec3 kelpGlow = vec3(0.32, 0.165, 0.026) * min(kTone * centerCanopyBoost, 0.60) * (0.46 + 0.54 * edgeAtten) * rippleBreakup * (0.58 + 0.42 * upperRimClean);

          // Translucent ocean teal-slate glass base with lifted slate-teal trough floor (Boxes 2 & 4!)
          vec3 darkTealGlass = mix(vec3(0.018, 0.088, 0.096), vec3(0.014, 0.072, 0.082), rightFlankB);
          vec3 deepDimpleGlass = vec3(0.011, 0.052, 0.062);
          vec3 beerB = exp(-vec3(0.42, 0.13, 0.12) * (0.40 + 0.12 * dist));
          float invLuma = max(dot(invScene, vec3(0.299, 0.587, 0.114)), mix(0.100, 0.038, upperRimClean));
          vec3 cleanInvTeal = vec3(invLuma * 0.48, invLuma * 1.04, invLuma * 1.09);
          vec3 underCol = mix(cleanInvTeal, invScene * vec3(0.98, 0.76, 0.52), warmK * 0.34 * upperRimClean) * (0.74 + 0.26 * upperRimClean) * beerB * 0.52;
          underCol = mix(underCol, darkTealGlass, clamp(0.32 + troughDark * 0.36, 0.0, 0.66));
          underCol = mix(underCol, deepDimpleGlass, smoothstep(0.42, 0.80, troughDark) * 0.56);

          // Silky Fresnel liquid-glass dome sheen
          float domeLift = (0.32 + 0.68 * tirF) * (0.32 + 0.68 * ndUnder) * (1.0 - troughDark * 0.60);
          underCol += vec3(0.016, 0.058, 0.066) * domeLift * (0.75 + 0.25 * uSunIntensity);

          // Pure ocean teal-slate neutralization on non-kelp water (B >= G > R -> ZERO olive-khaki!)
          float uLuma = dot(underCol, vec3(0.299, 0.587, 0.114));
          vec3 tealSlateNeutral = vec3(uLuma * 0.47, uLuma * 1.03, uLuma * 1.08);
          underCol = mix(underCol, tealSlateNeutral, (1.0 - warmK) * 0.90);
          underCol.g = mix(underCol.g, min(underCol.g, underCol.b * 1.01 + 0.002), (1.0 - warmK));

          // Integrate subdued warm amber-ochre reflection smoothly inside teal-slate water absorption (never brighter than direct kelp! Box 1!)
          underCol = mix(underCol, underCol * 0.86 + kelpGlow, 0.88);

          // Silky silver-cyan liquid-glass specular highlights (softened transitions, calm right flank! Boxes 2 & 4!)
          vec3 H_b = normalize(uSunDir * vec3(1.0, -0.32, 1.0) + V);
          vec3 NbSpec = normalize(geoBackN + vec3(slopeB.x * 0.34, 0.0, slopeB.y * 2.25));
          float ndSpec = clamp(dot(NbSpec, L_under), 0.0, 1.0);
          float nhSpec = max(dot(NbSpec, H_b), 0.0);
          float waveSlopeMask = smoothstep(0.14, 0.80, length(swellB * 0.62 + swellB2 * 0.54 + midB * 0.48 + fineB * 0.30));
          float noHorizBar = smoothstep(1.18 + edgeWave, 0.40 + edgeWave, dzCamB) * smoothstep(snellWaveY - 0.001, snellWaveY + 0.012, screenUvB.y);
          float rippleCrestGate = smoothstep(0.26, 0.84, ridgeCrest);
          float broadFoldSpec = pow(ndSpec, 5.2) * 0.36 * waveSlopeMask * (1.0 - troughDark * 0.52);
          float tautFacetSpec = (pow(ndSpec, 12.0) * 0.85 * rippleCrestGate + pow(nhSpec, 36.0) * 1.05 * rippleCrestGate) * (0.30 + 0.70 * waveSlopeMask);
          float microGlint = pow(nhSpec, 88.0) * smoothstep(0.40, 0.88, ridgeCrest) * 0.95;
          float rawSpecTotal = (broadFoldSpec + tautFacetSpec + microGlint) * noHorizBar * mix(1.10, 1.05, rightFlankB) * rightCalmB;
          float softSpec = rawSpecTotal / (1.0 + rawSpecTotal * 1.25);
          float critLipBand = smoothstep(0.06, 0.46, snellFeatherY) * smoothstep(0.88, 0.46, snellFeatherY);
          float sunBreakZone = exp(-pow((screenUvB.x - 0.69) / 0.085, 2.0));
          float critRipStreak = critLipBand * smoothstep(0.34, 0.86, ridgeCrest) * smoothstep(0.16, 0.72, abs(midB.y + fineB.y));
          vec3 coolSilverB = vec3(0.70, 0.91, 0.95);
          underCol += coolSilverB * softSpec * (0.72 + 0.28 * uSunIntensity);
          underCol += vec3(0.58, 0.86, 0.92) * critRipStreak * (0.28 + 0.38 * sunBreakZone) * (0.66 + 0.34 * uSunIntensity);

          // UNIFIED SINGLE-MESH WATERLINE (Soft shallow-DOF translucent sea-glass lower roll! Box 3!)
          float dMenB = menCutB - screenUvB.y;
          float leftBevelB = 1.0 - smoothstep(0.46, 0.66, screenUvB.x);
          float menThickB = 0.0060 + 0.0020 * smoothstep(0.46, 0.84, screenUvB.x);
          if (dMenB > -0.003 && dMenB < menThickB * 2.6) {
            float darkCoreB = exp(-pow((dMenB - menThickB * 0.28) / (menThickB * 0.30), 2.0));
            float innerRollB = exp(-pow((dMenB - menThickB * 0.70) / (menThickB * 0.34), 2.0));
            underCol = mix(underCol, vec3(0.018, 0.072, 0.080), darkCoreB * mix(0.32, 0.12, leftBevelB));
            underCol = mix(underCol, mix(underCol * 1.06, vec3(0.38, 0.68, 0.72), 0.34), innerRollB * mix(0.24, 0.34, leftBevelB));
            backAlpha = max(backAlpha, darkCoreB * mix(0.86, 0.66, leftBevelB) * topSeamAA);
          }
          // Capillary-normal-driven anisotropic elongated right-rim micro-glints (replaces pasted round dots! Loop 161 Box 4!)
          float rightRimZone = smoothstep(0.82, 0.96, screenUvB.x) * exp(-pow((dMenB - 0.013) / 0.0085, 2.0));
          float capPeakGlint = pow(max(0.0, nhSpec), 72.0) * smoothstep(0.45, 0.90, abs(midB.y) * 0.7 + abs(fineB.y) * 0.9);
          underCol += vec3(0.88, 0.97, 0.99) * capPeakGlint * rightRimZone * 1.45 * topSeamAA;

          // Clean volume scatter blend across the Snell edge
          float fogEdge = max(smoothstep(0.76 + edgeWave, 1.20 + edgeWave, dzCamB), 1.0 - snellFeatherY);
          underCol = mix(underCol, vec3(0.016, 0.098, 0.104), fogEdge * mix(0.28, 0.16, rightFlankB));
          fragColor = vec4(finishOut(underCol), backAlpha);
          return;
        }

        // Crisp liquid-silver specular highlights dancing across the undulating TIR ceiling ridges
        vec3 H = normalize(uSunDir + V);
        float NdotH = max(dot(-N, H), 0.0);
        float rawUnderG = pow(NdotH, 360.0) * 1.15 + pow(NdotH, 56.0) * 0.20;
        vec3 silverGlint = vec3(0.92, 1.00, 1.00) * (rawUnderG / (1.0 + rawUnderG * 0.55)) * uSunIntensity;

        // Warm radiant top-center sun burst at Snell's window
        vec3 sunUpV = getUnderSunDir();
        float vortexAlign = max(dot(rayDir, sunUpV), 0.0);
        float sunVortex = (pow(max(vortexAlign, 1e-4), 20.0) * 3.65 + pow(max(vortexAlign, 1e-4), 8.0) * 0.85) * (1.0 - F.g * 0.85);
        vec3 surfCol = mix(skyRefracted, reflectedCol, F) + snellSheen + silverGlint + vec3(1.20, 1.22, 1.12) * sunVortex * uSunIntensity;

        // Preserve sculpted ceiling in Underwater View, AND render authentic darkened translucent sea-glass TIR underside + meniscus roll in Split View (zero duplicate mesh, zero pasted texture!)
        float isWaterlineCam = 1.0 - smoothstep(0.35, 1.15, abs(cameraPosition.y - uSurfaceY));
        vec3 beerSurf = exp(-uSigma * max(0.0, dist - 2.0) * 0.38);
        vec3 waterVol = getWaterVolumeColor(rayDir);
        float underAngleFade = smoothstep(0.025, 0.24, rayDir.y);
        float distFade = exp(-max(0.0, dist - 18.0) * 0.026);
        float vis = clamp(underAngleFade * distFade, 0.0, 1.0);
        vec3 finalUnder = mix(waterVol, surfCol * mix(vec3(1.0), beerSurf, 0.36), vis);
        float outAlpha = 1.0;

        if (isWaterlineCam > 0.02) {
          // True 3D single-mesh backside TIR: real NOAA FFT + Gerstner waves receding continuously from the waterline to the horizon!
          float dMenLow = clamp(-splitNearDelta, 0.0, 0.14);
          float distWedge = 1.0 - smoothstep(10.0, 32.0, dist);
          float horizonFeather = smoothstep(0.002, 0.085, max(rayDir.y, 0.0));
          float nearBackGate = clamp(distWedge * mix(0.65, 1.0, horizonFeather), 0.0, 1.0);
          vec2 uvWl = clamp((vClipPos.xy / max(vClipPos.w, 1e-5)) * 0.5 + 0.5, vec2(0.005), vec2(0.995));
          // Strongly slope-warped live underwater reflection (mirrors golden kelp & cyan shafts across the real 3D underside waves)
          vec2 mirUvWl = clamp(vec2(uvWl.x + totalSlope.x * 0.052, uvWl.y - 0.055 - dMenLow * 1.45 + totalSlope.y * 0.064), vec2(0.01), vec2(0.99));

          vec3 liveUnderRefl = waterVol;
          if (uHasRefract > 0.5) {
            float blurLod = 1.45 + smoothstep(0.0, 14.0, dist) * 0.95;
            vec3 rC = textureLod(tRefract, mirUvWl, blurLod).rgb;
            vec3 rL = textureLod(tRefract, clamp(mirUvWl + vec2(-0.015, 0.005), vec2(0.01), vec2(0.99)), blurLod + 0.55).rgb;
            vec3 rR = textureLod(tRefract, clamp(mirUvWl + vec2( 0.015,-0.005), vec2(0.01), vec2(0.99)), blurLod + 0.55).rgb;
            vec3 rBlur = min((rC * 0.50 + (rL + rR) * 0.25), vec3(1.50));
            float rLum = dot(rBlur, vec3(0.299, 0.587, 0.114));
            liveUnderRefl = rBlur * vec3(0.94, 1.05, 1.00) + rBlur * smoothstep(0.16, 0.68, rLum) * 1.05;
          }

          // Cohesive 3D liquid-glass underside shading (deep translucent emerald-teal troughs + luminous backlit Caribbean turquoise crests)
          vec3 L_belly = normalize(vec3(uSunDir.x * 0.55, -0.52, uSunDir.z * 0.85));
          float ndBelly = clamp(dot(-N, L_belly), 0.0, 1.0);
          float glassSlope = clamp(length(totalSlope) * 1.55, 0.0, 1.0);
          float troughShadow = smoothstep(0.64, 0.12, ndBelly) * (0.42 + 0.58 * glassSlope);
          vec3 deepTroughCol = vec3(0.006, 0.075, 0.095) * uSunIntensity;
          vec3 backlitBellyCol = mix(waterVol * 1.15, vec3(0.036, 0.36, 0.42) * uSunIntensity, 0.55);
          vec3 glassVolume = mix(backlitBellyCol, deepTroughCol, clamp(0.26 + troughShadow * 0.58, 0.0, 0.86));

          // Combine real 3D liquid-glass volume with blurred glowing TIR underwater reflection & Snell sky-window transmission
          vec3 tirGlass = mix(glassVolume, liveUnderRefl, clamp(0.52 + 0.36 * F.g - troughShadow * 0.22, 0.22, 0.88));
          tirGlass = mix(tirGlass, skyRefracted * 0.85, (1.0 - F.g) * 0.32);
          // Crisp-yet-silky 3D liquid-glass specular ripples matching the top ocean lighting
          float bellyFoldSpec = pow(max(dot(-N, H), 0.0), 34.0) * 0.48 * (0.30 + 0.70 * glassSlope);
          tirGlass += vec3(0.76, 0.98, 0.98) * bellyFoldSpec * uSunIntensity + silverGlint * 0.52 + snellSheen * 0.38;
          // Distance attenuation into clear turquoise underwater volume toward the horizon
          tirGlass = mix(waterVol, tirGlass, distWedge);

          float wlAlpha = clamp((0.68 + 0.28 * F.g) * nearBackGate, 0.0, 0.94);
          finalUnder = mix(finalUnder, tirGlass, isWaterlineCam);
          outAlpha = mix(1.0, wlAlpha, isWaterlineCam);
        }
        fragColor = vec4(finishOut(finalUnder), outAlpha);
      }
    `,
  });

  const surfMesh = new THREE.Mesh(surfGeo, surfMat);
  surfMesh.renderOrder = 5;
  surfMesh.frustumCulled = false;
  surfMesh.matrixAutoUpdate = false;
  surfMesh.updateMatrix();

  // 1-Draw-Call GPU-Driven Wind-Sheared Volumetric Crest Spray & Fine Mist (Air View only, 0ms CPU!)
  const sprayCount = isMobileDev ? 120 : 280;
  const sprayGeo = new THREE.BufferGeometry();
  const sprayPos = new Float32Array(sprayCount * 3);
  const spraySeed = new Float32Array(sprayCount * 4);
  for (let i = 0; i < sprayCount; i++) {
    const h1 = Math.sin(i * 127.1 + 311.7) * 43758.5453;
    const h2 = Math.sin(i * 269.5 + 183.3) * 43758.5453;
    const h3 = Math.sin(i * 419.2 + 371.9) * 43758.5453;
    const h4 = Math.sin(i * 113.5 + 271.9) * 43758.5453;
    const rx = h1 - Math.floor(h1);
    const rz = h2 - Math.floor(h2);
    const rPhase = h3 - Math.floor(h3);
    const rSize = h4 - Math.floor(h4);
    // Distribute across foreground/midground wave zone ahead of camera
    sprayPos[i * 3 + 0] = (rx - 0.5) * 42.0;
    sprayPos[i * 3 + 1] = 12.2;
    sprayPos[i * 3 + 2] = -3.5 - Math.pow(rz, 1.35) * 36.0;
    spraySeed[i * 4 + 0] = rPhase;
    spraySeed[i * 4 + 1] = 0.65 + rSize * 1.15;
    spraySeed[i * 4 + 2] = (rx - 0.5) * 2.0;
    spraySeed[i * 4 + 3] = rz;
  }
  sprayGeo.setAttribute('position', new THREE.BufferAttribute(sprayPos, 3));
  sprayGeo.setAttribute('aSeed', new THREE.BufferAttribute(spraySeed, 4));
  const crestSprayMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    uniforms: {
      uTime: KELP_UNIFORMS.uTime,
      uSunDir: KELP_UNIFORMS.uSunDir,
      uSunIntensity: KELP_UNIFORMS.uSunIntensity,
      uWaterY: { value: SURFACE_Y },
      uDirectOut: KELP_UNIFORMS.uDirectOut,
      uDirectExp: KELP_UNIFORMS.uDirectExp,
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
    },
    vertexShader: `
      ${FFT_OCEAN_GLSL}
      uniform float uTime;
      uniform float uWaterY;
      uniform float uPixelRatio;
      in vec4 aSeed;
      out float vAlpha;
      out float vKind;
      out float vSunLit;
      void main() {
        // Anchor lattice loosely to camera XZ in world space so spray always covers visible breaking crests
        vec2 camSnap = floor(cameraPosition.xz * 0.25) * 4.0;
        vec2 baseXZ = camSnap + position.xz;
        float dist = length(baseXZ - cameraPosition.xz);
        float distFade = 1.0 - smoothstep(14.0, 40.0, dist);
        GerstnerResult gw = evalGerstnerGravityWaves(baseXZ, uTime, 0.95 * distFade, dist);
        float crestDrive = smoothstep(0.28, 0.52, gw.disp.y) * smoothstep(0.62, 0.26, gw.jacobian);
        float life = fract(uTime * (0.28 + 0.14 * aSeed.y) + aSeed.x);
        float env = sin(life * 3.14159265) * smoothstep(0.0, 0.18, life);
        // Wind-sheared parabolic spray plume lifting off breaking wave crest
        vec2 windDrift = vec2(0.55 + 0.35 * aSeed.z, -1.15) * life * (0.65 + 0.55 * aSeed.y);
        float liftY = (life * (1.25 - 0.65 * life)) * (0.42 + 0.52 * aSeed.y) * (0.55 + 0.45 * crestDrive);
        vec3 wp = vec3(baseXZ.x + gw.disp.x + windDrift.x, uWaterY + gw.disp.y + 0.04 + liftY, baseXZ.y + gw.disp.z + windDrift.y);
        vec4 mv = modelViewMatrix * vec4(wp, 1.0);
        gl_Position = projectionMatrix * mv;
        float camDepth = max(1.5, -mv.z);
        float pSize = (24.0 + 34.0 * aSeed.y) * (0.65 + 0.55 * life) * uPixelRatio / camDepth;
        gl_PointSize = clamp(pSize * step(0.06, crestDrive), 0.0, 48.0);
        vAlpha = crestDrive * env * distFade * smoothstep(3.5, 7.5, dist) * 0.26;
        vKind = aSeed.w;
        vSunLit = clamp(0.55 + 0.45 * life, 0.0, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uSunIntensity;
      uniform float uDirectOut;
      uniform float uDirectExp;
      in float vAlpha;
      in float vKind;
      in float vSunLit;
      out vec4 fragColor;
      void main() {
        if (vAlpha < 0.004) discard;
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot(p, p);
        if (r2 > 1.0) discard;
        // Soft billowing mist cloud + fine wind-blown spray micro-droplet sparkles
        float softMist = pow(max(0.0, 1.0 - r2), 2.15);
        float speckle = smoothstep(0.42, 0.88, fract(sin(dot(floor((p + 1.0) * 6.5) + vKind * 17.0, vec2(12.9898, 78.233))) * 43758.5453));
        float shape = softMist * (0.62 + 0.65 * speckle * smoothstep(0.9, 0.15, r2));
        vec3 sprayCol = mix(vec3(0.76, 0.89, 0.94), vec3(1.00, 0.99, 0.97), vSunLit) * uSunIntensity;
        if (uDirectOut > 0.5) {
          vec3 x = sprayCol * uDirectExp;
          sprayCol = pow(clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0), vec3(1.0 / 2.2));
        }
        fragColor = vec4(sprayCol, clamp(vAlpha * shape, 0.0, 0.55));
      }
    `,
  });
  const crestSprayPts = new THREE.Points(sprayGeo, crestSprayMat);
  crestSprayPts.renderOrder = 6;
  crestSprayPts.frustumCulled = false;
  // Camera-locked 3D meniscus underside ribbon (56x5 quads = 560 tris, only visible in Split View!)
  // Top edge (v=1) is Newton-pinned 1:1 to exact wd==0 dome-port curve; bottom edge (v=0) recedes into 3D space
  // with native hardware depthTest against foreground kelp & real 3D perspective wave interpolation.
  const ribbonGeo = new THREE.PlaneGeometry(2, 1, 56, 5);
  const meniscusRibbonMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      ...KELP_UNIFORMS,
      uSurfaceY:    { value: SURFACE_Y },
      uFftOcean:    { value: fftOcean.texture },
      uWaveScale:   { value: 1.12 },
      uFftDomains:  { value: new THREE.Vector3(fftOcean.L, fftOcean.L2, fftOcean.L3) },
      uInvViewProj: { value: new THREE.Matrix4() },
      tRefract:     { value: refractTex },
      uHasRefract:  { value: refractTex ? 1.0 : 0.0 },
    },
    vertexShader: `
      uniform float uSurfaceY;
      uniform mat4 uInvViewProj;
      ${FFT_OCEAN_GLSL}
      ${UNDERWATER_GLSL_COMMON}
      out vec2 vRibUv;
      out vec2 vScreenUv;
      out float vBellyH;
      out float vWedgeT;
      out vec3 vWorldPos;

      float evalDomeWaveY(float ndcX, float ndcY) {
        vec4 nc = uInvViewProj * vec4(ndcX, ndcY, -0.6665, 1.0);
        vec3 np = nc.xyz / max(nc.w, 1e-5);
        vec3 wN = sampleNoaaFftOcean(np.xz, 1.0);
        GerstnerResult gwN = evalGerstnerGravityWaves(np.xz, uTime, 0.96, 0.25);
        float domeSlosh = 0.015 * sin(np.x * 7.2 + np.z * 4.5 + uTime * 1.15)
                        + 0.008 * cos(np.x * 15.8 - np.z * 8.4 - uTime * 1.65)
                        + 0.004 * sin(np.x * 29.0 + uTime * 2.1)
                        + 0.036 * smoothstep(-0.02, 0.22, np.x - cameraPosition.x);
        return np.y - (uSurfaceY + wN.x * 1.15 + gwN.disp.y + domeSlosh);
      }

      void main() {
        float ndcX = position.x;        // [-1, 1]
        float vParam = position.y + 0.5; // [0, 1]: 1.0 = top waterline seam, 0.0 = receding bottom edge

        // 4-step secant/Newton solver to lock top edge 1:1 to exact wd == 0 curve
        float ndcTop = 0.0;
        float e0 = evalDomeWaveY(ndcX, ndcTop);
        float e1 = evalDomeWaveY(ndcX, ndcTop + 0.05);
        float dErr = max((e1 - e0) / 0.05, 0.05);
        for (int i = 0; i < 3; i++) {
          ndcTop = clamp(ndcTop - e0 / dErr, -0.95, 0.95);
          e0 = evalDomeWaveY(ndcX, ndcTop);
        }

        vec4 topClip = uInvViewProj * vec4(ndcX, ndcTop, -0.6665, 1.0);
        vec3 topPos = topClip.xyz / max(topClip.w, 1e-5);
        float bellyH = max(0.0, topPos.y - cameraPosition.y);

        // Organic wave-driven droop in clip space where the crest rises above the lens
        float bellyPresence = smoothstep(0.0002, 0.010, bellyH);
        float edgeUndul = (0.016 * sin(ndcX * 6.5 + uTime * 0.85) + 0.008 * cos(ndcX * 13.5 - uTime * 1.25)) * bellyPresence;
        float ndcDrop = (0.024 + smoothstep(0.0, 0.042, bellyH) * 0.56 + edgeUndul) * bellyPresence;

        float wedgeT = 1.0 - vParam; // 0 at waterline seam, 1 at receding horizon
        float ndcY = ndcTop - wedgeT * ndcDrop;
        // Recede in clip Z from dome port (-0.6665) into 3D scene (~0.88 -> ~5.5m) so hardware depthTest lets closer kelp pass in front!
        float ndcZ = mix(-0.6662, 0.88, wedgeT * wedgeT);

        vec4 wClip = uInvViewProj * vec4(ndcX, ndcY, ndcZ, 1.0);
        vWorldPos = wClip.xyz / max(wClip.w, 1e-5);
        vRibUv = vec2(ndcX * 0.5 + 0.5, vParam);
        vScreenUv = vec2(ndcX * 0.5 + 0.5, ndcY * 0.5 + 0.5);
        vBellyH = bellyH;
        vWedgeT = wedgeT;
        gl_Position = vec4(ndcX, ndcY, ndcZ, 1.0);
      }
    `,
    fragmentShader: `
      ${FFT_OCEAN_GLSL}
      ${UNDERWATER_GLSL_COMMON}
      uniform sampler2D tRefract;
      uniform float uHasRefract;
      in vec2 vRibUv;
      in vec2 vScreenUv;
      in float vBellyH;
      in float vWedgeT;
      in vec3 vWorldPos;
      out vec4 fragColor;

      vec3 finishRibOut(vec3 col) {
        if (uDirectOut > 0.5) {
          vec3 x = col * uDirectExp;
          return pow(clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0), vec3(1.0 / 2.2));
        }
        return col;
      }

      void main() {
        float bellyPresence = smoothstep(0.0002, 0.010, vBellyH);
        // Organic ripple-feathered bottom transition (zero straight cut!)
        float edgeRip = 0.06 * sin(vRibUv.x * 22.0 + uTime * 0.9) + 0.04 * cos(vRibUv.x * 41.0 - uTime * 1.2);
        float alphaEnv = smoothstep(0.0, 0.025, vWedgeT) * (1.0 - smoothstep(0.62 + edgeRip, 1.0, vWedgeT)) * bellyPresence;
        if (alphaEnv < 0.004) discard;

        // Perspective-foreshortened receding ocean ceiling (broad curved glass ribbons -> compressed horizontal wavelets)
        float perspZ = 1.0 / (0.14 + (1.0 - vWedgeT) * 0.86);
        vec2 worldCeil = vec2(vRibUv.x * 2.5 + cameraPosition.x * 0.30, perspZ * 1.65 - uTime * 0.28);
        vec3 fftCeil = sampleNoaaFftOcean(vec2(worldCeil.x * 1.15, worldCeil.y * 2.05), 1.0);
        vec2 cWarp = worldCeil + fftCeil.yz * 0.55 + vec2(sin(worldCeil.y * 3.1 + uTime * 0.4), cos(worldCeil.x * 2.7 - uTime * 0.35)) * 0.28;
        float r1 = sin(cWarp.x * 2.6 + cWarp.y * 6.2 + fftCeil.x * 3.4);
        float r2 = cos(cWarp.x * 5.4 - cWarp.y * 10.8 + r1 * 0.85);
        float r3 = sin(cWarp.x * 9.2 + cWarp.y * 16.5 - r2 * 0.65 - uTime * 0.75);
        float farDamp = 1.0 - smoothstep(0.55, 0.98, vWedgeT) * 0.50;
        float slopeX = (fftCeil.y * 0.65 + cos(worldCeil.x * 2.0 + worldCeil.y * 6.4) * 0.16) * farDamp;
        float slopeY = (fftCeil.z * 1.65 + r1 * 0.52 + r2 * 0.30 + r3 * 0.16) * farDamp;

        vec2 refrUv = clamp(vScreenUv + vec2(slopeX * 0.0055, slopeY * 0.020) * (1.0 - vWedgeT * 0.35), vec2(0.005), vec2(0.995));
        float mirDrop = 0.045 + (1.0 - vWedgeT) * 0.25;
        vec2 mirUv = clamp(vec2(vScreenUv.x + slopeX * 0.007, vScreenUv.y - mirDrop + slopeY * 0.026), vec2(0.005), vec2(0.995));

        vec3 refrUnder = vec3(0.04, 0.38, 0.48);
        vec3 glowingRefl = vec3(0.06, 0.44, 0.52);
        if (uHasRefract > 0.5) {
          refrUnder = textureLod(tRefract, refrUv, 0.80 + vWedgeT * 0.60).rgb;
          vec3 mC = textureLod(tRefract, mirUv, 2.15 + vWedgeT * 0.55).rgb;
          vec3 mS = textureLod(tRefract, clamp(mirUv + vec2(0.015, -0.006), vec2(0.005), vec2(0.995)), 2.65 + vWedgeT * 0.55).rgb;
          vec3 reflBlur = min(mC * 0.56 + mS * 0.44, vec3(1.50));
          float rLum = dot(reflBlur, vec3(0.299, 0.587, 0.114));
          glowingRefl = reflBlur * vec3(0.94, 1.06, 1.00) + reflBlur * smoothstep(0.14, 0.60, rLum) * 1.25;
        }

        vec3 uN = normalize(vec3(slopeX * 0.42, -1.0, slopeY * 0.78));
        vec3 uV = normalize(vec3(0.0, -0.24 - (1.0 - vWedgeT) * 0.42, 0.92));
        float fresnelTIR = pow(1.0 - clamp(dot(-uN, uV), 0.0, 1.0), 1.9);
        float troughDark = smoothstep(0.26, -0.64, slopeY);
        float crestBright = smoothstep(-0.06, 0.78, slopeY);

        // High-contrast glossy liquid-glass TIR volume (matching waterline-distortion.webp & NB3 target)
        vec3 deepTrough = vec3(0.005, 0.068, 0.088) * uSunIntensity;
        vec3 brightCrest = mix(glowingRefl * 1.32, vec3(0.76, 0.96, 0.94) * uSunIntensity, 0.42);
        vec3 tirCol = mix(refrUnder, glowingRefl, clamp(0.46 + 0.44 * fresnelTIR, 0.34, 0.88));
        tirCol = mix(tirCol, deepTrough, troughDark * 0.74);
        tirCol = mix(tirCol, brightCrest, crestBright * (0.36 + 0.34 * fresnelTIR));

        vec3 uL = normalize(vec3(-0.15, -0.45, 0.88));
        float specGlint = pow(max(dot(-uN, uL), 0.0), 8.5) * crestBright * (0.45 + 0.55 * (1.0 - vWedgeT));
        tirCol += vec3(0.84, 0.98, 0.97) * specGlint * 0.82 * uSunIntensity;

        fragColor = vec4(finishRibOut(tirCol), alphaEnv * 0.94);
      }
    `,
  });
  const meniscusRibbonMesh = new THREE.Mesh(ribbonGeo, meniscusRibbonMat);
  meniscusRibbonMesh.renderOrder = 6;
  meniscusRibbonMesh.frustumCulled = false;

  // surfMesh is rendered in its own surfScene after refractRT capture for true Snell refraction!
  return { group, surfMat, surfMesh, crestSprayPts, directSkyMesh, domeMat, directSkyMat, meniscusRibbonMesh, meniscusRibbonMat };
}
