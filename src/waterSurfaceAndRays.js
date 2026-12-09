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

export function createWaterSurfaceAndRays(fftOcean, underwaterReflTex = null, isMobileDev = false, waterSimTex = null, simBounds = new THREE.Vector4(0, -4, 1/56, 1/56)) {
  const group = new THREE.Group();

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
    const x = Math.sign(nx) * Math.pow(Math.abs(nx), 2.05) * (OCEAN_SIZE * 0.5);
    const z = Math.sign(nz) * Math.pow(Math.abs(nz), 2.05) * (OCEAN_SIZE * 0.5) - 14.0;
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
    },
    vertexShader: /* glsl */ `
      uniform float uCurrentStr;
      uniform float uSurfaceY;
      uniform mat4 uReflMatrix;
      uniform sampler2D uWaterSim;
      uniform vec4 uSimBounds;
      uniform float uHasSim;
      ${FFT_OCEAN_GLSL}

      out vec3 vWorldPos;
      out vec3 vGeoNormal;
      out vec4 vReflClip;
      out float vWaveH;
      out vec2 vSimUv;

      void main() {
        vec3 p = position;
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

      in vec3 vWorldPos;
      in vec3 vGeoNormal;
      in vec4 vReflClip;
      in float vWaveH;
      in vec2 vSimUv;
      out vec4 fragColor;

      float evalAirWaterFresnel(float cosThetaI) {
        float n1 = 1.0, n2 = 1.333;
        float ci = clamp(cosThetaI, 0.0, 1.0);
        float sin2T = (n1 / n2) * (n1 / n2) * max(0.0, 1.0 - ci * ci);
        float ct = sqrt(max(0.0, 1.0 - sin2T));
        float rs = (n1 * ci - n2 * ct) / max(n1 * ci + n2 * ct, 1e-5);
        float rp = (n1 * ct - n2 * ci) / max(n1 * ct + n2 * ci, 1e-5);
        return clamp(0.5 * (rs * rs + rp * rp), 0.02, 1.0);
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
          float distFade = 1.0 - smoothstep(64.0, 235.0, dist);
          float medWN    = 1.0 - smoothstep(42.0, 148.0, dist);
          vec3 wCont     = sampleNoaaFftOcean(vWorldPos.xz, medWN);
          vec3 contN     = normalize(vec3(-wCont.y * 1.54 * distFade, 1.0, -wCont.z * 1.54 * distFade));
          vec3 geoN      = normalize(vGeoNormal);
          if (geoN.y < 0.0) geoN = -geoN;

          // Pure mathematical 6-harmonic dispersive wind-capillary ripples warped by real FFT swell elevation
          // Eliminates parallel banding AND waxiness with ZERO normal-map textures!
          float capFade = (1.0 - smoothstep(18.0, 76.0, dist)) * distFade;
          float fineFade = (1.0 - smoothstep(5.0, 26.0, dist)) * capFade;
          vec2 capGrad = vec2(0.0);
          if (capFade > 0.015) {
            vec2 p = vWorldPos.xz;
            float swellWarp = wCont.x * 2.15;
            // Short wind-chop harmonics with wide directional spread & FFT swell phase modulation
            vec2 k1 = vec2( 0.85,  2.35); float ph1 = dot(k1, p) + swellWarp - uTime * 4.88;
            vec2 k2 = vec2(-2.60,  2.05); float ph2 = dot(k2, p) - swellWarp * 0.8 - uTime * 5.75;
            vec2 k3 = vec2( 3.90, -1.75); float ph3 = dot(k3, p) + swellWarp * 0.7 - uTime * 6.52;
            vec2 k4 = vec2(-1.45, -4.40); float ph4 = dot(k4, p) - swellWarp * 0.9 - uTime * 6.75;
            capGrad  = k1 * (cos(ph1) * 0.022) + k2 * (cos(ph2) * 0.019)
                     + k3 * (cos(ph3) * 0.014) + k4 * (cos(ph4) * 0.012);
            capGrad *= capFade;
            if (fineFade > 0.015) {
              // Crisp surface-tension capillary wavelets (wavelengths ~0.28m - 0.58m, zero normal maps)
              vec2 k5 = vec2( 7.20,  6.40); float ph5 = dot(k5, p) + swellWarp * 1.4 - uTime * 10.2;
              vec2 k6 = vec2(-8.80,  5.90); float ph6 = dot(k6, p) - swellWarp * 1.2 - uTime * 10.8;
              vec2 k7 = vec2( 4.10,-10.60); float ph7 = dot(k7, p) + swellWarp * 1.1 - uTime * 11.4;
              capGrad += (k5 * (cos(ph5) * 0.0095) + k6 * (cos(ph6) * 0.0078) + k7 * (cos(ph7) * 0.0046)) * fineFade;
            }
          }
          // Decouple macro NOAA FFT swell normal (for deep volume & backlit SSS) from capillary surface normal (for Fresnel & GGX glitter)!
          vec3 macroN = normalize(mix(geoN, contN, 0.78) + vec3(simN.x * 1.55, 0.0, simN.y * 1.55));
          vec3 N = normalize(macroN + vec3(-capGrad.x, 0.0, -capGrad.y));

          float NdotV = max(dot(N, V), 0.001);
          float macroNdotV = max(dot(macroN, V), 0.001);
          float F = evalAirWaterFresnel(NdotV);
          vec3 refrDir = refract(-V, macroN, 1.0 / 1.333);

          // Crisp Fresnel sky reflection using capillary-detailed surface normal
          vec3 Nsoft = normalize(mix(vec3(0.0, 1.0, 0.0), N, 0.80));
          vec3 reflDirSoft = reflect(-V, Nsoft);
          reflDirSoft.y = max(reflDirSoft.y, 0.018);
          vec3 skyRefl = evalSkyReflection(reflDirSoft);

          // Subtle drifting cloud shadow projection onto the Caribbean ocean surface
          vec2 cloudShadowUv = (vWorldPos.xz + uSunDir.xz * (85.0 / max(0.25, uSunDir.y))) * 0.0085 + vec2(uTime * 0.006, -uTime * 0.003);
          float cloudCover = smoothstep(0.50, 0.82, sgNoise2(cloudShadowUv));
          float sunVis = mix(1.0, 0.68, cloudCover * 0.55);

          // Physical Jerlov Type I Caribbean radiative transfer (LINEAR-CALIBRATED, ZERO fake albedo paint!)
          vec3 sigmaA = vec3(0.42, 0.048, 0.034);
          vec3 sigmaS = vec3(0.005, 0.098, 0.112);
          vec3 sigmaT = sigmaA + sigmaS;

          // Analytic seabed column depth along the Snell-refracted macro ray (ZERO capillary grid artifacts!)
          float waveElev = mix(vWaveH, wCont.x * 1.58 * distFade, 0.65);
          vec2 bedXZ = vWorldPos.xz + refrDir.xz * (9.5 / max(0.32, -refrDir.y));
          float cxB = sin(bedXZ.y * 0.055 + 0.35) * 0.75 + cos(bedXZ.y * 0.028) * 0.25;
          float corridorDist = abs(bedXZ.x - cxB);
          float bedY = smoothstep(2.6, 12.0, corridorDist) * 0.85
                     + sin(bedXZ.x * 0.14 + bedXZ.y * 0.11) * 0.15
                     + smoothstep(-16.0, -52.0, bedXZ.y) * 0.65;
          float waterColDepth = max(1.8, (uSurfaceY + waveElev) - bedY);
          // Caribbean shelf-to-open-ocean bathymetry: luminous turquoise over reef, rich cobalt-sapphire in deeper outer swells
          float shelfDrop = smoothstep(14.0, 72.0, length(vWorldPos.xz - vec2(0.0, -6.0))) * 16.5;
          float deepOpenBias = smoothstep(24.0, 165.0, dist) * 14.0 + shelfDrop;
          float troughDepth = mix(8.8, 0.0, smoothstep(-0.46, 0.42, waveElev));
          float optPath = (waterColDepth + deepOpenBias + troughDepth) / max(0.30, -refrDir.y);

          // Analytical single-scattering volume integral calibrated in linear HDR space:
          vec3 singleScatterAlbedo = sigmaS / sigmaT;
          vec3 volDepthFactor = vec3(1.0) - exp(-sigmaT * optPath * 0.45);
          float slopeShade = 0.50 + 0.50 * max(dot(macroN, uSunDir), 0.0);
          vec3 downwellIrrad = vec3(0.78, 1.18, 1.20) * slopeShade * sunVis * uSunIntensity;
          vec3 depthAtten = exp(-sigmaA * (troughDepth * 0.86 + deepOpenBias * 0.12));
          // Deep outer swells shift gently toward richer Caribbean cobalt-sapphire
          vec3 deepBlueShift = mix(vec3(1.0), vec3(0.78, 0.88, 1.12), smoothstep(18.0, 115.0, dist) * 0.65);
          float troughContrast = mix(0.54, 1.20, smoothstep(-0.42, 0.38, waveElev));
          vec3 waterBody = singleScatterAlbedo * volDepthFactor * downwellIrrad * depthAtten * deepBlueShift * troughContrast * 0.34;

          // Sunlit carbonate sand bounce + subtle refracted caustic shimmer over shallow reef corridor
          float shallowMask = (1.0 - smoothstep(12.0, 56.0, dist)) * (1.0 - smoothstep(4.0, 22.0, corridorDist));
          float bedCaustic = (shallowMask > 0.02) ? sampleOrganicCaustics(vec3(bedXZ.x, bedY, bedXZ.y), uTime) * 0.45 : 0.0;
          vec3 sandBounce = vec3(0.40, 0.56, 0.50) * (1.0 + bedCaustic) * exp(-sigmaT * optPath * 0.48) * shallowMask * sunVis * uSunIntensity;
          waterBody += sandBounce * 0.28;

          // RADIANT BACKLIT WAVE-FACE SUBSURFACE SCATTERING (SSS) — PURELY MACRO-SWELL DRIVEN!
          // Luminous emerald-aqua translucency hugging thin upper crests against deep sapphire-teal troughs
          float waveCrest = smoothstep(-0.04, 0.38, waveElev);
          float upperLip  = smoothstep(0.11, 0.46, waveElev);
          float faceSteep = smoothstep(0.035, 0.28, length(macroN.xz));
          float thinWall  = clamp(waveCrest * (0.48 + 0.88 * faceSteep), 0.0, 1.0);
          vec3 internalSun = normalize(vec3(uSunDir.x, uSunDir.y * 0.34, uSunDir.z) + macroN * 0.54);
          float cosBack = clamp(dot(V, -internalSun), 0.0, 1.0);
          float hgBack = pow(cosBack, 1.65) * 1.65 + pow(cosBack, 4.2) * 1.95;
          float grazingWall = pow(1.0 - macroNdotV, 1.22) * faceSteep * (0.48 + 0.52 * clamp(dot(macroN, uSunDir) * 0.5 + 0.5, 0.0, 1.0));
          vec3 sssTurquoise = exp(-sigmaA * 1.10) * vec3(0.015, 0.82, 0.72);
          vec3 sssAquaCore  = exp(-sigmaA * 0.46) * vec3(0.08, 1.38, 1.14);
          float sssEnergy = (thinWall * (hgBack * 0.96 + grazingWall * 0.64) + upperLip * hgBack * 0.54) * distFade * sunVis * uSunIntensity;
          vec3 waveSSS = mix(sssTurquoise, sssAquaCore, clamp(pow(waveCrest, 1.30) + upperLip * 0.38, 0.0, 1.0)) * sssEnergy * 0.92;
          waterBody += waveSSS;

          // Clean GGX microfacet sun glitter (distance-adaptive roughness -> crisp sparkling liquid facets!)
          vec3 H = normalize(uSunDir + V);
          float NdotH = max(dot(N, H), 0.0);
          float rough = mix(0.016, 0.088, smoothstep(8.0, 165.0, dist));
          float a2 = rough * rough;
          float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
          float ggxNdf = a2 / max(3.14159265 * denom * denom, 1e-4);
          float specGlint = min(ggxNdf * 0.052, 14.0) * (0.36 + 0.64 * F);
          float pinSparkle = pow(NdotH, 420.0) * 1.85 * (1.0 - smoothstep(35.0, 150.0, dist));
          float specHalo  = pow(NdotH, 120.0) * 0.08 * F;
          vec3 sunGleam = vec3(1.35, 1.25, 1.06) * (specGlint + pinSparkle + specHalo) * sunVis * uSunIntensity;

          vec3 surfCol = mix(waterBody, skyRefl, clamp(F, 0.02, 0.985)) + sunGleam;

          // Clean water: restrained breaking-crest & wake volumetric foam (90%+ clean glossy Caribbean ocean!)
          float slopeMag = length(wCont.yz) * distFade;
          float crestBreak = smoothstep(0.52, 0.84, waveElev * 0.72 + slopeMag * 0.74) * (1.0 - smoothstep(28.0, 96.0, dist));
          float foamDrive = max(crestBreak, simWakeFoam * 0.62);
          if (foamDrive > 0.02) {
            vec2 parallaxDir = (V.xz / max(0.36, V.y)) * 0.26;
            vec2 sunOffXZ = normalize(uSunDir.xz + vec2(0.01, -0.01)) * 0.14;
            vec2 driftFlow = vec2(uTime * 0.18, uTime * 0.42);

            vec3 volFoamCol = vec3(0.0);
            float volAlpha = 0.0;

            const int FOAM_SLICES = ${isMobileDev ? 3 : 4};
            const float FOAM_STEP = ${isMobileDev ? '0.42' : '0.30'};
            for (int k = 0; k < FOAM_SLICES; k++) {
              float hSlice = 1.0 - float(k) * FOAM_STEP;
              vec2 pXZ = vWorldPos.xz + parallaxDir * (hSlice - 0.35);

              float nMacro  = sgNoise2(pXZ * 1.75 + driftFlow + vec2(hSlice * 0.6, -hSlice * 0.4));
              float nCell1  = 1.0 - abs(sgNoise2(pXZ * 4.80 - driftFlow * 0.85 + vec2(-hSlice * 0.9, hSlice * 0.7)) * 2.0 - 1.0);
              float nCell2  = 1.0 - abs(sgNoise2(pXZ * 11.4 + driftFlow * 1.15 + vec2(hSlice * 1.3, hSlice * 1.1)) * 2.0 - 1.0);
              float laceWeb = pow(nCell1, 1.55) * 0.62 + pow(nCell2, 1.90) * 0.38;
              float fField  = mix(nMacro * 0.55 + laceWeb * 0.45, laceWeb * 0.72 + nMacro * 0.28, hSlice);

              float thresh = mix(0.36, 0.56, hSlice);
              float sliceDens = smoothstep(thresh, thresh + 0.18, fField * (0.62 + 0.60 * foamDrive)) * foamDrive;

              if (sliceDens > 0.01) {
                float nSun = sgNoise2((pXZ + sunOffXZ) * 1.75 + driftFlow + vec2(hSlice * 0.6, -hSlice * 0.4));
                float sunDiff = clamp(0.56 + (nMacro - nSun) * 3.0, 0.0, 1.0);
                float litFac = clamp(hSlice * 0.60 + sunDiff * 0.48 + pow(nCell2, 2.0) * 0.14, 0.0, 1.0);

                vec3 subBubbleCol = vec3(0.06, 0.62, 0.68);
                vec3 foamShadow   = vec3(0.46, 0.78, 0.84);
                vec3 foamCrown    = vec3(1.02, 1.02, 1.00);
                vec3 sCol = mix(subBubbleCol, foamShadow, smoothstep(0.06, 0.50, hSlice));
                sCol = mix(sCol, foamCrown, smoothstep(0.30, 0.88, litFac));
                sCol += vec3(0.14, 0.13, 0.09) * pow(max(dot(-V, uSunDir), 0.0), 3.0) * hSlice;
                sCol *= uSunIntensity;

                float sAlpha = clamp(sliceDens * mix(0.54, 0.78, hSlice), 0.0, 0.90);
                volFoamCol += (1.0 - volAlpha) * sCol * sAlpha;
                volAlpha   += (1.0 - volAlpha) * sAlpha;
                if (volAlpha > 0.95) break;
              }
            }
            surfCol = surfCol * (1.0 - volAlpha) + volFoamCol;
          }

          float horizFog = max(1.0 - exp(-max(0.0, dist - 82.0) * 0.0088), smoothstep(195.0, 315.0, dist));
          vec3 horizSky = evalSkyGradient(normalize(vec3(rayDir.x, max(0.001, rayDir.y + 0.003), rayDir.z)), false);
          surfCol = mix(surfCol, horizSky, clamp(horizFog, 0.0, 1.0));

          // Physical transparency: crystal-clear look into sunlit corridor below at steep view angles, opaque at grazing Fresnel & distance
          float bedVis = exp(-sigmaT.g * waterColDepth * 0.38) * (1.0 - F);
          float alpha = clamp(mix(1.0 - bedVis * 0.48, 1.0, clamp(F * 1.28 + smoothstep(14.0, 46.0, dist), 0.0, 1.0)), 0.62, 1.0);
          fragColor = vec4(surfCol, alpha);
          return;
        }

        // =====================================================================
        // PATH B: UNDERWATER SURFACE FROM BELOW — CRISP CAPILLARY SNELL'S WINDOW
        // + PRISMATIC CHROMATIC DISPERSION + RIPPLING LIQUID-MERCURY TIR
        // =====================================================================
        float hFadeN = 1.0 - smoothstep(42.0, 120.0, dist);
        float medWN  = 1.0 - smoothstep(26.0, 92.0, dist);
        vec3 wCont   = sampleNoaaFftOcean(vWorldPos.xz, medWN);

        // High-frequency analytic capillary ripples on underside -> crisp faceted Snell window & liquid-mercury ripples!
        float uCapFade = (1.0 - smoothstep(14.0, 58.0, dist)) * hFadeN;
        vec2 uCapGrad = vec2(0.0);
        if (uCapFade > 0.015) {
          vec2 p = vWorldPos.xz;
          float sw = wCont.x * 2.1;
          vec2 k1 = vec2( 1.45,  2.85); float ph1 = dot(k1, p) + sw - uTime * 4.9;
          vec2 k2 = vec2(-3.10,  2.40); float ph2 = dot(k2, p) - sw * 0.8 - uTime * 5.8;
          vec2 k3 = vec2( 4.80, -2.35); float ph3 = dot(k3, p) + sw * 0.7 - uTime * 6.9;
          vec2 k4 = vec2(-2.15, -5.20); float ph4 = dot(k4, p) - sw * 0.9 - uTime * 7.6;
          vec2 k5 = vec2( 7.60,  6.20); float ph5 = dot(k5, p) + sw * 1.2 - uTime * 10.4;
          uCapGrad = (k1 * (cos(ph1) * 0.042) + k2 * (cos(ph2) * 0.036)
                    + k3 * (cos(ph3) * 0.026) + k4 * (cos(ph4) * 0.020)
                    + k5 * (cos(ph5) * 0.011)) * uCapFade;
        }

        vec2 totalSlope = wCont.yz * 1.85 * hFadeN + uCapGrad + simN * 1.45;
        vec3 contN   = normalize(vec3(totalSlope.x, -1.0, totalSlope.y));
        vec3 geoN    = -normalize(vGeoNormal);
        if (geoN.y > 0.0) geoN = -geoN;
        vec3 N       = normalize(mix(geoN, contN, 0.86));

        float cosThetaI = max(dot(N, V), 0.0);
        float sin2T_mid = (1.333 * 1.333) * max(0.0, 1.0 - cosThetaI * cosThetaI);

        // True dispersive Cauchy IOR per wavelength -> prismatic Snell critical edge!
        float F_R = evalUnderwaterFresnel(cosThetaI, 1.326);
        float F_G = evalUnderwaterFresnel(cosThetaI, 1.333);
        float F_B = evalUnderwaterFresnel(cosThetaI, 1.342);
        vec3 F = clamp(vec3(F_R, F_G, F_B), vec3(0.02), vec3(1.0));

        vec3 refrR = refract(rayDir, N, 1.326);
        vec3 refrG = refract(rayDir, N, 1.333);
        vec3 refrB = refract(rayDir, N, 1.342);

        vec3 skyRefracted = vec3(0.0);
        if (dot(refrG, refrG) > 0.001) {
          vec3 baseSky = evalCoastalDaySky(refrG, true) * 1.48;
          float dispR = (dot(refrR, refrR) > 0.001) ? evalCoastalDaySky(refrR, true).r * 1.52 : baseSky.r;
          float dispB = (dot(refrB, refrB) > 0.001) ? evalCoastalDaySky(refrB, true).b * 1.52 : baseSky.b;
          skyRefracted = vec3(mix(baseSky.r, dispR, 0.58), baseSky.g * 1.06, mix(baseSky.b, dispB, 0.58) * 1.12);
          // Radiant sunlit burst right through Snell's window toward the refracted sun!
          float sunBurst = pow(max(dot(refrG, uSunDir), 0.0), 18.0) * 1.85 + pow(max(dot(refrG, uSunDir), 0.0), 4.0) * 0.48;
          skyRefracted += vec3(1.15, 1.22, 1.08) * sunBurst * uSunIntensity;
        }
        // Crisp prismatic chromatic rim along the 48.6-degree Snell critical ring
        float rimOuter = smoothstep(0.86, 0.98, sin2T_mid) * smoothstep(1.09, 0.99, sin2T_mid);
        float rimInner = smoothstep(0.78, 0.94, sin2T_mid) * smoothstep(1.02, 0.94, sin2T_mid);
        vec3 snellRimGlow = (vec3(0.95, 0.88, 0.62) * rimOuter * 0.34 + vec3(0.55, 0.98, 1.00) * rimInner * 0.48) * uSunIntensity;

        // Rippling Caribbean liquid-mercury TIR ceiling framing Snell's window (unified, zero split layer!)
        float slopeRidge = clamp(length(totalSlope) * 1.35, 0.0, 1.0);
        float sunFace = pow(max(dot(-N, uSunDir), 0.0), 2.4);
        vec3 reflDirUnder = reflect(rayDir, N);
        vec3 deepVolRefl = getWaterVolumeColor(vec3(reflDirUnder.x, min(-0.08, reflDirUnder.y), reflDirUnder.z));
        vec3 deepMercury   = deepVolRefl * vec3(0.28, 0.56, 0.74);
        vec3 brightMercury = mix(vec3(0.07, 0.38, 0.52), vec3(0.68, 0.96, 1.00), pow(slopeRidge, 1.85)) * uSunIntensity;
        vec3 reflFallback  = mix(deepMercury, brightMercury, smoothstep(0.22, 0.86, slopeRidge * 0.68 + sunFace * 0.42));
        vec3 reflectedCol  = reflFallback;

        if (uHasRefl > 0.5 && vReflClip.w > 0.001) {
          vec2 projUv = (vReflClip.xy / max(vReflClip.w, 0.0001)) * 0.5 + 0.5;
          vec2 waveWarp = totalSlope * vec2(0.082, 0.105) * (1.0 - smoothstep(20.0, 82.0, dist));
          vec2 reflUv = projUv + waveWarp;

          float edgeX = smoothstep(0.02, 0.14, reflUv.x) * smoothstep(0.98, 0.86, reflUv.x);
          float edgeY = smoothstep(0.02, 0.14, reflUv.y) * smoothstep(0.98, 0.86, reflUv.y);
          float inBounds = edgeX * edgeY;

          float reflLod = mix(0.45, 1.35, pow(1.0 - cosThetaI, 1.15)) + smoothstep(14.0, 52.0, dist) * 0.65;
          vec2 uvC = clamp(reflUv, vec2(0.010), vec2(0.990));
          vec3 planarLiquid = max(textureLod(tUnderwaterRefl, uvC, reflLod).rgb, vec3(0.0));

          float reflVis = inBounds * mix(0.56, 0.28, smoothstep(12.0, 44.0, dist));
          reflectedCol = mix(reflFallback, mix(planarLiquid, brightMercury, slopeRidge * 0.35), reflVis);
        }

        // Crisp quicksilver specular glints dancing along rippling wave ridges from below
        vec3 H = normalize(uSunDir + V);
        float NdotH = max(dot(-N, H), 0.0);
        float glintTight = pow(NdotH, 220.0) * 2.25;
        float glintBroad = pow(NdotH, 36.0) * 0.34;
        vec3 silverGlint = vec3(0.94, 1.00, 1.00) * (glintTight + glintBroad) * uSunIntensity;

        vec3 surfCol = mix(skyRefracted, reflectedCol, F) + snellRimGlow + silverGlint;

        vec3 beerSurf = exp(-uSigma * max(0.0, dist - 2.0) * 0.42);
        vec3 waterVol = getWaterVolumeColor(rayDir);
        float angleFade = smoothstep(0.010, 0.11, rayDir.y);
        float distFade = exp(-max(0.0, dist - 28.0) * 0.015);
        float vis = clamp(angleFade * distFade, 0.0, 1.0);
        vec3 finalUnder = mix(waterVol, surfCol * mix(vec3(1.0), beerSurf, 0.42) + waterVol * (1.0 - beerSurf) * 0.24, vis);
        fragColor = vec4(finalUnder, 1.0);
      }
    `,
  });

  const surfMesh = new THREE.Mesh(surfGeo, surfMat);
  surfMesh.renderOrder = 5;
  surfMesh.frustumCulled = false;
  surfMesh.matrixAutoUpdate = false;
  surfMesh.updateMatrix();
  group.add(surfMesh);

  return { group, surfMat, surfMesh };
}
