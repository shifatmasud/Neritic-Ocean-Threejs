import * as THREE from 'three';
import {
  KELP_UNIFORMS,
  UNDERWATER_GLSL_COMMON,
  SEABED_SCANS,
  getSeabedY,
  getCorridorCenterX,
  createRng,
} from './kelpConstants.js';
import { NANO_CAUSTIC_URI } from './nanoPbrMaps.js';

function loadNanoCausticTex() {
  const tex = new THREE.TextureLoader().load(NANO_CAUSTIC_URI);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 16;
  tex.colorSpace = THREE.NoColorSpace;
  tex.generateMipmaps = true;
  return tex;
}

// =========================================================================
// SUNLIT SANDY SEABED & WEATHERED REEF BOULDERS — V7 PHYSICAL UNDERWATER LIGHT
// Snell-refracted & Beer-Lambert depth-attenuated sunlight + sun-projected
// organic caustics, granular AmbientCG Ground054 sand, 340 multi-scale pebbles,
// and deep grounded contact-AO shadow skirts!
// =========================================================================

function createWeatheredRockGeometry(wSegs = 16, hSegs = 12, seed = 11) {
  const geo = new THREE.SphereGeometry(1.0, wSegs, hSegs);
  const pos = geo.attributes.position;
  const rng = createRng(seed);
  const p1 = rng() * 6.28, p2 = rng() * 6.28, p3 = rng() * 6.28;

  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n1 = Math.sin(v.x * 2.5 + p1) * Math.cos(v.y * 2.3 + p2) * Math.sin(v.z * 2.6 + p3);
    const ridge = 1.0 - Math.abs(Math.sin(v.x * 4.2 - v.z * 3.8 + p2) * Math.cos(v.y * 3.6 + p1));
    const n3 = Math.sin(v.x * 8.8 + v.y * 7.6 - v.z * 8.2) * 0.14;
    const disp = 0.88 + n1 * 0.22 + ridge * 0.20 + n3 * 0.05;
    v.multiplyScalar(disp);
    if (v.y < 0.0) v.y *= 0.54;
    else v.y *= 0.82;
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}

export function createSeabedAndRocks(stalks = [], isLite = false) {
  const group = new THREE.Group();
  const rng = createRng(20261208);

  // 1. GRANULAR SUNLIT SANDY SEABED WITH SOFT ORGANIC DAPPLED CAUSTICS
  const bedGeo = new THREE.PlaneGeometry(180, 200, isLite ? 28 : 64, isLite ? 32 : 72);
  bedGeo.rotateX(-Math.PI * 0.5);
  bedGeo.translate(0, 0, -34);

  const posAttr = bedGeo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    posAttr.setY(i, getSeabedY(x, z));
  }
  bedGeo.computeVertexNormals();

  const dummyScanTex = isLite ? (() => {
    const d = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1, THREE.RGBAFormat);
    d.needsUpdate = true;
    return d;
  })() : null;

  const seabedMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: {
      ...KELP_UNIFORMS,
      tSandColor: { value: SEABED_SCANS.sandColor },
      tSandNor:   { value: isLite ? dummyScanTex : SEABED_SCANS.sandNor },
      tSandRough: { value: isLite ? dummyScanTex : SEABED_SCANS.sandRough },
      uCausticTex: { value: KELP_UNIFORMS.tWorldCaustic.value },
    },
    vertexShader: /* glsl */ `
      out vec3 vWorldPos;
      out vec3 vNormal;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}
      uniform sampler2D tSandColor;
      uniform sampler2D tSandNor;
      uniform sampler2D tSandRough;
      uniform sampler2D uCausticTex;

      in vec3 vWorldPos;
      in vec3 vNormal;
      out vec4 fragColor;

      float hash21(vec2 p) {
        p = fract(p * vec2(234.34, 435.345));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }

      void main() {
        vec2 fineUv = vWorldPos.xz * 1.15;
        vec2 midUv  = vWorldPos.xz * 0.24;
        vec3 sandFine = texture(tSandColor, fineUv).rgb;
        ${isLite ? `
        vec3 sandMid   = sandFine;
        vec3 sandUltra = sandFine;
        float gritSpeck = 0.5;
        float siltNoise = 0.5 + 0.35 * sin(vWorldPos.x * 0.42 + vWorldPos.z * 0.38);` : `
        vec3 sandMid  = texture(tSandColor, midUv + vec2(0.37, 0.61)).rgb;
        vec3 sandUltra = texture(tSandColor, vWorldPos.xz * 2.85).rgb;
        float gritSpeck = sgNoise2(vWorldPos.xz * 14.5);
        float siltNoise = sgNoise2(vWorldPos.xz * 0.42 + vec2(4.2, -1.9));`}
        vec3 warmSand   = vec3(0.98, 0.94, 0.80);
        vec3 troughSilt = vec3(0.42, 0.44, 0.41);
        vec3 shadedBank = vec3(0.26, 0.33, 0.33);

        float cx = sin(vWorldPos.z * 0.085 + 0.45) * 1.85 + cos(vWorldPos.z * 0.042 - 0.8) * 0.95;
        float distFromPath = abs(vWorldPos.x - cx + (siltNoise - 0.5) * 2.4);
        float bankMask = smoothstep(2.4, 6.4, distFromPath);

        // Distance-attenuated organic sand ripples (zero horizontal scanline striping in Split View!)
        float bedCamDist = length(vWorldPos - cameraPosition);
        float rippleFade = 1.0 - smoothstep(7.5, 16.5, bedCamDist);
        float rippleWarp = sin(vWorldPos.x * 0.68 + vWorldPos.z * 0.16) * 1.6 + siltNoise * 2.8;
        float ripplePh = vWorldPos.z * 3.10 + vWorldPos.x * 0.55 + rippleWarp;
        float rippleCrest = mix(0.55, smoothstep(-0.35, 0.85, sin(ripplePh)), rippleFade);
        float rippleSlope = (cos(ripplePh) + 0.32 * cos(ripplePh * 2.0)) * 0.48 * (1.0 - bankMask * 0.45) * rippleFade;

        float canopyShadow = 1.0 - bankMask * 0.36;
        float dapple = 0.72 + 0.28 * sin(vWorldPos.x * 0.92 + uTime * 0.25) * cos(vWorldPos.z * 0.68 - uTime * 0.20);

        vec3 grainMix = mix(mix(sandFine, sandMid, 0.35), sandUltra, 0.14) * (0.94 + 0.10 * gritSpeck);
        vec3 rippledSand = mix(troughSilt, warmSand, rippleCrest);
        vec3 sandAlbedo = mix(rippledSand, shadedBank, bankMask * 0.42) * (0.48 + 0.78 * grainMix) * vec3(1.16, 1.12, 1.04);

        // Lush green vegetated seabed turf across all seagrass land areas
        ${isLite ? `
        float grassPatch = smoothstep(1.8, 5.2, distFromPath);
        float mottle = 0.78 + 0.36 * dot(sandFine, vec3(0.333));
        vec3 greenTurf = mix(vec3(0.068, 0.168, 0.052), vec3(0.155, 0.285, 0.080), 0.5 + 0.5 * sin(vWorldPos.x * 0.25 + vWorldPos.z * 0.22)) * mottle;
        float greenLandMask = smoothstep(0.22, 0.62, grassPatch);` : `
        float grassPatch = evalSeagrassPatchMask(vWorldPos.xz);
        float mottle = 0.72 + 0.54 * dot(sandUltra, vec3(0.333));
        vec3 greenTurf = evalSharedSeagrassTurfAlbedo(vWorldPos.xz) * mottle;
        float greenLandMask = smoothstep(0.22, 0.60, grassPatch);`}
        vec3 albedo = mix(sandAlbedo, greenTurf, greenLandMask * 0.94);

        ${isLite ? "vec3 nMap = vec3(0.0, 0.0, 1.0);" : "vec3 nMap = texture(tSandNor, fineUv).xyz * 2.0 - 1.0;"}
        vec3 N = normalize(vNormal + vec3(nMap.x * 0.95, 0.0, nMap.y * 0.95 + rippleSlope));

        vec3 sunDir = getUnderSunDir();
        vec3 sunCol = evalBeerSun(vWorldPos.y);
        // Camera white-balance compensation on sunlit central sand corridor (eliminates Beer-Lambert green wash!)
        vec3 sandSun = mix(sunCol, vec3(0.60, 0.60, 0.60) * length(sunCol), 0.95 * (1.0 - bankMask * 0.30));
        ${isLite ? `BakedGISample gi; gi.sunTrans = canopyShadow; gi.ao = mix(0.92, 0.72, bankMask); gi.indirect = vec3(0.08, 0.22, 0.25); gi.floorBounce = vec3(0.06, 0.14, 0.12);` : `BakedGISample gi = sampleBakedGI(vWorldPos, N);`}
        float giSun = mix(0.42, 1.10, gi.sunTrans);
        float NdotL = max(dot(N, sunDir), 0.0);
        vec3 sunLight = sandSun * (0.06 + 0.86 * NdotL) * mix(canopyShadow, gi.sunTrans, 0.45) * dapple * uSunIntensity;
        vec3 bakedIndirect = gi.indirect * 0.44;

        // Nano Banana 3 photographic optical Voronoi caustic light web projected along sun rays!
        float bedDepth = max(0.5, 12.2 - vWorldPos.y);
        vec2 projXZ = vWorldPos.xz + sunDir.xz * (bedDepth / max(0.45, 1.85 * sunDir.y));
        // NANO_CAUSTIC_URI already contains 5x5 Voronoi cells per tile -> 0.085 scale gives large sweeping ~2m optical cells!
        // Sharpened optical Voronoi ridge map (full [0..1] dynamic range) -> razor-thin golden-white filaments!
        // Soft-edged optical caustics with subtle physical RGB prism fringes (zero sharp Voronoi cut-outs!)
        ${isLite ? "vec2 bedWarp = vec2(0.0);" : "vec2 bedWarp = vec2(sgNoise2(projXZ * 0.24 + vec2(1.3, -2.1)), sgNoise2(projXZ * 0.27 + vec2(-3.1, 2.7))) - 0.5;"}
        vec2 cUv1 = (projXZ + bedWarp * 0.85) * 0.125 + vec2(uTime * 0.011, uTime * 0.008);
        vec2 cUv2 = (projXZ - bedWarp * 0.65) * 0.195 + vec2(-uTime * 0.009 + 0.37, uTime * 0.012 - 0.21);
        // Delicate, luminous soft-shouldered optical Voronoi caustic filaments with subtle cyan/amber-magenta RGB prism fringes!
        vec2 disp1 = vec2(0.0068, -0.0046);
        vec2 disp2 = vec2(-0.0050, 0.0034);
        float cLod = clamp(log2(max(bedCamDist * 0.16, 1.0)) + 0.48, 0.48, 2.75);
        float cSoftLod = min(cLod + 0.95, 3.7);

        ${isLite ? `
        float cRawL = textureLod(uCausticTex, cUv1, cLod).r;
        float cPowL = pow(smoothstep(0.26, 0.84, cRawL), 1.62);
        vec3 softCaust = vec3(cPowL * 1.12, cPowL * 1.24, cPowL * 1.08);` : `
        vec3 raw1 = vec3(
          mix(textureLod(uCausticTex, cUv1 + disp1, cLod).r, textureLod(uCausticTex, cUv1 + disp1 * 1.32, cSoftLod).r, 0.26),
          mix(textureLod(uCausticTex, cUv1,         cLod).r, textureLod(uCausticTex, cUv1,                cSoftLod).r, 0.26),
          mix(textureLod(uCausticTex, cUv1 - disp1, cLod).r, textureLod(uCausticTex, cUv1 - disp1 * 1.32, cSoftLod).r, 0.26)
        );
        vec3 raw2 = vec3(
          textureLod(uCausticTex, cUv2 + disp2, cLod + 0.26).r,
          textureLod(uCausticTex, cUv2,         cLod + 0.26).r,
          textureLod(uCausticTex, cUv2 - disp2, cLod + 0.26).r
        );
        vec3 c1 = pow(smoothstep(vec3(0.28), vec3(0.86), raw1), vec3(1.68));
        vec3 c2 = pow(smoothstep(vec3(0.30), vec3(0.86), raw2), vec3(1.72));
        vec3 softCaustRGB = (c1 * 0.86 + c2 * 0.62) * (0.78 + 0.56 * dot(c2, vec3(0.333)));
        float softLum = dot(softCaustRGB, vec3(0.333));
        vec3 softCaust = mix(vec3(softLum), softCaustRGB, 0.95);`}
        float caustFade = exp(-max(0.0, -vWorldPos.z - 0.8) * 0.044);
        vec3 caustTint = vec3(1.36, 1.48, 1.28);
        vec3 causticLight = sandSun * caustTint * softCaust * (0.20 + 1.82 * (1.0 - bankMask * 0.72)) * mix(canopyShadow * gi.ao, gi.sunTrans, 0.52) * giSun * caustFade * 1.72 * uSunIntensity;

        vec3 warmIndirect = mix(bakedIndirect * 0.74, vec3(dot(bakedIndirect, vec3(0.32, 0.56, 0.12))) * vec3(1.12, 1.04, 0.90), (1.0 - bankMask) * 0.72);
        float flankShadow = mix(1.0, 0.68, bankMask);
        vec3 lit = albedo * (sunLight * mix(1.0, gi.ao, 0.98) * flankShadow + warmIndirect * 0.78 + causticLight * mix(1.0, gi.ao, 0.92));
        vec3 foggedBed = applyUnderwaterFog(lit, vWorldPos, cameraPosition);
        float bedHorizDist = length(vWorldPos.xz - cameraPosition.xz);
        float bedRadialFade = smoothstep(28.0, 62.0, bedHorizDist);
        foggedBed = mix(foggedBed, getWaterVolumeColor(normalize(vWorldPos - cameraPosition)), bedRadialFade);
        fragColor = vec4(finishOut(foggedBed), 1.0);
      }
    `,
  });

  const seabedMesh = new THREE.Mesh(bedGeo, seabedMat);
  seabedMesh.matrixAutoUpdate = false;
  seabedMesh.updateMatrix();
  seabedMesh.layers.enable(1);
  group.add(seabedMesh);

  // 2. WEATHERED REEF BOULDERS & PEBBLES
  const rockMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: {
      ...KELP_UNIFORMS,
      tRockColor:  { value: SEABED_SCANS.rockColor },
      tRockNor:    { value: isLite ? dummyScanTex : SEABED_SCANS.rockNor },
      tRockRough:  { value: isLite ? dummyScanTex : SEABED_SCANS.rockRough },
      uCausticTex: { value: seabedMat.uniforms.uCausticTex.value },
    },
    vertexShader: /* glsl */ `
      out vec3 vWorldPos;
      out vec3 vNormal;
      out vec3 vLocalPos;
      out vec3 vInstTint;
      void main() {
        #ifdef USE_INSTANCING_COLOR
          vInstTint = instanceColor;
        #else
          vInstTint = vec3(1.0);
        #endif
        vLocalPos = position;
        mat4 instM = modelMatrix * instanceMatrix;
        vec4 wp = instM * vec4(position, 1.0);
        // Unified static reef boulders (zero camera-Y teleportation!)
        vWorldPos = wp.xyz;
        vNormal = normalize(mat3(instM) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}
      uniform sampler2D tRockColor;
      uniform sampler2D tRockNor;
      uniform sampler2D tRockRough;
      uniform sampler2D uCausticTex;

      in vec3 vWorldPos;
      in vec3 vNormal;
      in vec3 vLocalPos;
      in vec3 vInstTint;
      out vec4 fragColor;

      void main() {
        vec3 nAbs = abs(normalize(vNormal));
        vec2 uv = (nAbs.y > 0.6) ? vWorldPos.xz * 1.45 : (nAbs.x > nAbs.z ? vWorldPos.zy * 1.45 : vWorldPos.xy * 1.45);

        vec3 scanCol = texture(tRockColor, uv).rgb;
        ${isLite ? `
        vec3 N = normalize(vNormal);
        float rough = 0.72;
        float crustN = 0.5 + 0.4 * sin(vWorldPos.x * 2.2 + vWorldPos.z * 1.9);
        float coralline = 0.0;` : `
        vec3 nMap = texture(tRockNor, uv).xyz * 2.0 - 1.0;
        float rough = texture(tRockRough, uv).r;
        float rockBumpGain = 1.25;
        vec3 N = normalize(vNormal + vec3(nMap.x * rockBumpGain, nMap.y * 0.42, nMap.y * rockBumpGain));
        float crustN = sgNoise2(vWorldPos.xz * 2.2 + vec2(1.7, -3.1));
        float coralline = smoothstep(0.58, 0.82, sgNoise2(vWorldPos.xz * 4.8 + vWorldPos.y * 3.2)) * smoothstep(0.05, 0.65, N.y);`}
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 sunDir = getUnderSunDir();
        vec3 sunCol = evalBeerSun(vWorldPos.y);

        float lum = dot(scanCol, vec3(0.333));
        vec3 rockBase = mix(vec3(0.052, 0.048, 0.042), vec3(0.21, 0.195, 0.165), smoothstep(0.15, 0.84, lum)) * vInstTint;
        float topMask = smoothstep(0.18, 0.82, N.y);
        vec3 mossDust = mix(vec3(0.14, 0.20, 0.08), vec3(0.30, 0.28, 0.17), smoothstep(0.45, 0.85, lum));
        vec3 albedo = mix(rockBase, mossDust, topMask * smoothstep(0.32, 0.72, crustN) * 0.50);
        albedo = mix(albedo, vec3(0.26, 0.11, 0.16), coralline * 0.48);

        // Sand-burial collar & deep grounded crevice AO right where boulders meet seabed
        float baseAO = smoothstep(-0.22, 0.44, vLocalPos.y);
        float sandCollar = smoothstep(0.12, -0.22, vLocalPos.y) * 0.32;
        albedo = mix(albedo, vec3(0.42, 0.39, 0.29), sandCollar);
        albedo *= (0.02 + 0.98 * baseAO);

        float NdotL = max(dot(N, sunDir), 0.0);
        vec3 H = normalize(sunDir + V);
        float spec = pow(max(dot(N, H), 0.0), mix(16.0, 42.0, 1.0 - rough)) * 0.08 * topMask;

        ${isLite ? `BakedGISample gi; gi.sunTrans = 0.82; gi.ao = baseAO; gi.indirect = vec3(0.08, 0.22, 0.25); gi.floorBounce = vec3(0.06, 0.14, 0.12);` : `BakedGISample gi = sampleBakedGI(vWorldPos, N);`}
        float giSun = mix(0.46, 1.15, gi.sunTrans);
        vec3 sunLight = sunCol * (0.28 + 1.15 * NdotL) * giSun * uSunIntensity;
        float underMask = smoothstep(0.30, -0.55, N.y);
        vec3 bakedIndirect = gi.indirect * 0.86 + gi.floorBounce * underMask * 0.54;

        float creviceOcc = pow(clamp(gi.ao, 0.0, 1.0), 0.95) * smoothstep(0.04, 0.36, baseAO) * (0.35 + 0.65 * smoothstep(0.08, 0.46, lum));
        float rockCaustGate = pow(max(dot(N, sunDir), 0.0), 0.92) * smoothstep(0.08, 0.52, N.y) * creviceOcc * smoothstep(0.18, 0.86, gi.sunTrans);
        vec3 caustRGB = sampleWorldCaustics(vWorldPos, uTime) * rockCaustGate * giSun;
        vec3 lit = albedo * (sunLight * mix(1.0, gi.ao, 0.72) + bakedIndirect * 1.12 + sunCol * vec3(1.32, 1.44, 1.24) * caustRGB * 3.80 * uSunIntensity) + sunCol * vec3(0.92, 1.00, 0.96) * spec * 0.55 * giSun * uSunIntensity;
        fragColor = vec4(finishOut(applyUnderwaterFog(lit, vWorldPos, cameraPosition)), 1.0);
      }
    `,
  });

  const heroBoulders = [
    // Massive rounded coastal reef boulders framing Waterline Split bottom-left & bottom-right flanks
    { x: -6.8, z: -12.5, sx: 4.10, sy: 2.85, sz: 3.60 },
    { x: -4.8, z: -16.8, sx: 3.30, sy: 2.25, sz: 2.95 },
    { x: -9.8, z: -18.5, sx: 4.60, sy: 3.10, sz: 4.00 },
    { x: -3.6, z: -21.5, sx: 2.65, sy: 1.80, sz: 2.40 },
    { x:  6.4, z: -12.2, sx: 3.95, sy: 2.75, sz: 3.45 },
    { x:  4.6, z: -16.8, sx: 3.15, sy: 2.15, sz: 2.85 },
    { x:  9.6, z: -19.0, sx: 4.50, sy: 3.00, sz: 3.90 },
    { x:  3.8, z: -21.8, sx: 2.60, sy: 1.75, sz: 2.35 },
    { x: -4.4, z:  8.6, sx: 1.18, sy: 0.68, sz: 0.94 },
    { x: -3.2, z:  4.6, sx: 0.74, sy: 0.46, sz: 0.64 },
    { x:  2.7, z:  8.8, sx: 0.84, sy: 0.48, sz: 0.68 },
    { x:  4.4, z:  6.4, sx: 1.05, sy: 0.62, sz: 0.86 },
    { x:  2.5, z:  3.8, sx: 0.68, sy: 0.42, sz: 0.58 },
    { x: -4.2, z: -1.5, sx: 1.15, sy: 0.70, sz: 0.95 },
    { x: -2.4, z: -6.8, sx: 0.82, sy: 0.48, sz: 0.72 },
    { x:  3.9, z: -2.2, sx: 1.08, sy: 0.66, sz: 0.90 },
    { x:  2.8, z: -8.5, sx: 0.86, sy: 0.50, sz: 0.74 },
    { x: -5.4, z: -13.5, sx: 1.45, sy: 0.84, sz: 1.18 },
    { x:  5.2, z: -14.8, sx: 1.38, sy: 0.80, sz: 1.12 },
    { x: -3.6, z: -20.0, sx: 1.25, sy: 0.74, sz: 1.05 },
    { x:  4.1, z: -22.5, sx: 1.32, sy: 0.76, sz: 1.08 },
    { x: -1.35, z: 8.6, sx: 0.34, sy: 0.22, sz: 0.28 },
    { x: -1.65, z: 6.9, sx: 0.30, sy: 0.19, sz: 0.25 },
    { x:  0.82, z: 8.1, sx: 0.38, sy: 0.25, sz: 0.30 },
    { x:  1.42, z: 6.4, sx: 0.30, sy: 0.19, sz: 0.26 },
    { x: -0.78, z: 4.5, sx: 0.26, sy: 0.17, sz: 0.23 },
    { x:  0.96, z: 3.1, sx: 0.32, sy: 0.20, sz: 0.26 },
  ];

  const boulderData = [...heroBoulders];
  for (let i = 0; i < 24; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const z = 10.0 - rng() * 42.0;
    const cx = getCorridorCenterX(z);
    const x = cx + side * (2.8 + rng() * 9.0);
    const s = 0.48 + rng() * 0.90;
    boulderData.push({
      x, z,
      sx: s * (0.85 + rng() * 0.35),
      sy: s * (0.48 + rng() * 0.22),
      sz: s * (0.82 + rng() * 0.35),
    });
  }

  const boulderGeo = createWeatheredRockGeometry(16, 12, 42);
  const boulderInst = new THREE.InstancedMesh(boulderGeo, rockMat, boulderData.length);
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();

  for (let i = 0; i < boulderData.length; i++) {
    const b = boulderData[i];
    const y = getSeabedY(b.x, b.z) - b.sy * 0.34;
    dummy.position.set(b.x, y, b.z);
    dummy.rotation.set((rng() - 0.5) * 0.22, rng() * Math.PI * 2, (rng() - 0.5) * 0.22);
    dummy.scale.set(b.sx, b.sy, b.sz);
    dummy.updateMatrix();
    boulderInst.setMatrixAt(i, dummy.matrix);
    const v = 0.76 + rng() * 0.34;
    tint.setRGB(v * (0.94 + rng() * 0.08), v, v * (0.98 + rng() * 0.06));
    boulderInst.setColorAt(i, tint);
  }
  boulderInst.instanceMatrix.needsUpdate = true;
  if (boulderInst.instanceColor) boulderInst.instanceColor.needsUpdate = true;
  boulderInst.matrixAutoUpdate = false;
  boulderInst.updateMatrix();
  boulderInst.layers.enable(1);
  group.add(boulderInst);

  // 3. DEEP GROUNDED CONTACT-AO SHADOWS UNDER BOULDERS & KELP HOLDFASTS
  const aoSpots = boulderData.map((b) => ({ x: b.x, z: b.z, sx: b.sx * 1.65, sz: b.sz * 1.65 }));
  for (const st of stalks) {
    if (st.z > -24.0) aoSpots.push({ x: st.x, z: st.z, sx: 1.45, sz: 1.45 });
  }
  const aoGeo = new THREE.PlaneGeometry(2.4, 2.4);
  aoGeo.rotateX(-Math.PI * 0.5);
  const aoMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    uniforms: { ...KELP_UNIFORMS },
    vertexShader: /* glsl */ `
      out vec2 vUv;
      out vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      in vec2 vUv;
      in vec3 vWorldPos;
      out vec4 fragColor;
      void main() {
        float r = length(vUv - 0.5) * 2.0;
        float alpha = exp(-r * r * 2.15) * 0.72;
        float distFade = exp(-max(0.0, length(vWorldPos - cameraPosition) - 10.0) * 0.032);
        fragColor = vec4(0.003, 0.012, 0.014, alpha * distFade);
      }
    `,
  });
  const aoInst = new THREE.InstancedMesh(aoGeo, aoMat, aoSpots.length);
  for (let i = 0; i < aoSpots.length; i++) {
    const a = aoSpots[i];
    const y = getSeabedY(a.x, a.z) + 0.035;
    dummy.position.set(a.x, y, a.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(a.sx, 1.0, a.sz);
    dummy.updateMatrix();
    aoInst.setMatrixAt(i, dummy.matrix);
  }
  aoInst.instanceMatrix.needsUpdate = true;
  aoInst.matrixAutoUpdate = false;
  aoInst.updateMatrix();
  if (!isLite) group.add(aoInst);

  // 4. DENSE MULTI-SCALE DARK PEBBLES & GRAVEL LITTERING THE CENTRAL CORRIDOR (340 stones!)
  const pebbleCount = 340;
  const pebbleGeo = createWeatheredRockGeometry(6, 4, 99);
  const pebbleInst = new THREE.InstancedMesh(pebbleGeo, rockMat, pebbleCount);
  for (let i = 0; i < pebbleCount; i++) {
    let x, z, s;
    if (i < 110) {
      const hb = heroBoulders[i % heroBoulders.length];
      const ang = rng() * Math.PI * 2;
      const dist = Math.max(hb.sx, hb.sz) * (0.72 + rng() * 0.90);
      x = hb.x + Math.cos(ang) * dist;
      z = hb.z + Math.sin(ang) * dist;
      s = 0.035 + Math.pow(rng(), 1.4) * 0.14;
    } else {
      z = 11.8 - rng() * 34.0;
      const cx = getCorridorCenterX(z);
      const inCorridor = rng() < 0.74;
      const side = rng() < 0.5 ? -1 : 1;
      x = inCorridor
        ? cx + (rng() - 0.5) * 3.8
        : cx + side * (1.1 + rng() * 4.8);
      s = 0.032 + Math.pow(rng(), 1.7) * 0.14;
    }
    const y = getSeabedY(x, z) - s * 0.24;
    dummy.position.set(x, y, z);
    dummy.rotation.set((rng() - 0.5) * 0.35, rng() * Math.PI * 2, (rng() - 0.5) * 0.35);
    dummy.scale.set(s * (0.85 + rng() * 0.4), s * (0.50 + rng() * 0.25), s * (0.80 + rng() * 0.4));
    dummy.updateMatrix();
    pebbleInst.setMatrixAt(i, dummy.matrix);
    // Varied dark-grey & warm-brown natural coastal pebbles
    const tone = 0.44 + rng() * 0.56;
    tint.setRGB(tone * (0.94 + rng() * 0.14), tone, tone * 0.98);
    pebbleInst.setColorAt(i, tint);
  }
  pebbleInst.instanceMatrix.needsUpdate = true;
  if (pebbleInst.instanceColor) pebbleInst.instanceColor.needsUpdate = true;
  pebbleInst.matrixAutoUpdate = false;
  pebbleInst.updateMatrix();
  if (!isLite) group.add(pebbleInst);

  return { group, heroBoulders, allBoulders: boulderData };
}
