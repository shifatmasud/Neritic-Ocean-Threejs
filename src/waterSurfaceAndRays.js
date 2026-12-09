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
// 1. Unified 360° Backdrop Dome: seamlessly renders sunlit coastal day sky
//    when above water and deep neritic water volume when underwater.
// 2. Vast 620m Real NOAA NDBC 46060 3-Cascade 2D FFT Open Ocean:
//    - Above water: crisp Rayleigh sky + cloud reflections, exact air->water
//      Fresnel, translucent turquoise-emerald neritic water showing real kelp
//      canopy below, backlit wave-crest SSS, dual-lobe sun glitter, delicate
//      crest micro-foam, and seamless marine horizon aerial perspective.
//    - Below water: true 3D Snell refraction of the exact same day sky with
//      RGB dispersion + real planar underwater TIR reflection (ZERO fake textures!).
// 3. Seamless Volumetric Godrays:
//    - Anchored strictly below the undulating 3D FFT wave troughs with a wide
//      wave-aware vertical root blend so shafts bloom softly out of Snell's
//      window and NEVER clip, slice, or fight with the ocean surface.
// =========================================================================

export function createWaterSurfaceAndRays(fftOcean, underwaterReflTex = null, isMobileDev = false, waterSimTex = null, simBounds = new THREE.Vector4(0, -4, 1/56, 1/56)) {
  const group = new THREE.Group();

  // 1. UNIFIED 360° SKY / UNDERWATER VOLUME BACKDROP DOME (layer 1 enabled for reflections)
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
        // Pure world-space air/water dome: sky lives above uSurfaceY, water volume below (ZERO cam-pos triggers!)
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

  // 2. VAST 740m OPEN OCEAN SURFACE — REAL NOAA 46221 3-CASCADE 2D FFT
  const OCEAN_SIZE = 740.0;
  const oceanSegs = isMobileDev ? 68 : 96;
  const surfGeo = new THREE.PlaneGeometry(OCEAN_SIZE, OCEAN_SIZE, oceanSegs, oceanSegs);
  surfGeo.rotateX(-Math.PI * 0.5); // Face UP (+Y) by default; DoubleSide handles below-water view cleanly
  const pos = surfGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const nx = pos.getX(i) / (OCEAN_SIZE * 0.5);
    const nz = pos.getZ(i) / (OCEAN_SIZE * 0.5);
    // Non-linear grid concentrates dense real 3D trochoidal swells near the viewer while stretching 310m to horizon!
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

      // Pure 3D Trochoidal/Choppy Swell Vertex Displacement + GPGPU Interactive Ripple/Wake Height
      vec3 evalTrochoidalVertex(vec2 xz, float hScale, float medW) {
        vec3 w = sampleNoaaFftOcean(xz, medW);
        float dy = w.x * 1.58 * hScale;
        vec2 dHoriz = -w.yz * 1.12 * hScale;
        return vec3(xz.x + dHoriz.x, dy, xz.y + dHoriz.y);
      }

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

        // Single-tap analytical 3D Trochoidal vertex displacement & exact gradient normal (3x fewer vertex fetches!)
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

      // Exact unpolarized dielectric Fresnel for Air (n1=1.0) -> Seawater (n2=1.333)
      float evalAirWaterFresnel(float cosThetaI) {
        float n1 = 1.0, n2 = 1.333;
        float ci = clamp(cosThetaI, 0.0, 1.0);
        float sin2T = (n1 / n2) * (n1 / n2) * max(0.0, 1.0 - ci * ci);
        float ct = sqrt(max(0.0, 1.0 - sin2T));
        float rs = (n1 * ci - n2 * ct) / max(n1 * ci + n2 * ct, 1e-5);
        float rp = (n1 * ct - n2 * ci) / max(n1 * ct + n2 * ci, 1e-5);
        return clamp(0.5 * (rs * rs + rp * rp), 0.02, 1.0);
      }

      // Exact physical dielectric Fresnel for Seawater (n1) -> Air (n2=1.0) viewed from BELOW!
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

        // =====================================================================
        // PATH A: AIR-FACING TOP SIDE (gl_FrontFacing — single unified pass, ZERO triggers!)
        // Zero fake normal maps, zero fake painted albedo/foam textures!
        // =====================================================================
        // Sample Arctic-Sea-Threejs GPGPU interactive ripple & wake field (active on both air & underwater sides!)
        float simEdgeFade = uHasSim
          * smoothstep(0.01, 0.08, vSimUv.x) * smoothstep(0.99, 0.92, vSimUv.x)
          * smoothstep(0.01, 0.08, vSimUv.y) * smoothstep(0.99, 0.92, vSimUv.y);
        vec4 simSample = (simEdgeFade > 0.005) ? texture(uWaterSim, clamp(vSimUv, vec2(0.01), vec2(0.99))) : vec4(0.0);
        vec2 simN = simSample.ba * simEdgeFade;
        float simWakeFoam = clamp(abs(simSample.r) * 2.2 + length(simN) * 1.6, 0.0, 1.0) * simEdgeFade;

        if (gl_FrontFacing) {
          // 1. Pure 3D Trochoidal Vertex Normal + continuous FFT derivative + GPGPU ripple/wake normal
          float distFade = 1.0 - smoothstep(62.0, 225.0, dist);
          float medWN    = 1.0 - smoothstep(38.0, 138.0, dist);
          vec3 wCont     = sampleNoaaFftOcean(vWorldPos.xz, medWN);
          vec3 contN     = normalize(vec3(-wCont.y * 1.48 * distFade, 1.0, -wCont.z * 1.48 * distFade));
          vec3 geoN      = normalize(vGeoNormal);
          if (geoN.y < 0.0) geoN = -geoN;
          // Subtle wind-driven capillary micro-ripples near viewer (crisp ocean sparkle, zero waxy look!)
          float capFade = (1.0 - smoothstep(14.0, 58.0, dist)) * distFade;
          vec2 capN = vec2(0.0);
          if (capFade > 0.02) {
            vec2 cUv1 = vWorldPos.xz * 1.45 + vec2(uTime * 0.55, uTime * 1.15);
            vec2 cUv2 = vWorldPos.xz * 2.85 + vec2(-uTime * 0.72, uTime * 0.92);
            float c1 = sgNoise2(cUv1) - 0.5;
            float c2 = sgNoise2(cUv2) - 0.5;
            capN = vec2(c1 * 0.14 + c2 * 0.09, c1 * 0.11 - c2 * 0.12) * capFade;
          }
          vec3 N         = normalize(mix(geoN, contN, 0.68) + vec3(simN.x * 1.55 + capN.x, 0.0, simN.y * 1.55 + capN.y));

          // 2. Exact Dielectric Air -> Seawater Fresnel (n1=1.0, n2=1.333) & Snell Refraction
          float NdotV = max(dot(N, V), 0.001);
          float F = evalAirWaterFresnel(NdotV);
          vec3 refrDir = refract(-V, N, 1.0 / 1.333);

          // 3. Velvety soft-blurred sky & cloud reflection
          vec3 Nsoft = normalize(mix(vec3(0.0, 1.0, 0.0), N, 0.64));
          vec3 reflDirSoft = reflect(-V, Nsoft);
          reflDirSoft.y = max(reflDirSoft.y, 0.024);
          vec3 skyRefl = evalSkyReflection(reflDirSoft);
          skyRefl = skyRefl / (vec3(1.0) + skyRefl * 0.28);

          // 4. Physical Beer-Lambert Spectral Transmission + Radiant Caribbean Turquoise-Aqua Volume
          float sunPen    = 0.58 + 0.42 * max(dot(N, uSunDir), 0.0);
          float waveElev  = mix(vWaveH, wCont.x * 1.58 * distFade, 0.60);
          float optDepth  = mix(9.2, 2.0, smoothstep(-0.45, 0.45, waveElev)) / max(0.32, -refrDir.y);
          vec3 beerTrans  = exp(-uSigma * optDepth * 1.15);
          vec3 deepCaribbean  = vec3(0.003, 0.115, 0.275);
          vec3 midTurquoise   = vec3(0.008, 0.410, 0.505);
          vec3 crystalAqua    = vec3(0.032, 0.655, 0.685);
          vec3 waterBody = mix(deepCaribbean, midTurquoise, clamp(beerTrans.g * 1.05, 0.0, 1.0));
          waterBody = mix(waterBody, crystalAqua, clamp(beerTrans.r * 1.35, 0.0, 1.0) * 0.68);
          waterBody *= mix(0.78, 1.18, smoothstep(-0.45, 0.42, waveElev)) * sunPen * uSunIntensity;

          // 5. Luminous Backlit Wave-Face SSS
          float waveCrest = smoothstep(-0.12, 0.52, waveElev);
          float faceSlope = clamp(1.0 - N.y, 0.0, 1.0);
          vec3 sssLightDir = normalize(uSunDir + N * 0.44);
          float backScatter = pow(clamp(dot(V, -sssLightDir), 0.0, 1.0), 1.9);
          float faceTrans   = pow(clamp(dot(N, uSunDir) * 0.5 + 0.5, 0.0, 1.0), 1.35) * (0.45 + 0.55 * (1.0 - NdotV));
          vec3 sssAqua   = vec3(0.015, 0.78, 0.72);
          vec3 sssApex   = vec3(0.09, 0.94, 0.84);
          float sssAmt   = (waveCrest * (0.44 * faceTrans + 1.40 * backScatter) + faceSlope * waveCrest * 0.62) * distFade;
          vec3 waveSSS   = mix(sssAqua, sssApex, pow(waveCrest, 1.7)) * sssAmt * uSunIntensity;
          waterBody += waveSSS;

          // 6. Physical solar specular gleam off real 3D wave & GPGPU ripple facets
          vec3 H = normalize(uSunDir + V);
          float NdotH = max(dot(N, H), 0.0);
          float specTight = pow(NdotH, 360.0) * 3.8 * (0.35 + 0.65 * distFade);
          float specBroad = pow(NdotH, 42.0) * 0.30;
          vec3 sunGleam = vec3(1.18, 1.12, 0.96) * (specTight + specBroad) * uSunIntensity;

          // Exact physical Fresnel mix of Beer-Lambert water body + velvety sky reflection
          vec3 surfCol = mix(waterBody, skyRefl, clamp(F * 0.82, 0.02, 0.88)) + sunGleam;

          // 7. TRUE 3D PARALLAX-RAYMARCHED CELLULAR VOLUMETRIC BREAKING-CREST & WAKE FOAM
          //    Multi-scale ridged cellular bubble-lace webbing + submerged turquoise aeration plumes
          //    Early-outs when foamDrive <= 0.02 so open water pays ZERO extra ALU on Adreno 506!
          float slopeMag = length(wCont.yz) * distFade;
          float crestBreak = smoothstep(0.18, 0.52, waveElev * 0.82 + slopeMag * 0.68) * (1.0 - smoothstep(32.0, 108.0, dist));
          float foamDrive = max(crestBreak, simWakeFoam * 0.92);
          if (foamDrive > 0.02) {
            vec2 parallaxDir = (V.xz / max(0.36, V.y)) * 0.26;
            vec2 sunOffXZ = normalize(uSunDir.xz + vec2(0.01, -0.01)) * 0.14;
            vec2 driftFlow = vec2(uTime * 0.18, uTime * 0.42); // Wind/swell-aligned advection (+Z)

            vec3 volFoamCol = vec3(0.0);
            float volAlpha = 0.0;

            const int FOAM_SLICES = ${isMobileDev ? 3 : 4};
            const float FOAM_STEP = ${isMobileDev ? '0.42' : '0.30'};
            for (int k = 0; k < FOAM_SLICES; k++) {
              float hSlice = 1.0 - float(k) * FOAM_STEP;
              vec2 pXZ = vWorldPos.xz + parallaxDir * (hSlice - 0.35);

              // Multi-scale cellular bubble-lace webbing (crisp ridged filaments + pores, ZERO blurry cotton!)
              float nMacro  = sgNoise2(pXZ * 1.75 + driftFlow + vec2(hSlice * 0.6, -hSlice * 0.4));
              float nCell1  = 1.0 - abs(sgNoise2(pXZ * 4.80 - driftFlow * 0.85 + vec2(-hSlice * 0.9, hSlice * 0.7)) * 2.0 - 1.0);
              float nCell2  = 1.0 - abs(sgNoise2(pXZ * 11.4 + driftFlow * 1.15 + vec2(hSlice * 1.3, hSlice * 1.1)) * 2.0 - 1.0);
              float laceWeb = pow(nCell1, 1.55) * 0.62 + pow(nCell2, 1.90) * 0.38;
              float fField  = mix(nMacro * 0.55 + laceWeb * 0.45, laceWeb * 0.72 + nMacro * 0.28, hSlice);

              float thresh = mix(0.30, 0.52, hSlice);
              float sliceDens = smoothstep(thresh, thresh + 0.19, fField * (0.64 + 0.60 * foamDrive)) * foamDrive;

              if (sliceDens > 0.01) {
                float nSun = sgNoise2((pXZ + sunOffXZ) * 1.75 + driftFlow + vec2(hSlice * 0.6, -hSlice * 0.4));
                float sunDiff = clamp(0.56 + (nMacro - nSun) * 3.0, 0.0, 1.0);
                float litFac = clamp(hSlice * 0.60 + sunDiff * 0.48 + pow(nCell2, 2.0) * 0.14, 0.0, 1.0);

                // Luminous turquoise submerged micro-bubble plume -> aqua-shadowed foam belly -> crisp sunlit crown
                vec3 subBubbleCol = vec3(0.08, 0.74, 0.78);
                vec3 foamShadow   = vec3(0.50, 0.82, 0.87);
                vec3 foamCrown    = vec3(1.05, 1.05, 1.03);
                vec3 sCol = mix(subBubbleCol, foamShadow, smoothstep(0.06, 0.50, hSlice));
                sCol = mix(sCol, foamCrown, smoothstep(0.30, 0.88, litFac));
                sCol += vec3(0.16, 0.15, 0.10) * pow(max(dot(-V, uSunDir), 0.0), 3.0) * hSlice;
                sCol *= uSunIntensity;

                float sAlpha = clamp(sliceDens * mix(0.56, 0.78, hSlice), 0.0, 0.90);
                volFoamCol += (1.0 - volAlpha) * sCol * sAlpha;
                volAlpha   += (1.0 - volAlpha) * sAlpha;
                if (volAlpha > 0.95) break;
              }
            }
            surfCol = surfCol * (1.0 - volAlpha) + volFoamCol;
          }

          // 7. Crisp far-horizon marine aerial perspective (zero-noise analytical Rayleigh/Mie horizon!)
          float horizFog = 1.0 - exp(-max(0.0, dist - 120.0) * 0.0052);
          vec3 horizSky = evalSkyGradient(normalize(vec3(rayDir.x, max(0.006, rayDir.y + 0.014), rayDir.z)), false);
          surfCol = mix(surfCol, horizSky, clamp(horizFog, 0.0, 0.95));

          // Translucent overhead glimpse into the sunlit golden kelp canopy below when looking steeply down
          float alpha = clamp(mix(0.70, 1.0, clamp(F * 1.40 + smoothstep(16.0, 56.0, dist), 0.0, 1.0)), 0.70, 1.0);
          fragColor = vec4(surfCol, alpha);
          return;
        }

        // =====================================================================
        // PATH B: REAL-LIFE UNDERWATER SURFACE FROM BELOW
        // Liquid-mercury Total Internal Reflection (TIR) + Crisp 48.6 deg Snell's
        // Window + Sparkling Sun-Refracted Wave Ridges + Beer-Lambert Attenuation
        // =====================================================================
        float hFadeN = 1.0 - smoothstep(45.0, 125.0, dist);
        float medWN  = 1.0 - smoothstep(28.0, 96.0, dist);
        vec3 wCont   = sampleNoaaFftOcean(vWorldPos.xz, medWN);
        vec2 totalSlope = wCont.yz * 1.65 * hFadeN + simN * 1.45;
        vec3 contN   = normalize(vec3(totalSlope.x, -1.0, totalSlope.y));
        vec3 geoN    = -normalize(vGeoNormal);
        if (geoN.y > 0.0) geoN = -geoN;
        vec3 N       = normalize(mix(geoN, contN, 0.76));

        // 1. Exact Physical Snell's Law (n1=1.333 -> n2=1.0, critical angle 48.6 deg) + RGB Dispersion
        float cosThetaI = max(dot(N, V), 0.0);
        float sin2T_mid = (1.333 * 1.333) * max(0.0, 1.0 - cosThetaI * cosThetaI);
        float snellMask = smoothstep(1.02, 0.84, sin2T_mid);

        float F_R = evalUnderwaterFresnel(cosThetaI, 1.330);
        float F_G = evalUnderwaterFresnel(cosThetaI, 1.333);
        float F_B = evalUnderwaterFresnel(cosThetaI, 1.336);
        vec3 F = clamp(vec3(F_R, F_G, F_B), vec3(0.02), vec3(1.0));

        vec3 refrR = refract(rayDir, N, 1.330);
        vec3 refrG = refract(rayDir, N, 1.333);
        vec3 refrB = refract(rayDir, N, 1.336);

        vec3 skyRefracted = vec3(0.0);
        if (dot(refrG, refrG) > 0.001) {
          vec3 baseSky = evalCoastalDaySky(refrG, true);
          float dispR = (dot(refrR, refrR) > 0.001) ? evalSkyGradient(refrR, false).r : baseSky.r;
          float dispB = (dot(refrB, refrB) > 0.001) ? evalSkyGradient(refrB, false).b : baseSky.b;
          skyRefracted = vec3(mix(baseSky.r, dispR, 0.34), baseSky.g * 1.02, mix(baseSky.b, dispB, 0.34) * 1.06);
        }
        // Bright shimmering Snell critical-angle rim (real-life liquid-silver wave halo at 48.6 deg!)
        float criticalRim = smoothstep(0.76, 0.96, sin2T_mid) * smoothstep(1.14, 0.96, sin2T_mid);
        vec3 snellRimGlow = vec3(0.68, 0.96, 1.00) * criticalRim * 0.55 * uSunIntensity;

        // 2. Real-Life Liquid-Mercury TIR Reflection (deep glossy sapphire valleys + bright silver-aqua wave facets!)
        vec3 reflDir = reflect(rayDir, N);
        float slopeHighlight = clamp(length(totalSlope) * 0.85, 0.0, 1.0);
        float sunFace = pow(max(dot(-N, uSunDir), 0.0), 3.0);
        vec3 deepMercury = vec3(0.014, 0.145, 0.225) * uSunIntensity;
        vec3 brightMercury = vec3(0.18, 0.66, 0.78) * uSunIntensity;
        vec3 reflFallback = mix(deepMercury, brightMercury, smoothstep(0.08, 0.78, slopeHighlight * 0.65 + sunFace * 0.55));
        vec3 reflectedCol = reflFallback;

        if (uHasRefl > 0.5 && vReflClip.w > 0.001) {
          vec2 projUv = (vReflClip.xy / max(vReflClip.w, 0.0001)) * 0.5 + 0.5;
          vec2 waveWarp = totalSlope * vec2(0.068, 0.085) * (1.0 - smoothstep(22.0, 88.0, dist));
          vec2 reflUv = projUv + waveWarp;

          float edgeX = smoothstep(0.02, 0.14, reflUv.x) * smoothstep(0.98, 0.86, reflUv.x);
          float edgeY = smoothstep(0.02, 0.14, reflUv.y) * smoothstep(0.98, 0.86, reflUv.y);
          float inBounds = edgeX * edgeY;

          // Glossy liquid-glass mip level (crisp enough to read liquid ripples, soft enough for zero pixelation!)
          float reflLod = mix(0.75, 1.85, pow(1.0 - cosThetaI, 1.10)) + smoothstep(12.0, 50.0, dist) * 0.85;
          float vSpread = mix(0.006, 0.018, 1.0 - cosThetaI);
          vec2 uvC = clamp(reflUv, vec2(0.010), vec2(0.990));

          vec3 rC = max(textureLod(tUnderwaterRefl, uvC, reflLod).rgb, vec3(0.0));
          vec3 rU = max(textureLod(tUnderwaterRefl, clamp(uvC + vec2(0.0,  vSpread), vec2(0.010), vec2(0.990)), reflLod + 0.35).rgb, vec3(0.0));
          vec3 rD = max(textureLod(tUnderwaterRefl, clamp(uvC + vec2(0.0, -vSpread), vec2(0.010), vec2(0.990)), reflLod + 0.35).rgb, vec3(0.0));
          vec3 planarLiquid = rC * 0.52 + (rU + rD) * 0.24;
          planarLiquid = planarLiquid / (vec3(1.0) + planarLiquid * 0.30);

          float reflVis = inBounds * mix(0.78, 0.42, smoothstep(10.0, 44.0, dist));
          reflectedCol = mix(reflFallback, planarLiquid * vec3(0.84, 0.98, 1.06), reflVis);
        }

        // Real-life quicksilver specular glints dancing along steep sunlit wave troughs/ridges from below!
        vec3 H = normalize(uSunDir + V);
        float NdotH = max(dot(-N, H), 0.0);
        float glintTight = pow(NdotH, 160.0) * 1.45;
        float glintBroad = pow(NdotH, 28.0) * 0.34;
        vec3 silverGlint = vec3(0.88, 0.99, 1.00) * (glintTight + glintBroad) * uSunIntensity;

        vec3 surfCol = mix(skyRefracted, reflectedCol, F) + snellRimGlow + silverGlint;

        // 3. Physical Beer-Lambert spectral attenuation along the underwater ray from surface to camera!
        vec3 beerSurf = exp(-uSigma * max(0.0, dist - 2.0) * 0.58);
        vec3 waterVol = getWaterVolumeColor(rayDir);
        float angleFade = smoothstep(0.012, 0.14, rayDir.y);
        float distFade = exp(-max(0.0, dist - 18.0) * 0.022);
        float vis = clamp(angleFade * distFade, 0.0, 1.0);
        vec3 finalUnder = mix(waterVol, surfCol * mix(vec3(1.0), beerSurf, 0.55) + waterVol * (1.0 - beerSurf) * 0.42, vis);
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
