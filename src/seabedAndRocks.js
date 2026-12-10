import * as THREE from 'three';
import {
  KELP_UNIFORMS,
  UNDERWATER_GLSL_COMMON,
  SEABED_SCANS,
  getSeabedY,
  getCorridorCenterX,
  createRng,
} from './kelpConstants.js';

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

export function createSeabedAndRocks(stalks = []) {
  const group = new THREE.Group();
  const rng = createRng(20261208);

  // 1. GRANULAR SUNLIT SANDY SEABED WITH SOFT ORGANIC DAPPLED CAUSTICS
  const bedGeo = new THREE.PlaneGeometry(84, 104, 64, 72);
  bedGeo.rotateX(-Math.PI * 0.5);
  bedGeo.translate(0, 0, -34);

  const posAttr = bedGeo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    posAttr.setY(i, getSeabedY(x, z));
  }
  bedGeo.computeVertexNormals();

  const seabedMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: {
      ...KELP_UNIFORMS,
      tSandColor: { value: SEABED_SCANS.sandColor },
      tSandNor:   { value: SEABED_SCANS.sandNor },
      tSandRough: { value: SEABED_SCANS.sandRough },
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
        vec3 sandMid  = texture(tSandColor, midUv + vec2(0.37, 0.61)).rgb;

        // Dual-scale real AmbientCG Ground054 fine granular sand + shell-hash grit
        vec3 sandUltra = texture(tSandColor, vWorldPos.xz * 2.85).rgb;
        float gritSpeck = sgNoise2(vWorldPos.xz * 14.5);
        float siltNoise = sgNoise2(vWorldPos.xz * 0.42 + vec2(4.2, -1.9));
        vec3 warmSand   = vec3(0.84, 0.76, 0.56);
        vec3 troughSilt = vec3(0.46, 0.44, 0.32);
        vec3 shadedBank = vec3(0.24, 0.32, 0.24);

        float cx = sin(vWorldPos.z * 0.085 + 0.45) * 1.85 + cos(vWorldPos.z * 0.042 - 0.8) * 0.95;
        float distFromPath = abs(vWorldPos.x - cx + (siltNoise - 0.5) * 2.4);
        float bankMask = smoothstep(1.3, 5.2, distFromPath);

        // Asymmetric wave-current sand ripples (warm sunlit crests + organic silt in troughs)
        float rippleWarp = sin(vWorldPos.x * 0.68 + vWorldPos.z * 0.16) * 1.6 + siltNoise * 1.9;
        float ripplePh = vWorldPos.z * 3.35 + rippleWarp;
        float rippleCrest = smoothstep(-0.35, 0.85, sin(ripplePh));
        float rippleSlope = (cos(ripplePh) + 0.32 * cos(ripplePh * 2.0)) * 0.52 * (1.0 - bankMask * 0.45);

        float canopyShadow = 1.0 - bankMask * 0.36;
        float dapple = 0.72 + 0.28 * sin(vWorldPos.x * 0.92 + uTime * 0.25) * cos(vWorldPos.z * 0.68 - uTime * 0.20);

        vec3 grainMix = mix(mix(sandFine, sandMid, 0.28), sandUltra, 0.46) * (0.86 + 0.28 * gritSpeck);
        vec3 rippledSand = mix(troughSilt, warmSand, rippleCrest);
        vec3 sandAlbedo = mix(rippledSand, shadedBank, bankMask * 0.42) * (0.42 + 0.76 * grainMix);

        // Seamless textured mossy-olive reef floor under seagrass patches
        float grassPatch = evalSeagrassPatchMask(vWorldPos.xz);
        float mottle = 0.62 + 0.72 * dot(sandUltra, vec3(0.333));
        vec3 greenTurf = evalSharedSeagrassTurfAlbedo(vWorldPos.xz) * mottle;
        vec3 albedo = mix(sandAlbedo, greenTurf, smoothstep(0.28, 0.56, grassPatch));

        vec3 nMap = texture(tSandNor, fineUv).xyz * 2.0 - 1.0;
        vec3 N = normalize(vNormal + vec3(nMap.x * 0.95, 0.0, nMap.y * 0.95 + rippleSlope));

        vec3 sunDir = getUnderSunDir();
        vec3 sunCol = evalBeerSun(vWorldPos.y);
        BakedGISample gi = sampleBakedGI(vWorldPos, N);
        float giSun = mix(0.42, 1.10, gi.sunTrans);
        float NdotL = max(dot(N, sunDir), 0.0);
        vec3 sunLight = sunCol * (0.06 + 0.84 * NdotL) * mix(canopyShadow, gi.sunTrans, 0.45) * dapple * uSunIntensity;
        vec3 bakedIndirect = gi.indirect * 0.44;

        // Sun-projected razor-sharp chromatic caustics dancing across coral sand & banks!
        vec3 caustRGB = sampleChromaticCaustics(vWorldPos, uTime);
        float caustFade = exp(-max(0.0, -vWorldPos.z - 2.0) * 0.024);
        vec3 causticLight = sunCol * caustRGB * (0.24 + 0.82 * (1.0 - bankMask)) * mix(canopyShadow, gi.sunTrans, 0.50) * giSun * caustFade * 1.25 * uSunIntensity;

        vec3 lit = albedo * (sunLight * mix(1.0, gi.ao, 0.65) + bakedIndirect + causticLight * mix(1.0, gi.ao, 0.55));
        fragColor = vec4(applyUnderwaterFog(lit, vWorldPos, cameraPosition), 1.0);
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
      tRockColor: { value: SEABED_SCANS.rockColor },
      tRockNor:   { value: SEABED_SCANS.rockNor },
      tRockRough: { value: SEABED_SCANS.rockRough },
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

      in vec3 vWorldPos;
      in vec3 vNormal;
      in vec3 vLocalPos;
      in vec3 vInstTint;
      out vec4 fragColor;

      void main() {
        vec3 nAbs = abs(normalize(vNormal));
        vec2 uv = (nAbs.y > 0.6) ? vWorldPos.xz * 1.45 : (nAbs.x > nAbs.z ? vWorldPos.zy * 1.45 : vWorldPos.xy * 1.45);

        vec3 scanCol = texture(tRockColor, uv).rgb;
        vec3 nMap = texture(tRockNor, uv).xyz * 2.0 - 1.0;
        float rough = texture(tRockRough, uv).r;

        vec3 N = normalize(vNormal + vec3(nMap.x * 0.85, nMap.y * 0.36, nMap.y * 0.85));
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 sunDir = getUnderSunDir();
        vec3 sunCol = evalBeerSun(vWorldPos.y);

        float lum = dot(scanCol, vec3(0.333));
        float crustN = sgNoise2(vWorldPos.xz * 2.2 + vec2(1.7, -3.1));
        vec3 rockBase = mix(vec3(0.052, 0.064, 0.068), vec3(0.24, 0.25, 0.22), smoothstep(0.15, 0.84, lum)) * vInstTint;
        float topMask = smoothstep(0.18, 0.82, N.y);
        vec3 mossDust = mix(vec3(0.14, 0.20, 0.08), vec3(0.30, 0.28, 0.17), smoothstep(0.45, 0.85, lum));
        vec3 albedo = mix(rockBase, mossDust, topMask * smoothstep(0.32, 0.72, crustN) * 0.50);
        float coralline = smoothstep(0.58, 0.82, sgNoise2(vWorldPos.xz * 4.8 + vWorldPos.y * 3.2)) * smoothstep(0.05, 0.65, N.y);
        albedo = mix(albedo, vec3(0.24, 0.12, 0.19), coralline * 0.34);

        // Sand-burial collar & deep grounded crevice AO right where boulders meet seabed
        float baseAO = smoothstep(-0.34, 0.54, vLocalPos.y);
        float sandCollar = smoothstep(0.12, -0.22, vLocalPos.y) * 0.42;
        albedo = mix(albedo, vec3(0.42, 0.40, 0.30), sandCollar);
        albedo *= (0.18 + 0.82 * baseAO);

        float NdotL = max(dot(N, sunDir), 0.0);
        vec3 H = normalize(sunDir + V);
        float spec = pow(max(dot(N, H), 0.0), mix(14.0, 38.0, 1.0 - rough)) * 0.18 * topMask;

        BakedGISample gi = sampleBakedGI(vWorldPos, N);
        float giSun = mix(0.46, 1.15, gi.sunTrans);
        vec3 sunLight = sunCol * (0.14 + 1.05 * NdotL) * giSun * uSunIntensity;
        // Downward-facing rock undersides catch warm sunlit coral-sand bounce!
        float underMask = smoothstep(0.30, -0.55, N.y);
        vec3 bakedIndirect = gi.indirect * 0.78 + gi.floorBounce * underMask * 0.52;

        float rockCaustGate = pow(max(dot(N, sunDir), 0.0), 1.35) * smoothstep(0.12, 0.72, N.y) * gi.ao;
        vec3 caustRGB = sampleChromaticCaustics(vWorldPos, uTime) * rockCaustGate * giSun;
        vec3 lit = albedo * (sunLight * mix(1.0, gi.ao, 0.74) + bakedIndirect + sunCol * caustRGB * 1.15 * uSunIntensity) + sunCol * vec3(0.92, 1.00, 0.96) * spec * giSun * uSunIntensity;
        fragColor = vec4(applyUnderwaterFog(lit, vWorldPos, cameraPosition), 1.0);
      }
    `,
  });

  const heroBoulders = [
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
        float alpha = exp(-r * r * 2.35) * 0.90;
        float distFade = exp(-max(0.0, length(vWorldPos - cameraPosition) - 10.0) * 0.035);
        fragColor = vec4(0.005, 0.018, 0.020, alpha * distFade);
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
  group.add(aoInst);

  // 4. DENSE MULTI-SCALE DARK PEBBLES & GRAVEL LITTERING THE CENTRAL CORRIDOR (340 stones!)
  const pebbleCount = 340;
  const pebbleGeo = createWeatheredRockGeometry(7, 5, 99);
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
  group.add(pebbleInst);

  return { group, heroBoulders, allBoulders: boulderData };
}
