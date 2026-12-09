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

  const domeGeo = new THREE.SphereGeometry(340, 32, 20);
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
        float airMask = smoothstep(uSurfaceY - 0.05, uSurfaceY + 0.75, vWorldY);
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
        float dy = w0.x * 1.52 * hFade;
        vec2 dHoriz = -w0.yz * 1.08 * hFade;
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
        // PATH A: AIR-FACING TOP SIDE
        // =====================================================================
        if (gl_FrontFacing) {
          float distFade = 1.0 - smoothstep(62.0, 225.0, dist);
          float medWN    = 1.0 - smoothstep(38.0, 138.0, dist);
          vec3 wCont     = sampleNoaaFftOcean(vWorldPos.xz, medWN);
          vec3 contN     = normalize(vec3(-wCont.y * 1.48 * distFade, 1.0, -wCont.z * 1.48 * distFade));
          vec3 geoN      = normalize(vGeoNormal);
          if (geoN.y < 0.0) geoN = -geoN;

          float capFade = (1.0 - smoothstep(14.0, 58.0, dist)) * distFade;
          vec2 capN = vec2(0.0);
          if (capFade > 0.02) {
            vec2 cUv1 = vWorldPos.xz * 1.45 + vec2(uTime * 0.55, uTime * 1.15);
            vec2 cUv2 = vWorldPos.xz * 2.85 + vec2(-uTime * 0.72, uTime * 0.92);
            float c1 = sgNoise2(cUv1) - 0.5;
            float c2 = sgNoise2(cUv2) - 0.5;
            capN = vec2(c1 * 0.14 + c2 * 0.09, c1 * 0.11 - c2 * 0.12) * capFade;
          }
          vec3 N = normalize(mix(geoN, contN, 0.68) + vec3(simN.x * 1.55 + capN.x, 0.0, simN.y * 1.55 + capN.y));

          float NdotV = max(dot(N, V), 0.001);
          float F = evalAirWaterFresnel(NdotV);
          vec3 refrDir = refract(-V, N, 1.0 / 1.333);

          vec3 Nsoft = normalize(mix(vec3(0.0, 1.0, 0.0), N, 0.64));
          vec3 reflDirSoft = reflect(-V, Nsoft);
          reflDirSoft.y = max(reflDirSoft.y, 0.024);
          vec3 skyRefl = evalSkyReflection(reflDirSoft);

          // Linear-calibrated deep sapphire-to-emerald neritic ocean volume (ZERO neon-cyan foreground!)
          float sunUpwell = 0.84 + 0.16 * max(dot(N, uSunDir), 0.0);
          float waveElev  = mix(vWaveH, wCont.x * 1.58 * distFade, 0.60);
          float optDepth  = mix(11.5, 2.4, smoothstep(-0.45, 0.48, waveElev)) / max(0.32, -refrDir.y);
          vec3 beerTrans  = exp(-uSigma * optDepth * 1.18);
          vec3 deepCaribbean  = vec3(0.001, 0.022, 0.072);
          vec3 midTurquoise   = vec3(0.003, 0.098, 0.168);
          vec3 crystalAqua    = vec3(0.010, 0.225, 0.255);
          vec3 waterBody = mix(deepCaribbean, midTurquoise, clamp(beerTrans.g * 1.05, 0.0, 1.0));
          waterBody = mix(waterBody, crystalAqua, clamp(beerTrans.r * 1.25, 0.0, 1.0) * 0.56);
          waterBody *= mix(0.76, 1.16, smoothstep(-0.45, 0.45, waveElev)) * sunUpwell * uSunIntensity;

          // Luminous emerald-jade backlit wave-crest SSS (strictly on sunlit thin crests, keeping troughs deep sapphire!)
          float waveCrest = smoothstep(0.02, 0.58, waveElev);
          float faceSlope = clamp(1.0 - N.y, 0.0, 1.0);
          vec3 sssLightDir = normalize(uSunDir + N * 0.44);
          float backScatter = pow(clamp(dot(V, -sssLightDir), 0.0, 1.0), 2.1);
          float faceTrans   = pow(clamp(dot(N, uSunDir) * 0.5 + 0.5, 0.0, 1.0), 1.5) * (0.40 + 0.60 * (1.0 - NdotV));
          vec3 sssAqua   = vec3(0.006, 0.28, 0.25);
          vec3 sssApex   = vec3(0.030, 0.44, 0.38);
          float sssAmt   = (waveCrest * (0.34 * faceTrans + 1.18 * backScatter) + faceSlope * waveCrest * 0.46) * distFade;
          vec3 waveSSS   = mix(sssAqua, sssApex, pow(waveCrest, 1.7)) * sssAmt * uSunIntensity;
          waterBody += waveSSS;

          // Fresnel-weighted crisp micro-facet sun glitter
          vec3 H = normalize(uSunDir + V);
          float NdotH = max(dot(N, H), 0.0);
          float glitterF = 0.35 + 0.65 * F;
          float specTight = pow(NdotH, 480.0) * 4.4 * (0.35 + 0.65 * distFade);
          float specBroad = pow(NdotH, 48.0) * 0.24;
          vec3 sunGleam = vec3(1.22, 1.15, 0.98) * (specTight + specBroad) * glitterF * uSunIntensity;

          vec3 surfCol = mix(waterBody, skyRefl, clamp(F, 0.02, 0.985)) + sunGleam;

          // Tight, realistic breaking-crest & wake cellular volumetric foam (leaves 80%+ clean glossy ocean!)
          float slopeMag = length(wCont.yz) * distFade;
          float crestBreak = smoothstep(0.38, 0.74, waveElev * 0.78 + slopeMag * 0.62) * (1.0 - smoothstep(32.0, 108.0, dist));
          float foamDrive = max(crestBreak, simWakeFoam * 0.68);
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

          float horizFog = 1.0 - exp(-max(0.0, dist - 90.0) * 0.0078);
          vec3 horizSky = evalSkyGradient(normalize(vec3(rayDir.x, max(0.004, rayDir.y + 0.010), rayDir.z)), false);
          surfCol = mix(surfCol, horizSky, clamp(horizFog, 0.0, 0.99));

          float alpha = clamp(mix(0.76, 1.0, clamp(F * 1.40 + smoothstep(16.0, 56.0, dist), 0.0, 1.0)), 0.76, 1.0);
          fragColor = vec4(surfCol, alpha);
          return;
        }

        // =====================================================================
        // PATH B: UNDERWATER SURFACE FROM BELOW — DEEP LIQUID-MERCURY TIR + RADIANT SNELL WINDOW
        // =====================================================================
        float hFadeN = 1.0 - smoothstep(45.0, 125.0, dist);
        float medWN  = 1.0 - smoothstep(28.0, 96.0, dist);
        vec3 wCont   = sampleNoaaFftOcean(vWorldPos.xz, medWN);
        vec2 totalSlope = wCont.yz * 1.65 * hFadeN + simN * 1.45;
        vec3 contN   = normalize(vec3(totalSlope.x, -1.0, totalSlope.y));
        vec3 geoN    = -normalize(vGeoNormal);
        if (geoN.y > 0.0) geoN = -geoN;
        vec3 N       = normalize(mix(geoN, contN, 0.76));

        float cosThetaI = max(dot(N, V), 0.0);
        float sin2T_mid = (1.333 * 1.333) * max(0.0, 1.0 - cosThetaI * cosThetaI);

        float F_R = evalUnderwaterFresnel(cosThetaI, 1.330);
        float F_G = evalUnderwaterFresnel(cosThetaI, 1.333);
        float F_B = evalUnderwaterFresnel(cosThetaI, 1.336);
        vec3 F = clamp(vec3(F_R, F_G, F_B), vec3(0.02), vec3(1.0));

        vec3 refrR = refract(rayDir, N, 1.330);
        vec3 refrG = refract(rayDir, N, 1.333);
        vec3 refrB = refract(rayDir, N, 1.336);

        vec3 skyRefracted = vec3(0.0);
        if (dot(refrG, refrG) > 0.001) {
          vec3 baseSky = evalCoastalDaySky(refrG, true) * 1.15;
          float dispR = (dot(refrR, refrR) > 0.001) ? evalSkyGradient(refrR, false).r * 1.15 : baseSky.r;
          float dispB = (dot(refrB, refrB) > 0.001) ? evalSkyGradient(refrB, false).b * 1.15 : baseSky.b;
          skyRefracted = vec3(mix(baseSky.r, dispR, 0.34), baseSky.g * 1.02, mix(baseSky.b, dispB, 0.34) * 1.06);
        }
        float criticalRim = smoothstep(0.76, 0.96, sin2T_mid) * smoothstep(1.14, 0.96, sin2T_mid);
        vec3 snellRimGlow = vec3(0.68, 0.96, 1.00) * criticalRim * 0.56 * uSunIntensity;

        // Rich dark glossy liquid-mercury sapphire-teal TIR framing the radiant Snell's window!
        float slopeHighlight = clamp(length(totalSlope) * 0.88, 0.0, 1.0);
        float sunFace = pow(max(dot(-N, uSunDir), 0.0), 3.0);
        vec3 deepMercury = vec3(0.0015, 0.018, 0.042) * uSunIntensity;
        vec3 brightMercury = vec3(0.012, 0.105, 0.165) * uSunIntensity;
        vec3 reflFallback = mix(deepMercury, brightMercury, smoothstep(0.12, 0.82, slopeHighlight * 0.65 + sunFace * 0.55));
        vec3 reflectedCol = reflFallback;

        if (uHasRefl > 0.5 && vReflClip.w > 0.001) {
          vec2 projUv = (vReflClip.xy / max(vReflClip.w, 0.0001)) * 0.5 + 0.5;
          vec2 waveWarp = totalSlope * vec2(0.068, 0.085) * (1.0 - smoothstep(22.0, 88.0, dist));
          vec2 reflUv = projUv + waveWarp;

          float edgeX = smoothstep(0.02, 0.14, reflUv.x) * smoothstep(0.98, 0.86, reflUv.x);
          float edgeY = smoothstep(0.02, 0.14, reflUv.y) * smoothstep(0.98, 0.86, reflUv.y);
          float inBounds = edgeX * edgeY;

          float reflLod = mix(0.75, 1.85, pow(1.0 - cosThetaI, 1.10)) + smoothstep(12.0, 50.0, dist) * 0.85;
          float vSpread = mix(0.006, 0.018, 1.0 - cosThetaI);
          vec2 uvC = clamp(reflUv, vec2(0.010), vec2(0.990));

          vec3 rC = max(textureLod(tUnderwaterRefl, uvC, reflLod).rgb, vec3(0.0));
          vec3 rU = max(textureLod(tUnderwaterRefl, clamp(uvC + vec2(0.0,  vSpread), vec2(0.010), vec2(0.990)), reflLod + 0.35).rgb, vec3(0.0));
          vec3 rD = max(textureLod(tUnderwaterRefl, clamp(uvC + vec2(0.0, -vSpread), vec2(0.010), vec2(0.990)), reflLod + 0.35).rgb, vec3(0.0));
          vec3 planarLiquid = rC * 0.52 + (rU + rD) * 0.24;

          float reflVis = inBounds * mix(0.68, 0.38, smoothstep(10.0, 44.0, dist));
          reflectedCol = mix(reflFallback, planarLiquid * vec3(0.42, 0.62, 0.76), reflVis);
        }

        // Crisp quicksilver specular glints dancing along steep wave ridges from below
        vec3 H = normalize(uSunDir + V);
        float NdotH = max(dot(-N, H), 0.0);
        float glintTight = pow(NdotH, 200.0) * 1.65;
        float glintBroad = pow(NdotH, 32.0) * 0.26;
        vec3 silverGlint = vec3(0.90, 0.99, 1.00) * (glintTight + glintBroad) * uSunIntensity;

        vec3 surfCol = mix(skyRefracted, reflectedCol, F) + snellRimGlow + silverGlint;

        vec3 beerSurf = exp(-uSigma * max(0.0, dist - 2.0) * 0.52);
        vec3 waterVol = getWaterVolumeColor(rayDir);
        float angleFade = smoothstep(0.012, 0.14, rayDir.y);
        float distFade = exp(-max(0.0, dist - 24.0) * 0.016);
        float vis = clamp(angleFade * distFade, 0.0, 1.0);
        vec3 finalUnder = mix(waterVol, surfCol * mix(vec3(1.0), beerSurf, 0.50) + waterVol * (1.0 - beerSurf) * 0.22, vis);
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
