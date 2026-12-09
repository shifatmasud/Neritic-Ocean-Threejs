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

export function createWaterSurfaceAndRays(fftOcean, underwaterReflTex = null) {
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
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(wp.xyz - cameraPosition);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}
      uniform float uSurfaceY;
      in vec3 vWorldDir;
      out vec4 fragColor;
      void main() {
        vec3 dir = normalize(vWorldDir);
        if (cameraPosition.y >= uSurfaceY - 0.02) {
          // Above water: full 360-degree sunlit coastal open-ocean day sky
          vec3 skyCol = evalCoastalDaySky(vec3(dir.x, max(0.0, dir.y), dir.z), true);
          // Below horizon matches deep open ocean horizon blend
          vec3 seaHoriz = mix(vec3(0.05, 0.24, 0.36), skyCol, smoothstep(-0.08, 0.015, dir.y));
          fragColor = vec4(dir.y >= 0.0 ? skyCol : seaHoriz, 1.0);
        } else {
          fragColor = vec4(getWaterVolumeColor(dir), 1.0);
        }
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

  // 2. VAST 620m OPEN OCEAN SURFACE — REAL NOAA 46060 3-CASCADE 2D FFT
  const OCEAN_SIZE = 620.0;
  const surfGeo = new THREE.PlaneGeometry(OCEAN_SIZE, OCEAN_SIZE, 96, 96);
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
    },
    vertexShader: /* glsl */ `
      uniform float uCurrentStr;
      uniform float uSurfaceY;
      uniform mat4 uReflMatrix;
      ${FFT_OCEAN_GLSL}

      out vec3 vWorldPos;
      out vec3 vGeoNormal;
      out vec4 vReflClip;
      out float vWaveH;

      // Pure 3D Trochoidal/Choppy Swell Vertex Displacement (ZERO fake normal-map textures!)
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

        vec3 d0 = evalTrochoidalVertex(p.xz, hFade, medW);
        float eps = 0.42;
        vec3 dx = evalTrochoidalVertex(p.xz + vec2(eps, 0.0), hFade, medW);
        vec3 dz = evalTrochoidalVertex(p.xz + vec2(0.0, eps), hFade, medW);

        vec3 displaced = vec3(d0.x, uSurfaceY + d0.y, d0.z);
        vWaveH = d0.y;
        // Upward-facing (+Y) analytical geometric normal of the 3D trochoidal swell
        vec3 tx = vec3(dx.x - d0.x, dx.y - d0.y, dx.z - d0.z);
        vec3 tz = vec3(dz.x - d0.x, dz.y - d0.y, dz.z - d0.z);
        vGeoNormal = normalize(cross(tz, tx));
        if (vGeoNormal.y < 0.0) vGeoNormal = -vGeoNormal;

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

      in vec3 vWorldPos;
      in vec3 vGeoNormal;
      in vec4 vReflClip;
      in float vWaveH;
      out vec4 fragColor;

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
        // PATH A: ABOVE-WATER CARIBBEAN OPEN OCEAN (100% REAL VERTEX GEOMETRY!)
        // Zero fake normal maps, zero fake painted albedo/foam textures!
        // =====================================================================
        if (cameraPosition.y >= uSurfaceY - 0.02) {
          // 1. Pure 3D Trochoidal Vertex Normal + continuous derivative of the EXACT same vertex FFT field
          //    (Arctic-Sea-Threejs pattern: zero fake normal-map textures, buttery-smooth zero-facet liquid swells!)
          float distFade = 1.0 - smoothstep(62.0, 225.0, dist);
          float medWN    = 1.0 - smoothstep(38.0, 138.0, dist);
          vec3 wCont     = sampleNoaaFftOcean(vWorldPos.xz, medWN);
          vec3 contN     = normalize(vec3(-wCont.y * 1.48 * distFade, 1.0, -wCont.z * 1.48 * distFade));
          vec3 geoN      = normalize(vGeoNormal);
          if (geoN.y < 0.0) geoN = -geoN;
          vec3 N         = normalize(mix(geoN, contN, 0.68));

          // 2. Physical Air -> Seawater Schlick Fresnel (n = 1.333 -> F0 = 0.02)
          float NdotV = max(dot(N, V), 0.001);
          float F = clamp(0.02 + 0.98 * pow(1.0 - NdotV, 5.0), 0.02, 1.0);

          // 3. Soft, liquid-blurred sky & cloud reflection (Arctic-Sea soft lobe + highlight shoulder)
          vec3 Nsoft = normalize(mix(vec3(0.0, 1.0, 0.0), N, 0.58));
          vec3 reflDirSharp = reflect(-V, N);
          reflDirSharp.y = max(reflDirSharp.y, 0.015);
          vec3 reflDirSoft = reflect(-V, Nsoft);
          reflDirSoft.y = max(reflDirSoft.y, 0.028);
          vec3 reflDirUp = normalize(reflDirSoft + vec3(0.0, 0.08, 0.0));
          vec3 skyRefl = evalCoastalDaySky(reflDirSoft, false) * 0.50
                       + evalCoastalDaySky(reflDirSharp, false) * 0.26
                       + evalCoastalDaySky(reflDirUp, false) * 0.24;
          skyRefl = skyRefl / (vec3(1.0) + skyRefl * 0.30);

          // 4. Radiant Caribbean Turquoise-Aqua Water Volume (deep jewel troughs -> luminous turquoise swells)
          float viewDepth = smoothstep(0.04, 0.72, NdotV);
          float sunPen    = 0.58 + 0.42 * max(dot(N, uSunDir), 0.0);
          float waveElev  = mix(vWaveH, wCont.x * 1.58 * distFade, 0.60);
          vec3 deepCaribbean  = vec3(0.003, 0.115, 0.275); // Deep pelagic Caribbean sapphire-teal in troughs
          vec3 midTurquoise   = vec3(0.008, 0.410, 0.505); // Radiant Caribbean turquoise-aqua
          vec3 crystalAqua    = vec3(0.028, 0.635, 0.665); // Sun-drenched crystal aquamarine
          vec3 waterBody = mix(deepCaribbean, midTurquoise, smoothstep(0.02, 0.46, viewDepth));
          waterBody = mix(waterBody, crystalAqua, smoothstep(0.30, 0.86, viewDepth) * 0.60);
          // Natural trough-to-crest depth absorption contrast (darker deep troughs, brighter thin crests)
          waterBody *= mix(0.76, 1.18, smoothstep(-0.45, 0.42, waveElev)) * sunPen * uSunIntensity;

          // 5. Luminous Backlit Wave-Face SSS (glows through raised, sun-transmitting 3D vertex wave faces!)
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

          // 6. Clean physical solar specular gleam off real 3D wave facets
          vec3 H = normalize(uSunDir + V);
          float NdotH = max(dot(N, H), 0.0);
          float specTight = pow(NdotH, 360.0) * 3.8 * (0.35 + 0.65 * distFade);
          float specBroad = pow(NdotH, 42.0) * 0.30;
          vec3 sunGleam = vec3(1.18, 1.12, 0.96) * (specTight + specBroad) * uSunIntensity;

          // Balanced Fresnel keeps radiant Caribbean turquoise & backlit SSS luminous even at mid-grazing angles
          vec3 surfCol = mix(waterBody, skyRefl, clamp(F * 0.78, 0.02, 0.86)) + sunGleam;

          // 7. Crisp far-horizon marine aerial perspective (preserves radiant Caribbean color out to 130m+)
          float horizFog = 1.0 - exp(-max(0.0, dist - 120.0) * 0.0052);
          vec3 horizSky = evalCoastalDaySky(normalize(vec3(rayDir.x, max(0.006, rayDir.y + 0.014), rayDir.z)), false);
          surfCol = mix(surfCol, horizSky, clamp(horizFog, 0.0, 0.95));

          // Translucent overhead glimpse into the sunlit golden kelp canopy below when looking steeply down
          float alpha = clamp(mix(0.70, 1.0, clamp(F * 1.40 + smoothstep(16.0, 56.0, dist), 0.0, 1.0)), 0.70, 1.0);
          fragColor = vec4(surfCol, alpha);
          return;
        }

        // =====================================================================
        // PATH B: UNDERWATER VIEW FROM BELOW (TRUE SNELL SKY + PLANAR TIR)
        // =====================================================================
        // Pure 3D Vertex-Deformed Liquid Normal + exact same continuous vertex FFT derivative (zero polygon edges!)
        float hFadeN = 1.0 - smoothstep(45.0, 125.0, dist);
        float medWN  = 1.0 - smoothstep(28.0, 96.0, dist);
        vec3 wCont   = sampleNoaaFftOcean(vWorldPos.xz, medWN);
        vec2 totalSlope = wCont.yz * 1.55 * hFadeN;
        vec3 contN   = normalize(vec3(totalSlope.x, -1.0, totalSlope.y));
        vec3 geoN    = -normalize(vGeoNormal);
        if (geoN.y > 0.0) geoN = -geoN;
        vec3 N       = normalize(mix(geoN, contN, 0.72));

        // True physical Snell's law refraction with soft-feathered critical-angle edge (zero harsh sticker border!)
        float cosThetaI = max(dot(N, V), 0.0);
        float sin2T_mid = (1.333 * 1.333) * max(0.0, 1.0 - cosThetaI * cosThetaI);
        float snellFeather = smoothstep(1.06, 0.78, sin2T_mid);

        float F_R = mix(1.0, evalUnderwaterFresnel(cosThetaI, 1.330), snellFeather);
        float F_G = mix(1.0, evalUnderwaterFresnel(cosThetaI, 1.333), snellFeather);
        float F_B = mix(1.0, evalUnderwaterFresnel(cosThetaI, 1.336), snellFeather);
        // Smoothly feather Fresnel across the critical angle so sky melts softly into blurry TIR reflection
        float softTir = smoothstep(0.76, 1.04, sin2T_mid);
        vec3 F = clamp(mix(vec3(F_R, F_G, F_B), vec3(1.0), softTir * 0.65), vec3(0.04), vec3(1.0));

        vec3 refrR = refract(rayDir, N, 1.330);
        vec3 refrG = refract(rayDir, N, 1.333);
        vec3 refrB = refract(rayDir, N, 1.336);

        vec3 skyRefracted = vec3(0.0);
        if (dot(refrR, refrR) > 0.001) skyRefracted.r = evalCoastalDaySky(refrR, true).r * 0.88;
        if (dot(refrG, refrG) > 0.001) skyRefracted.g = evalCoastalDaySky(refrG, true).g * 0.98;
        if (dot(refrB, refrB) > 0.001) skyRefracted.b = evalCoastalDaySky(refrB, true).b * 1.00;
        // Soften sky highlights near the Snell rim so there is no harsh white cutout edge
        skyRefracted = mix(getWaterVolumeColor(rayDir) * 1.25, skyRefracted, smoothstep(0.0, 0.55, snellFeather));

        // Blurry, soft-edged mip-blurred planar underwater reflection (Arctic-Sea-Threejs textureLod + 5-tap blur!)
        vec3 reflDir = reflect(rayDir, N);
        vec3 reflFallback = getWaterVolumeColor(reflDir);
        vec3 reflectedCol = reflFallback;

        if (uHasRefl > 0.5 && vReflClip.w > 0.001) {
          vec2 projUv = (vReflClip.xy / max(vReflClip.w, 0.0001)) * 0.5 + 0.5;
          vec2 waveWarp = totalSlope * vec2(0.055, 0.072) * (1.0 - smoothstep(22.0, 88.0, dist));
          vec2 reflUv = projUv + waveWarp;

          // Wide soft border fade eliminates any viewport-edge reflection seam
          float edgeX = smoothstep(0.02, 0.16, reflUv.x) * smoothstep(0.98, 0.84, reflUv.x);
          float edgeY = smoothstep(0.02, 0.16, reflUv.y) * smoothstep(0.98, 0.84, reflUv.y);
          float inBounds = edgeX * edgeY;

          // Angle- and distance-driven hardware mip blur + 5-tap liquid anisotropic feather
          float reflLod = mix(1.45, 2.75, pow(1.0 - cosThetaI, 1.05)) + smoothstep(10.0, 48.0, dist) * 0.90;
          float vSpread = mix(0.014, 0.032, 1.0 - cosThetaI);
          float hSpread = vSpread * 0.62;
          vec2 uvC = clamp(reflUv, vec2(0.010), vec2(0.990));

          vec3 rC = max(textureLod(tUnderwaterRefl, uvC, reflLod).rgb, vec3(0.0));
          vec3 rU = max(textureLod(tUnderwaterRefl, clamp(uvC + vec2(0.0,  vSpread), vec2(0.010), vec2(0.990)), reflLod + 0.45).rgb, vec3(0.0));
          vec3 rD = max(textureLod(tUnderwaterRefl, clamp(uvC + vec2(0.0, -vSpread), vec2(0.010), vec2(0.990)), reflLod + 0.45).rgb, vec3(0.0));
          vec3 rL = max(textureLod(tUnderwaterRefl, clamp(uvC + vec2(-hSpread, 0.0), vec2(0.010), vec2(0.990)), reflLod + 0.55).rgb, vec3(0.0));
          vec3 rR = max(textureLod(tUnderwaterRefl, clamp(uvC + vec2( hSpread, 0.0), vec2(0.010), vec2(0.990)), reflLod + 0.55).rgb, vec3(0.0));
          vec3 planarBlurred = rC * 0.34 + (rU + rD) * 0.20 + (rL + rR) * 0.13;

          // Soft highlight shoulder & gentle neritic water-volume blend so reflected kelp looks liquid & dreamy
          planarBlurred = planarBlurred / (vec3(1.0) + planarBlurred * 0.36);
          planarBlurred *= vec3(0.84, 0.97, 0.99);
          float reflVis = inBounds * mix(0.74, 0.44, smoothstep(10.0, 44.0, dist));
          reflectedCol = mix(reflFallback, planarBlurred, reflVis);
        }

        vec3 H = normalize(uSunDir + V);
        float crestSparkle = pow(max(dot(-N, H), 0.0), 44.0) * 0.34 * uSunIntensity;

        vec3 surfCol = mix(skyRefracted, reflectedCol, F) + vec3(0.88, 0.98, 0.96) * crestSparkle;

        float angleFade = smoothstep(0.012, 0.16, rayDir.y);
        float distFade = exp(-max(0.0, dist - 22.0) * 0.020);
        float vis = clamp(angleFade * distFade, 0.0, 1.0);
        fragColor = vec4(mix(getWaterVolumeColor(rayDir), surfCol, vis), 1.0);
      }
    `,
  });

  const surfMesh = new THREE.Mesh(surfGeo, surfMat);
  surfMesh.renderOrder = 5;
  surfMesh.frustumCulled = false;
  surfMesh.matrixAutoUpdate = false;
  surfMesh.updateMatrix();
  group.add(surfMesh);

  // 3. SEAMLESS VOLUMETRIC GODRAYS — WAVE-AWARE SOFT ROOT BLEND (ZERO SURFACE CLIPPING!)
  const rayGeo = new THREE.PlaneGeometry(1.0, 1.0, 1, 1);
  const rayMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      ...KELP_UNIFORMS,
      uSurfaceY:    { value: SURFACE_Y },
      uRayStrength: { value: 1.0 },
      uFftOcean:    { value: fftOcean.texture },
      uWaveScale:   { value: 0.95 },
      uFftDomains:  { value: new THREE.Vector3(fftOcean.L, fftOcean.L2, fftOcean.L3) },
    },
    vertexShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uSurfaceY;
      attribute vec2 aRayData;
      out vec2 vUv;
      out vec3 vWorldPos;
      out vec3 vWorldNormal;
      out float vPhase;
      out float vIntensity;

      void main() {
        vUv = uv;
        vPhase = aRayData.x;
        vIntensity = aRayData.y;

        mat4 instM = modelMatrix * instanceMatrix;
        vec4 wp = instM * vec4(position, 1.0);

        // Gently slant lower part of the shaft away from uSunDir so rays follow the real sun angle
        float depthDown = max(0.0, uSurfaceY - wp.y);
        wp.xz -= uSunDir.xz * depthDown * 0.42;

        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(instM) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}
      ${FFT_OCEAN_GLSL}
      uniform float uSurfaceY;
      uniform float uRayStrength;

      in vec2 vUv;
      in vec3 vWorldPos;
      in vec3 vWorldNormal;
      in float vPhase;
      in float vIntensity;
      out vec4 fragColor;

      void main() {
        // Never render underwater godrays when camera is above water!
        float camUnder = smoothstep(uSurfaceY - 0.15, uSurfaceY - 1.35, cameraPosition.y);
        if (camUnder <= 0.001) discard;

        // 1. Wave-aware soft vertical root blend: strictly 0 before touching the lowest FFT wave trough,
        //    blooming smoothly over 3.8m below the ocean surface so rays NEVER fight or clip the waves!
        float localWaveH = sampleNoaaFftOcean(vWorldPos.xz * 1.15, 0.5).x * 1.15;
        float surfaceCeil = uSurfaceY + localWaveH - 0.55;
        float depthBelowWave = surfaceCeil - vWorldPos.y;
        float rootBlend = pow(smoothstep(0.0, 3.8, depthBelowWave), 1.45);

        // Soft bottom fade into the sunlit seabed mist
        float bottomFade = smoothstep(0.45, 4.6, vWorldPos.y);

        // 2. Soft Gaussian beam width (guaranteed 0 at quad edges — zero sharp borders!)
        float dx = (vUv.x - 0.5) * 2.0;
        float horiz = exp(-dx * dx * 4.6) * smoothstep(1.0, 0.30, abs(dx));

        // 3. View-angle grazing fade so side-on planes dissolve invisibly instead of looking like sharp blades!
        vec3 V = normalize(cameraPosition - vWorldPos);
        float viewSoft = pow(abs(dot(normalize(vWorldNormal), V)), 1.45);

        // 4. Organic drifting caustic-coupled light curtains (soft, non-stripy volumetric shimmer)
        float n1 = sgNoise2(vec2(vUv.x * 3.4 + vPhase, uTime * 0.16 - vUv.y * 0.45));
        float n2 = sgNoise2(vec2(vUv.x * 6.8 - vPhase * 0.7, uTime * 0.24 + vUv.y * 0.35));
        float curtains = 0.42 + 0.58 * (n1 * 0.68 + n2 * 0.32);

        // Distance fade so distant shafts dissolve softly into turquoise water volume
        float camDist = length(vWorldPos - cameraPosition);
        float distSoft = smoothstep(2.0, 6.0, camDist) * exp(-max(0.0, camDist - 12.0) * 0.045);

        float alpha = horiz * rootBlend * bottomFade * viewSoft * curtains * distSoft * camUnder;
        vec3 rayCol = vec3(0.48, 0.90, 0.86) * alpha * vIntensity * 0.185 * uRayStrength * uSunIntensity;
        fragColor = vec4(rayCol, 1.0);
      }
    `,
  });

  const rng = createRng(884422);
  const rayCount = 14;
  const rayInst = new THREE.InstancedMesh(rayGeo, rayMat, rayCount);
  const rayData = new Float32Array(rayCount * 2);
  const dummy = new THREE.Object3D();

  for (let i = 0; i < rayCount; i++) {
    const z = 3.2 - (i / rayCount) * 25.0 + (rng() - 0.5) * 2.2;
    const x = (rng() - 0.5) * 6.4;
    const width = 4.2 + rng() * 3.0;
    // Strictly below SURFACE_Y (top at SURFACE_Y - 0.20, bottom at 0.35) — NEVER pokes above water!
    const topY = SURFACE_Y - 0.20;
    const botY = 0.35;
    const height = topY - botY;
    dummy.position.set(x, (topY + botY) * 0.5, z);
    dummy.rotation.set(0.0, (rng() - 0.5) * 0.75, 0.0);
    dummy.scale.set(width, height, 1.0);
    dummy.updateMatrix();
    rayInst.setMatrixAt(i, dummy.matrix);
    rayData[i * 2 + 0] = rng() * Math.PI * 2;
    rayData[i * 2 + 1] = 0.68 + rng() * 0.45;
  }
  rayGeo.setAttribute('aRayData', new THREE.InstancedBufferAttribute(rayData, 2));
  rayInst.instanceMatrix.needsUpdate = true;
  rayInst.renderOrder = 6;
  rayInst.frustumCulled = false;
  rayInst.matrixAutoUpdate = false;
  rayInst.updateMatrix();
  group.add(rayInst);

  return { group, rayMat, rayInst, surfMat, surfMesh };
}
