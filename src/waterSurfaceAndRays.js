import * as THREE from 'three';
import {
  SURFACE_Y,
  KELP_UNIFORMS,
  UNDERWATER_GLSL_COMMON,
  createRng,
} from './kelpConstants.js';
import { FFT_OCEAN_GLSL } from './fftOcean.js';

// =========================================================================
// DUAL-DOMAIN OPEN OCEAN SURFACE (ABOVE + BELOW WATER) & SEAMLESS GODRAYS
// =========================================================================


// Synthesize seamless 256x256 periodic 48-harmonic capillary wave-spectrum normal map (Crest OceanNormalMapping.hlsl)
function createCapillarySpectrumNormalTex() {
  const N = 256;
  const H = new Float32Array(N * N);
  let seed = 133791;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const waves = [];
  for (let i = 0; i < 48; i++) {
    const ang = (i / 48) * Math.PI * 2.0 + (rand() - 0.5) * 0.35;
    const freq = 3 + Math.floor(Math.pow(rand(), 1.05) * 34);
    const kx = Math.round(Math.cos(ang) * freq);
    const kz = Math.round(Math.sin(ang) * freq);
    if (kx === 0 && kz === 0) continue;
    const kLen = Math.hypot(kx, kz);
    // Physical k^-2.2 capillary-gravity tail
    const amp = (0.48 / Math.pow(kLen, 1.30)) * (0.7 + 0.6 * rand());
    waves.push([kx, kz, amp, rand() * Math.PI * 2.0]);
  }
  const tau = Math.PI * 2.0;
  for (let y = 0; y < N; y++) {
    const v = y / N;
    for (let x = 0; x < N; x++) {
      const u = x / N;
      let s = 0.0;
      for (let w = 0; w < waves.length; w++) {
        const [kx, kz, amp, ph] = waves[w];
        s += Math.sin(tau * (kx * u + kz * v) + ph) * amp;
      }
      H[y * N + x] = s;
    }
  }
  const data = new Uint8Array(N * N * 4);
  const strength = 5.4;
  for (let y = 0; y < N; y++) {
    const ym = (y - 1 + N) & (N - 1);
    const yp = (y + 1) & (N - 1);
    for (let x = 0; x < N; x++) {
      const xm = (x - 1 + N) & (N - 1);
      const xp = (x + 1) & (N - 1);
      const dx = (H[y * N + xp] - H[y * N + xm]) * strength;
      const dz = (H[yp * N + x] - H[ym * N + x]) * strength;
      const inv = 1.0 / Math.hypot(dx, 1.0, dz);
      const o = (y * N + x) * 4;
      data[o]     = Math.max(0, Math.min(255, Math.round((-dx * inv * 0.5 + 0.5) * 255)));
      data[o + 1] = Math.max(0, Math.min(255, Math.round((-dz * inv * 0.5 + 0.5) * 255)));
      data[o + 2] = Math.max(0, Math.min(255, Math.round((inv * 0.5 + 0.5) * 255)));
      data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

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

export function createWaterSurfaceAndRays(fftOcean, underwaterReflTex = null, isMobileDev = false, waterSimTex = null, simBounds = new THREE.Vector4(0, -4, 1/56, 1/56), refractTex = null, refractDepthTex = null) {
  const group = new THREE.Group();
  const capNormalTex = createCapillarySpectrumNormalTex();
  const foamLaceTex = createFoamLaceR8Tex();

  const domeGeo = new THREE.SphereGeometry(310, 32, 20);
  const domeMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      ...KELP_UNIFORMS,
      uSurfaceY: { value: SURFACE_Y },
    },
    vertexShader: /* glsl */ `
      out vec3 vWorldDir;
      out float vWorldY;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        wp.x += cameraPosition.x;
        wp.z += cameraPosition.z;
        vWorldDir = normalize(wp.xyz - cameraPosition);
        vWorldY = wp.y;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}
      uniform float uSurfaceY;
      in vec3 vWorldDir;
      in float vWorldY;
      out vec4 fragColor;
      void main() {
        vec3 dir = normalize(vWorldDir);
        float airMask = smoothstep(uSurfaceY - 0.02, uSurfaceY + 0.08, vWorldY);
        vec3 waterCol = (airMask < 0.995) ? getWaterVolumeColor(dir) : vec3(0.0);
        vec3 skyCol   = (airMask > 0.005) ? evalCoastalDaySky(vec3(dir.x, max(0.0, dir.y), dir.z), true) : vec3(0.0);
        fragColor = vec4(mix(waterCol, skyCol, airMask), 1.0);
      }
    `,
  });
  const domeMesh = new THREE.Mesh(domeGeo, domeMat);
  domeMesh.renderOrder = -10;
  domeMesh.frustumCulled = false;
  domeMesh.matrixAutoUpdate = false;
  domeMesh.updateMatrix();
  domeMesh.layers.enable(1);
  group.add(domeMesh);

  const OCEAN_SIZE = 740.0;
  const oceanSegs = isMobileDev ? 68 : 96;
  const surfGeo = new THREE.PlaneGeometry(OCEAN_SIZE, OCEAN_SIZE, oceanSegs, oceanSegs);
  surfGeo.rotateX(-Math.PI * 0.5);
  const pos = surfGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const nx = pos.getX(i) / (OCEAN_SIZE * 0.5);
    const nz = pos.getZ(i) / (OCEAN_SIZE * 0.5);
    const x = Math.sign(nx) * Math.pow(Math.abs(nx), 2.35) * (OCEAN_SIZE * 0.5);
    const z = Math.sign(nz) * Math.pow(Math.abs(nz), 2.35) * (OCEAN_SIZE * 0.5);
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
    uniforms: {
      ...KELP_UNIFORMS,
      uSurfaceY:       { value: SURFACE_Y },
      uFftOcean:       { value: fftOcean.texture },
      uWaveScale:      { value: 0.95 },
      uFftDomains:     { value: new THREE.Vector3(fftOcean.L, fftOcean.L2, fftOcean.L3) },
      tUnderwaterRefl: { value: underwaterReflTex },
      uReflMatrix:     { value: new THREE.Matrix4() },
      uHasRefl:        { value: underwaterReflTex ? 1.0 : 0.0 },
      uWaterSim:       { value: waterSimTex },
      uSimBounds:      { value: simBounds },
      uHasSim:         { value: waterSimTex ? 1.0 : 0.0 },
      uCapNormalTex:   { value: capNormalTex },
      uFoamLaceTex:    { value: foamLaceTex },
      tRefract:        { value: refractTex },
      tRefractDepth:   { value: refractDepthTex },
      uHasRefract:     { value: (refractTex && refractDepthTex) ? 1.0 : 0.0 },
    },
    vertexShader: /* glsl */ `
      uniform float uCurrentStr;
      uniform float uSurfaceY;
      uniform mat4 uReflMatrix;
      uniform sampler2D uWaterSim;
      uniform vec4 uSimBounds;
      uniform float uHasSim;
      uniform sampler2D uCapNormalTex;
      uniform sampler2D uFoamLaceTex;
      ${FFT_OCEAN_GLSL}

      out vec3 vWorldPos;
      out vec3 vGeoNormal;
      out vec4 vReflClip;
      out float vWaveH;
      out vec2 vSimUv;
      out vec4 vClipPos;

      void main() {
        // Keep the ultra-dense inner mesh core centered on the camera (zero split-view near-plane clip!)
        vec2 camSnap = floor(cameraPosition.xz * 0.5) * 2.0;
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
        float dy = w0.x * 1.48 * hFade;
        vec2 dHoriz = -w0.yz * 0.82 * hFade;
        vec3 displaced = vec3(p.x + dHoriz.x, uSurfaceY + dy + simH, p.z + dHoriz.y);
        vWaveH = dy + simH;
        vGeoNormal = normalize(vec3(-w0.y * 1.52 * hFade, 1.0, -w0.z * 1.52 * hFade));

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
      uniform float uSurfaceY;
      uniform sampler2D uWaterSim;
      uniform float uHasSim;
      uniform sampler2D uCapNormalTex;
      uniform sampler2D uFoamLaceTex;

      uniform sampler2D tRefract;
      uniform sampler2D tRefractDepth;
      uniform float uHasRefract;
      in vec3 vWorldPos;
      in vec3 vGeoNormal;
      in vec4 vReflClip;
      in float vWaveH;
      in vec2 vSimUv;
      in vec4 vClipPos;

      float linearizeWaterDepth(float d) {
        float nearP = 0.2, farP = 420.0;
        return (2.0 * nearP * farP) / (farP + nearP - (d * 2.0 - 1.0) * (farP - nearP));
      }
      out vec4 fragColor;

      // Acerola / GodotOceanWaves (GDC 2019 Atlas) roughness-modulated Schlick Fresnel (eliminates waxy distant sheen!)
      float evalAtlasRoughFresnel(float cosThetaI, float rough) {
        float ci = clamp(cosThetaI, 0.0, 1.0);
        float R0 = 0.02;
        float num = pow(1.0 - ci, 5.0 * exp(-2.69 * rough));
        return clamp(R0 + (1.0 - R0) * num / (1.0 + 22.7 * pow(rough, 1.5)), 0.02, 1.0);
      }

      // Smith masking-shadowing lambda (GodotOceanWaves / Acerola) for physically bounded GGX & SSS!
      float evalSmithLambda(float cosTheta, float alpha) {
        float c = clamp(cosTheta, 0.001, 0.9999);
        float a = c / max(alpha * sqrt(max(1e-4, 1.0 - c * c)), 1e-4);
        float a2 = a * a;
        return (a < 1.6) ? (1.0 - 1.259 * a + 0.396 * a2) / max(3.535 * a + 2.181 * a2, 1e-4) : 0.0;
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

        float simEdgeFade = uHasSim
          * smoothstep(0.01, 0.08, vSimUv.x) * smoothstep(0.99, 0.92, vSimUv.x)
          * smoothstep(0.01, 0.08, vSimUv.y) * smoothstep(0.99, 0.92, vSimUv.y);
        vec4 simSample = (simEdgeFade > 0.005) ? texture(uWaterSim, clamp(vSimUv, vec2(0.01), vec2(0.99))) : vec4(0.0);
        vec2 simN = simSample.ba * simEdgeFade;
        float simWakeFoam = clamp(abs(simSample.r) * 1.9 + length(simN) * 1.35, 0.0, 1.0) * simEdgeFade;

        // =====================================================================
        // SINGLE-SURFACE SIDE LOCK: Prevent steep displaced waves from flipping
        // between above-water and underwater paths (eliminates "2 water surfaces"!)
        // =====================================================================
        bool renderAbove = (cameraPosition.y > uSurfaceY + 1.55) ? true
                         : (cameraPosition.y < uSurfaceY - 1.55) ? false
                         : gl_FrontFacing;

        // =====================================================================
        // PATH A: AIR-FACING TOP SIDE — CLEAN CARIBBEAN OPTICS & BACKLIT SSS
        // Zero fake albedo textures, zero normal-map textures, zero noise normals!
        // =====================================================================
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
          float fragFftW = 1.0 - smoothstep(72.0, 92.0, dist);
          vec3 wCont     = (fragFftW > 0.01) ? sampleNoaaFftOcean(vWorldPos.xz, medWN) : vec3(vWaveH / 1.48, -geoN.x / 1.52, -geoN.z / 1.52);
          vec3 contN     = (fragFftW > 0.01) ? normalize(vec3(-wCont.y * 1.56 * distFade, 1.0, -wCont.z * 1.56 * distFade)) : geoN;

          // Crest OceanNormalMapping.hlsl: 2 counter-scrolling hardware-mipmapped capillary spectrum normal taps
          // Razor-sharp liquid ripples at every distance with ZERO low-frequency oil-slick blobs!
          float capFade   = (1.0 - smoothstep(36.0, 135.0, dist)) * distFade;
          float fineFade  = (1.0 - smoothstep(8.0, 38.0, dist)) * capFade;
          float microFade = (1.0 - smoothstep(2.5, 14.0, dist)) * fineFade;
          vec2 capGrad = vec2(0.0);
          if (capFade > 0.015) {
            vec2 p = vWorldPos.xz;
            vec2 n1 = texture(uCapNormalTex, p * 0.095 + vec2( uTime * 0.032,  uTime * 0.024)).rg * 2.0 - 1.0;
            vec2 n2 = texture(uCapNormalTex, p * 0.245 + vec2(-uTime * 0.042,  uTime * 0.034)).rg * 2.0 - 1.0;
            capGrad = (n1 * 0.46 + n2 * 0.44) * capFade;
            if (fineFade > 0.015) {
              vec2 n3 = texture(uCapNormalTex, p * 0.640 + vec2( uTime * 0.055, -uTime * 0.048)).rg * 2.0 - 1.0;
              capGrad += n3 * 0.34 * fineFade;
            }
            if (microFade > 0.015) {
              vec2 n4 = texture(uCapNormalTex, p * 1.680 + vec2(-uTime * 0.072, -uTime * 0.060)).rg * 2.0 - 1.0;
              capGrad += n4 * 0.36 * microFade;
              float ultraFade = (1.0 - smoothstep(0.5, 5.8, dist)) * microFade;
              if (ultraFade > 0.015) {
                vec2 n5 = texture(uCapNormalTex, p * 4.350 + vec2(uTime * 0.095, -uTime * 0.082)).rg * 2.0 - 1.0;
                capGrad += n5 * 0.26 * ultraFade;
              }
            }
          }

          vec3 macroN = normalize(mix(geoN, contN, 0.80 * fragFftW) + vec3(simN.x * 1.55, 0.0, simN.y * 1.55));
          float grazeDamp = mix(0.18, 0.72, smoothstep(0.03, 0.48, max(dot(macroN, V), 0.0)));
          vec3 N      = normalize(vec3(macroN.x + capGrad.x * grazeDamp, macroN.y, macroN.z + capGrad.y * grazeDamp));

          // Stage 7: LEAN / Toksvig sub-pixel normal variance -> roughness filtering
          vec3 dNdx = dFdx(N);
          vec3 dNdy = dFdy(N);
          float toksvigVar = clamp(dot(dNdx, dNdx) + dot(dNdy, dNdy), 0.0, 0.35);

          float NdotV = max(dot(N, V), 0.001);
          float NdotL = max(dot(N, uSunDir), 0.001);
          float macroNdotV = max(dot(macroN, V), 0.001);
          float surfRough = clamp(mix(0.018, 0.135, smoothstep(10.0, 175.0, dist)) + sqrt(toksvigVar) * 0.20, 0.018, 0.26);
          float F = evalAtlasRoughFresnel(NdotV, surfRough);
          float viewMask  = evalSmithLambda(NdotV, max(0.04, surfRough));
          float lightMask = evalSmithLambda(NdotL, max(0.04, surfRough));
          float smithG    = 1.0 / (1.0 + viewMask + lightMask);
          vec3 refrDir    = refract(-V, macroN, 1.0 / 1.333);

          // Crisp Fresnel sky reflection using capillary-rippled surface normal
          vec3 Nsoft = normalize(mix(vec3(0.0, 1.0, 0.0), N, 0.82));
          vec3 reflDirSoft = reflect(-V, Nsoft);
          reflDirSoft.y = max(reflDirSoft.y, 0.016);
          vec3 skyRefl = evalSkyReflection(reflDirSoft);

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
          float shelfDrop = smoothstep(26.0, 125.0, dist);
          vec3 beerVol = exp(-uSigma * (optDepth + shelfDrop * 12.0) * 1.05);
          float slopeShade = 0.52 + 0.48 * max(dot(macroN, uSunDir), 0.0);

          vec3 deepSapphire  = vec3(0.002, 0.068, 0.195);
          vec3 midTurquoise  = vec3(0.006, 0.295, 0.385);
          vec3 crystalAqua   = vec3(0.018, 0.525, 0.565);
          float farDeep = smoothstep(22.0, 95.0, dist);
          vec3 waterBody = mix(deepSapphire, midTurquoise, clamp(beerVol.g * 0.95 * (1.0 - farDeep * 0.68), 0.0, 1.0));
          waterBody = mix(waterBody, crystalAqua, clamp(beerVol.r * 1.15, 0.0, 1.0) * 0.58 * (1.0 - farDeep * 0.82));
          waterBody *= mix(0.32, 1.08, smoothstep(-0.36, 0.42, waveElev)) * slopeShade * sunVis * uSunIntensity;

          // Sunlit carbonate reef sand bounce glowing through shallow near-camera water
          float shallowMask = (1.0 - smoothstep(10.0, 44.0, dist)) * (1.0 - smoothstep(4.0, 20.0, corridorDist));
          if (shallowMask > 0.02) {
            float bedCaustic = sampleOrganicCaustics(vec3(bedXZ.x, bedY, bedXZ.y), uTime) * 0.42;
            vec3 sandBounce = vec3(0.09, 0.44, 0.48) * (1.0 + bedCaustic) * beerVol * shallowMask * sunVis * uSunIntensity;
            waterBody += sandBounce * 0.12;
          }

          // Radiant Caribbean turquoise-aqua backlit wave-face SSS (glows vividly ONLY where sunlight scatters through a wave face!)
          float waveCrest = smoothstep(-0.02, 0.46, waveElev);
          float upperLip  = smoothstep(0.12, 0.48, waveElev);
          float faceSlope = clamp(1.0 - macroN.y, 0.0, 1.0);
          float faceSteep = smoothstep(0.05, 0.30, length(macroN.xz));
          vec3 sssLightDir = normalize(vec3(uSunDir.x, uSunDir.y * 0.38, uSunDir.z) + macroN * 0.50);
          float cosBack = clamp(dot(V, -sssLightDir), 0.0, 1.0);
          float backScatter = pow(cosBack, 2.1) * 1.10 + pow(cosBack, 5.0) * 1.35;
          float faceTrans = pow(clamp(dot(macroN, uSunDir) * 0.5 + 0.5, 0.0, 1.0), 1.35) * (0.40 + 0.60 * (1.0 - macroNdotV));
          float atlasK1 = max(0.0, waveElev + 0.14) * pow(max(dot(uSunDir, -V), 0.0), 3.0) * pow(0.5 - 0.5 * dot(uSunDir, macroN), 2.0) / (1.0 + lightMask);
          vec3 sssAqua = vec3(0.012, 0.62, 0.62);
          vec3 sssApex = vec3(0.055, 0.88, 0.80);
          float sssDistFade = 1.0 - smoothstep(22.0, 82.0, dist);
          float sssAmt = (waveCrest * (0.30 * faceTrans + 0.78 * backScatter) + faceSlope * waveCrest * 0.45 + upperLip * faceSteep * backScatter * 0.42 + atlasK1 * 0.82) * sssDistFade * sunVis * uSunIntensity;
          vec3 waveSSS = mix(sssAqua, sssApex, clamp(pow(waveCrest, 1.65) + upperLip * 0.25, 0.0, 1.0)) * sssAmt * 0.44;

          // Blazing Smith-GGX microfacet sun glitter road + pinpoint diamond sparkles (real backlit ocean cinematography!)
          vec3 H = normalize(uSunDir + V);
          float NdotH = max(dot(N, H), 0.0);
          float baseGgxRough = mix(0.058, 0.19, smoothstep(8.0, 165.0, dist));
          float ggxRough = sqrt(baseGgxRough * baseGgxRough + toksvigVar * 0.42);
          float ggxA = ggxRough * ggxRough;
          float a2 = ggxA * ggxA;
          float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
          float ggxNdf = a2 / max(3.14159265 * denom * denom, 1e-7);
          float rawSpec = (F * smithG * ggxNdf) / max(4.0 * NdotV * NdotL + 0.08, 0.08) * 0.058;
          // Soft photographic highlight roll-off (eliminates harsh blown-out white glare!)
          float specGlint = rawSpec / (1.0 + rawSpec * 0.72);
          vec2 sUvEarly = (vClipPos.xy / max(vClipPos.w, 1e-5)) * 0.5 + 0.5;
          float botEdgeFade = smoothstep(0.0, 0.028, sUvEarly.y);
          float rawPin = (pow(NdotH, 520.0) * 0.95 + pow(NdotH, 120.0) * 0.22) * smithG * (1.0 - smoothstep(45.0, 185.0, dist)) * botEdgeFade;
          float pinSparkle = rawPin / (1.0 + rawPin * 0.65);
          vec3 sunGleam = vec3(1.06, 1.00, 0.90) * (specGlint * smoothstep(0.0, 0.016, sUvEarly.y) + pinSparkle) * sunVis * uSunIntensity;

          // Natural wind-driven Crest lacy whitecaps on steep breaking crests
          float slopeMag = length(wCont.yz) * distFade;
          float foamDrive = clamp(
            max(
              smoothstep(0.44, 0.84, waveElev * 0.76 + slopeMag * 0.84) * (1.0 - smoothstep(26.0, 105.0, dist)),
              simWakeFoam * 0.56
            ), 0.0, 1.0
          );
          if (foamDrive > 0.02) {
            vec2 parallaxOff = -0.10 * V.xz / max(0.35, NdotV);
            float bubbleMask = texture(uFoamLaceTex, vWorldPos.xz * 0.14 + parallaxOff + vec2(uTime * 0.018, uTime * 0.024)).r;
            waterBody += vec3(0.18, 0.72, 0.76) * bubbleMask * foamDrive * 0.38 * uSunIntensity;
          }

          // TRUE COHESIVE PHYSICAL SNELL-REFRACTED, WAVE-DISTORTED TRANSPARENT WATER:
          float nearSplitClear = (1.0 - smoothstep(2.0, 26.0, dist)) * (1.0 - smoothstep(0.6, 2.6, abs(cameraPosition.y - uSurfaceY)));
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
            // Smooth 4-tap optical capillary refraction filter (silky liquid glass distortion!)
            vec2 blurR = vec2(0.0020, 0.0030) * mix(1.0, 0.35, smoothstep(2.0, 30.0, dist)) * edgeGuard;
            vec3 r1 = texture(tRefract, clamp(refrUv + vec2( blurR.x,  blurR.y), vec2(0.001), vec2(0.999))).rgb;
            vec3 r2 = texture(tRefract, clamp(refrUv + vec2(-blurR.x,  blurR.y), vec2(0.001), vec2(0.999))).rgb;
            vec3 r3 = texture(tRefract, clamp(refrUv + vec2( blurR.x, -blurR.y), vec2(0.001), vec2(0.999))).rgb;
            vec3 r4 = texture(tRefract, clamp(refrUv + vec2(-blurR.x, -blurR.y), vec2(0.001), vec2(0.999))).rgb;
            vec3 refrScene = min((r1 + r2 + r3 + r4) * 0.25, vec3(1.50));
            // Cohesive Caribbean turquoise-aqua transmission: refracted underwater world shines clearly through!
            vec3 beerTrans = exp(-vec3(0.055, 0.012, 0.011) * min(waterThick, 22.0));
            vec3 refractedUnder = refrScene * beerTrans;
            // Only sample underwater dome from tRefract when ray looks DOWN into water (never sky dome behind distant wave crests!)
            float downIntoWater = smoothstep(-0.004, -0.038, rayDir.y);
            float refrValid = clamp(max(hasGeo, downIntoWater * (1.0 - smoothstep(16.0, 58.0, dist))), 0.0, 1.0);
            float farOceanMix = smoothstep(14.0, 68.0, dist) * (1.0 - nearSplitClear * 0.65);
            float bodyBlend = clamp(mix(1.0, mix(0.10, 0.78, farOceanMix) * (1.0 - hasGeo * 0.55), refrValid), 0.06, 1.0);
            transmittedBody = mix(refractedUnder, waterBody, bodyBlend) + waveSSS;
          }
          // Translucent glassy Fresnel reflection (never an opaque pasted-on metallic sky sheet!)
          float reflMix = clamp(F * mix(0.48, 0.22, nearSplitClear), 0.02, mix(0.68, 0.34, nearSplitClear));
          vec3 surfCol = mix(transmittedBody, skyRefl, reflMix) + sunGleam;

          if (foamDrive > 0.02) {
            float lace1 = texture(uFoamLaceTex, vWorldPos.xz * vec2(0.62, 1.05) + vec2(uTime * 0.022, uTime * 0.032)).r;
            float lace2 = texture(uFoamLaceTex, vWorldPos.xz * vec2(1.48, 2.20) - vec2(uTime * 0.018, -uTime * 0.026)).r;
            float lace = lace1 * 0.55 + lace2 * 0.45;
            float invF = clamp(1.0 - foamDrive * 0.76, 0.0, 1.0);
            float wf = smoothstep(invF, invF + 0.36, lace) * foamDrive * 0.56;
            vec3 foamLit = mix(vec3(0.55, 0.84, 0.88), vec3(1.02, 1.02, 1.00), clamp(0.45 + 0.55 * NdotL, 0.0, 1.0)) * sunVis * uSunIntensity;
            surfCol = mix(surfCol, foamLit, wf);
          }

          float horizFog = smoothstep(145.0, 295.0, dist);
          vec3 horizSky = evalSkyGradient(normalize(vec3(rayDir.x, max(0.001, rayDir.y + 0.002), rayDir.z)), false);
          surfCol = mix(surfCol, horizSky, clamp(horizFog, 0.0, 1.0));

          // Composite is already physically refractive & transparent via tRefract; alpha=1 prevents unrefracted double-vision!
          float alpha = (uHasRefract > 0.5) ? 1.0 : clamp(0.45 + F * 0.55, 0.45, 1.0);
          fragColor = vec4(surfCol, alpha);
          return;
        }

        // =====================================================================
        // PATH B: PHOTOREALISTIC UNDERWATER SURFACE FROM BELOW (PASS 21)
        // =====================================================================
        // Prevent coarse near-camera water-mesh triangles from clipping below the dome-port meniscus in split view
        if (abs(cameraPosition.y - uSurfaceY) < 1.25 && dist < 1.35) discard;
        float hFadeN   = 1.0 - smoothstep(42.0, 120.0, dist);
        float medWN    = 1.0 - smoothstep(26.0, 92.0, dist);
        float fragFftB = 1.0 - smoothstep(58.0, 78.0, dist);
        vec3 wCont     = (fragFftB > 0.01) ? sampleNoaaFftOcean(vWorldPos.xz, medWN) : vec3(0.0, -vGeoNormal.x / 1.52, -vGeoNormal.z / 1.52);

        // Same 48-harmonic capillary wave-spectrum normal map (sculpted liquid waves, zero binary camo cutouts!)
        float uCapFade  = (1.0 - smoothstep(28.0, 105.0, dist)) * hFadeN;
        float uFineFade = (1.0 - smoothstep(6.0, 30.0, dist)) * uCapFade;
        vec2 uCapGrad = vec2(0.0);
        if (uCapFade > 0.015) {
          vec2 p = vWorldPos.xz;
          vec2 n1 = texture(uCapNormalTex, p * 0.095 + vec2( uTime * 0.032,  uTime * 0.024)).rg * 2.0 - 1.0;
          vec2 n2 = texture(uCapNormalTex, p * 0.245 + vec2(-uTime * 0.042,  uTime * 0.034)).rg * 2.0 - 1.0;
          uCapGrad = (n1 * 0.19 + n2 * 0.14) * uCapFade;
          if (uFineFade > 0.015) {
            vec2 n3 = texture(uCapNormalTex, p * 0.560 + vec2( uTime * 0.055, -uTime * 0.048)).rg * 2.0 - 1.0;
            uCapGrad += n3 * 0.09 * uFineFade;
          }
        }

        vec2 totalSlope = wCont.yz * 1.28 * hFadeN + uCapGrad + simN * 1.25;
        vec3 contN   = normalize(vec3(totalSlope.x, -1.0, totalSlope.y));
        vec3 geoN    = -normalize(vGeoNormal);
        if (geoN.y > 0.0) geoN = -geoN;
        vec3 N       = normalize(mix(geoN, contN, 0.84 * fragFftB + 0.16));

        float cosThetaI = max(dot(N, V), 0.0);
        float sin2T_mid = (1.333 * 1.333) * max(0.0, 1.0 - cosThetaI * cosThetaI);

        // Smooth physical Cauchy IOR Fresnel transition (prevents harsh 2-tone posterized camo edges!)
        float F_R = evalUnderwaterFresnel(cosThetaI, 1.329);
        float F_G = evalUnderwaterFresnel(cosThetaI, 1.333);
        float F_B = evalUnderwaterFresnel(cosThetaI, 1.338);
        // Smooth optical anti-aliasing across the 48.6-deg critical angle (eliminates binary camo cutouts!)
        float critSoft = smoothstep(0.76, 1.08, sin2T_mid);
        vec3 F = clamp(mix(vec3(F_R, F_G, F_B), vec3(critSoft), 0.55), vec3(0.02), vec3(1.0));

        vec3 refrR = refract(rayDir, N, 1.329);
        vec3 refrG = refract(rayDir, N, 1.333);
        vec3 refrB = refract(rayDir, N, 1.338);

        // Luminous, high-dynamic-range sunlit Snell's Window overhead with blazing solar core
        vec3 skyRefracted = vec3(0.0);
        if (dot(refrG, refrG) > 0.001) {
          vec3 baseSky = evalCoastalDaySky(refrG, false) * 1.35;
          float dispR = (dot(refrR, refrR) > 0.001) ? evalSkyGradient(refrR, false).r * 1.28 : baseSky.r;
          float dispB = (dot(refrB, refrB) > 0.001) ? evalSkyGradient(refrB, false).b * 1.28 : baseSky.b;
          skyRefracted = vec3(mix(baseSky.r, dispR, 0.35), baseSky.g * 1.03, mix(baseSky.b, dispB, 0.35) * 1.05);
          float sunAlign = max(dot(refrG, uSunDir), 0.0);
          float sunCore  = pow(sunAlign, 28.0) * 1.85 + pow(sunAlign, 6.0) * 0.42;
          skyRefracted += vec3(1.18, 1.15, 0.96) * sunCore * uSunIntensity;
          skyRefracted *= vec3(0.86, 1.02, 1.04);
        }

        // Subtle prismatic critical-angle sheen right along Snell's window edge
        float critBand = smoothstep(0.84, 0.99, sin2T_mid) * smoothstep(1.10, 0.99, sin2T_mid);
        vec3 snellSheen = vec3(0.42, 0.82, 0.88) * critBand * 0.20 * uSunIntensity;

        // True high-contrast DARK LIQUID-MERCURY Total Internal Reflection (TIR) ceiling framing Snell's window!
        float slopeRidge = clamp(length(totalSlope) * 1.45, 0.0, 1.0);
        float sunFace    = pow(max(dot(-N, uSunDir), 0.0), 2.4);
        float waveShade  = clamp(dot(-N, normalize(vec3(0.35, 0.85, -0.4))), 0.0, 1.0);
        vec3 deepMercury   = vec3(0.012, 0.125, 0.205) * (0.55 + 0.55 * waveShade);
        vec3 silverMercury = mix(vec3(0.022, 0.245, 0.335), vec3(0.42, 0.86, 0.92), pow(slopeRidge, 1.55)) * uSunIntensity;
        vec3 reflFallback  = mix(deepMercury, silverMercury, smoothstep(0.12, 0.84, slopeRidge * 0.62 + sunFace * 0.38));
        vec3 reflectedCol  = reflFallback;

        if (uHasRefl > 0.5 && vReflClip.w > 0.001) {
          vec2 projUv = (vReflClip.xy / max(vReflClip.w, 0.0001)) * 0.5 + 0.5;
          vec2 waveWarp = totalSlope * vec2(0.055, 0.072) * (1.0 - smoothstep(22.0, 88.0, dist));
          vec2 reflUv = projUv + waveWarp;

          float edgeX = smoothstep(0.04, 0.18, reflUv.x) * smoothstep(0.96, 0.82, reflUv.x);
          float edgeY = smoothstep(0.04, 0.18, reflUv.y) * smoothstep(0.96, 0.82, reflUv.y);
          float inBounds = edgeX * edgeY;

          float reflLod = mix(0.45, 1.45, pow(1.0 - cosThetaI, 1.05)) + smoothstep(16.0, 56.0, dist) * 0.55;
          vec2 uvC = clamp(reflUv, vec2(0.015), vec2(0.985));
          vec3 planarLiquid = pow(max(textureLod(tUnderwaterRefl, uvC, reflLod).rgb, vec3(0.0)), vec3(1.08)) * vec3(0.42, 0.76, 0.86);

          // Fade planar TIR cleanly near horizon/waterline to prevent vertical projection streaks in split view
          float reflVis = inBounds * smoothstep(0.12, 0.32, rayDir.y) * mix(0.68, 0.35, smoothstep(18.0, 58.0, dist));
          reflectedCol = mix(reflFallback, mix(planarLiquid, silverMercury, slopeRidge * 0.32), reflVis);
        }

        // Crisp liquid-silver specular highlights dancing across the undulating TIR ceiling ridges
        vec3 H = normalize(uSunDir + V);
        float NdotH = max(dot(-N, H), 0.0);
        float rawUnderG = pow(NdotH, 360.0) * 1.15 + pow(NdotH, 56.0) * 0.20;
        vec3 silverGlint = vec3(0.92, 1.00, 1.00) * (rawUnderG / (1.0 + rawUnderG * 0.55)) * uSunIntensity;

        vec3 surfCol = mix(skyRefracted, reflectedCol, F) + snellSheen + silverGlint;

        // Preserve sculpted dark-mercury receding ceiling much further into distance (zero vanishing cyan void!)
        vec3 beerSurf = exp(-uSigma * max(0.0, dist - 2.0) * 0.38);
        vec3 waterVol = getWaterVolumeColor(rayDir);
        float angleFade = smoothstep(0.008, 0.075, rayDir.y);
        float distFade = exp(-max(0.0, dist - 36.0) * 0.011);
        float vis = clamp(angleFade * distFade, 0.0, 1.0);
        vec3 finalUnder = mix(waterVol, surfCol * mix(vec3(1.0), beerSurf, 0.36), vis);
        fragColor = vec4(finalUnder, 1.0);
      }
    `,
  });

  const surfMesh = new THREE.Mesh(surfGeo, surfMat);
  surfMesh.renderOrder = 5;
  surfMesh.frustumCulled = false;
  surfMesh.matrixAutoUpdate = false;
  surfMesh.updateMatrix();
  // surfMesh is rendered in its own surfScene after refractRT capture for true Snell refraction!
  return { group, surfMat, surfMesh };
}
