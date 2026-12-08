import * as THREE from 'three';
import {
  KELP_UNIFORMS,
  UNDERWATER_GLSL_COMMON,
  getSeabedY,
  getCorridorCenterX,
  getSeagrassPatchMask,
  createRng,
} from './kelpConstants.js';
import { getBotanicalTextures } from './botanicalTextures.js';

// =========================================================================
// LUSH UNDERSTORY SEAWEEDS & MEADOW-LAKE 3D MODELED SEAGRASS — V7 UPGRADE
// 1. TRUE 3D MODELED V-FOLDED SEAGRASS (inspired by Meadow-Lake-Threejs!):
//    - Real 3D tapered curved blades with Dual-Strand Blade-Splitting shader
//    - 1:1 identical green root color + root normal matched to the green floor
//      turf underneath (`evalSharedSeagrassTurfAlbedo`) -> ZERO root seams!
// 2. Slender curling glossy plum-purple seaweed ribbons
// 3. Lush foreground corner magenta/crimson/rose branching macroalgae
// =========================================================================

function mergeGeometriesSimple(geos) {
  const positions = [];
  const uvs = [];
  const indices = [];
  let offset = 0;
  for (const g of geos) {
    const p = g.attributes.position;
    const u = g.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      positions.push(p.getX(i), p.getY(i), p.getZ(i));
      uvs.push(u.getX(i), u.getY(i));
    }
    const idx = g.index;
    if (idx) {
      for (let i = 0; i < idx.count; i++) indices.push(idx.getX(i) + offset);
    }
    offset += p.count;
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  merged.setIndex(indices);
  merged.computeVertexNormals();
  return merged;
}

// TRUE 3D MODELED V-FOLDED CURVED SEAGRASS CLUMP (6 real 3D arched blades × 4 segs = 48 tris/clump)
// With Meadow-Lake-Threejs Dual-Strand Blade-Splitting shader -> reads as 12+ silky 3D blades per clump!
function create3DModeledSeagrassClumpGeo() {
  const rng = createRng(7071);
  const blades = [];
  const bladeCount = 6;
  const segs = 4;

  for (let b = 0; b < bladeCount; b++) {
    const yaw = (b / bladeCount) * Math.PI * 2 + (rng() - 0.5) * 0.55;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const r = 0.02 + rng() * 0.14;
    const ox = Math.cos(yaw) * r;
    const oz = Math.sin(yaw) * r;
    const h = 0.36 + rng() * 0.34;
    const baseW = 0.022 + rng() * 0.014;
    const arch = 0.28 + rng() * 0.32;
    const leanX = (rng() - 0.5) * 0.16;

    const positions = [], uvs = [], indices = [];
    for (let iy = 0; iy <= segs; iy++) {
      const v = iy / segs; // 0 = root, 1 = tapered tip
      // Smooth botanical taper to fine tip
      const halfW = baseW * 0.5 * (1.0 - Math.pow(v, 1.45) * 0.92);
      const y = Math.sin(v * Math.PI * 0.52) * h;
      const bendZ = arch * v * v * h;
      const bendX = leanX * v * v * h;

      for (let ix = 0; ix < 2; ix++) {
        const s = ix === 0 ? -1.0 : 1.0;
        const lx = s * halfW + bendX;
        const lz = bendZ;
        const wx = lx * cy - lz * sy + ox;
        const wz = lx * sy + lz * cy + oz;
        positions.push(wx, y, wz);
        uvs.push(ix, v);
      }
    }
    for (let iy = 0; iy < segs; iy++) {
      const a = iy * 2;
      indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setIndex(indices);
    blades.push(g);
  }
  return mergeGeometriesSimple(blades);
}

// Curved crossed-card cluster for finely branching red/magenta algae
function createCurvedClusterGeo(width, height, cardCount = 3, arch = 0.20, ySegs = 4) {
  const cards = [];
  for (let c = 0; c < cardCount; c++) {
    const yaw = (c / cardCount) * Math.PI + (c % 2 === 0 ? 0.14 : -0.14);
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const positions = [], uvs = [], indices = [];

    for (let iy = 0; iy <= ySegs; iy++) {
      const v = iy / ySegs;
      const y = v * height;
      const bendZ = arch * v * v * height;
      for (let ix = 0; ix < 2; ix++) {
        const s = ix === 0 ? -0.5 : 0.5;
        const lx = s * width;
        const wx = lx * cy - bendZ * sy;
        const wz = lx * sy + bendZ * cy;
        positions.push(wx, y, wz);
        uvs.push(ix, v);
      }
    }
    for (let iy = 0; iy < ySegs; iy++) {
      const a = iy * 2;
      indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setIndex(indices);
    cards.push(g);
  }
  return mergeGeometriesSimple(cards);
}

function createPurpleRibbonClusterGeo() {
  const rng = createRng(202);
  const cards = [];
  for (let c = 0; c < 4; c++) {
    const yaw = (c / 4) * Math.PI * 2 + (rng() - 0.5) * 0.55;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const h = 1.35 + rng() * 0.80;
    const w = 0.28 + rng() * 0.10;
    const arch = 0.48 + rng() * 0.28;
    const r = 0.05 + rng() * 0.12;
    const ox = Math.cos(yaw) * r, oz = Math.sin(yaw) * r;
    const ySegs = 7;
    const positions = [], uvs = [], indices = [];

    for (let iy = 0; iy <= ySegs; iy++) {
      const v = iy / ySegs;
      const y = Math.sin(v * Math.PI * 0.52) * h;
      const bendZ = arch * Math.pow(v, 1.65) * h;
      const tw = (c % 2 === 0 ? 1 : -1) * v * 1.55;
      const ct = Math.cos(tw), st = Math.sin(tw);
      for (let ix = 0; ix < 2; ix++) {
        const s = ix === 0 ? -0.5 : 0.5;
        const lx = s * w;
        const rx = lx * ct;
        const rz = lx * st + bendZ;
        positions.push(rx * cy - rz * sy + ox, y, rx * sy + rz * cy + oz);
        uvs.push(ix, v);
      }
    }
    for (let iy = 0; iy < ySegs; iy++) {
      const a = iy * 2;
      indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setIndex(indices);
    cards.push(g);
  }
  return mergeGeometriesSimple(cards);
}

function createTexturedSeaweedMaterial(texture, sssColor, swayAmp, freq, specStr = 0.18, tintMul = [1, 1, 1]) {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.DoubleSide,
    uniforms: {
      ...KELP_UNIFORMS,
      tFlora:    { value: texture },
      uSssColor: { value: new THREE.Color(sssColor) },
      uSwayAmp:  { value: swayAmp },
      uFreq:     { value: freq },
      uSpecStr:  { value: specStr },
      uTintMul:  { value: new THREE.Vector3(...tintMul) },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uCurrentStr;
      uniform float uSwayAmp;
      uniform float uFreq;
      attribute float aPhase;

      out vec3 vWorldPos;
      out vec3 vNormal;
      out vec2 vUv;
      out vec3 vInstTint;

      void main() {
        vUv = uv;
        #ifdef USE_INSTANCING_COLOR
          vInstTint = instanceColor;
        #else
          vInstTint = vec3(1.0);
        #endif

        vec3 lp = position;
        float flex = uv.y * uv.y;
        lp.x += sin(uTime * uFreq + aPhase + uv.y * 2.4) * uSwayAmp * flex * uCurrentStr;
        lp.z += cos(uTime * (uFreq * 0.82) + aPhase * 1.3 + uv.y * 1.9) * uSwayAmp * 0.65 * flex * uCurrentStr;

        mat4 instM = modelMatrix * instanceMatrix;
        vec4 wp = instM * vec4(lp, 1.0);
        vWorldPos = wp.xyz;
        vNormal = normalize(mat3(instM) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}
      uniform sampler2D tFlora;
      uniform vec3 uSssColor;
      uniform float uSpecStr;
      uniform vec3 uTintMul;

      in vec3 vWorldPos;
      in vec3 vNormal;
      in vec2 vUv;
      in vec3 vInstTint;
      out vec4 fragColor;

      void main() {
        vec4 tex = texture(tFlora, vUv);
        if (tex.a < 0.38) discard;

        vec3 N = normalize(vNormal);
        if (!gl_FrontFacing) N = -N;
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 shadeN = normalize(mix(N, vec3(0.0, 1.0, 0.0), 0.36));

        vec3 albedo = tex.rgb * uTintMul * vInstTint;
        float rootAO = smoothstep(0.0, 0.38, vUv.y);
        albedo *= (0.18 + 0.82 * rootAO);

        float wrapL = max(0.0, (dot(shadeN, uSunDir) + 0.28) / 1.28);
        float backLight = pow(clamp(dot(V, -uSunDir) * 0.5 + 0.5, 0.0, 1.0), 2.2);
        float rim = pow(1.0 - max(dot(N, V), 0.0), 2.2);

        vec3 H = normalize(uSunDir + V);
        float spec = pow(max(dot(N, H), 0.0), 28.0) * uSpecStr;

        vec3 sunDirect = vec3(1.10, 0.98, 0.76) * wrapL * uSunIntensity;
        vec3 ambient = mix(vec3(0.03, 0.09, 0.10), vec3(0.14, 0.32, 0.32), shadeN.y * 0.5 + 0.5) * 0.38;
        vec3 sss = uSssColor * (0.20 + 0.48 * backLight + 0.34 * rim) * smoothstep(0.20, 0.95, vUv.y) * uSunIntensity;

        vec3 lit = albedo * (sunDirect + ambient) + sss + vec3(0.86, 0.94, 0.90) * spec;
        fragColor = vec4(applyUnderwaterFog(lit, vWorldPos, cameraPosition), 1.0);
      }
    `,
  });
}

export function createUnderstorySeaweeds(stalks, heroBoulders) {
  const group = new THREE.Group();
  const rng = createRng(559922);
  const botTex = getBotanicalTextures();
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();

  // -----------------------------------------------------------------------
  // 1. MEADOW-LAKE-STYLE 3D MODELED SEAGRASS (1:1 ROOT-TO-GREEN-FLOOR MATCH!)
  //    560 3D clumps × 6 real 3D curved blades × dual-strand split = 6,720+ 3D blades!
  // -----------------------------------------------------------------------
  const grassGeo = create3DModeledSeagrassClumpGeo();
  const grassMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.DoubleSide,
    uniforms: { ...KELP_UNIFORMS },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uCurrentStr;
      attribute float aPhase;

      out vec3 vWorldPos;
      out vec3 vNormal;
      out vec2 vUv;
      out vec3 vInstTint;

      void main() {
        vUv = uv;
        #ifdef USE_INSTANCING_COLOR
          vInstTint = instanceColor;
        #else
          vInstTint = vec3(1.0);
        #endif

        vec3 lp = position;
        float flex = uv.y * uv.y;
        lp.x += sin(uTime * 1.45 + aPhase + uv.y * 2.5) * 0.13 * flex * uCurrentStr;
        lp.z += cos(uTime * 1.18 + aPhase * 1.3 + uv.y * 2.0) * 0.09 * flex * uCurrentStr;

        mat4 instM = modelMatrix * instanceMatrix;
        vec4 wp = instM * vec4(lp, 1.0);
        vWorldPos = wp.xyz;
        vNormal = normalize(mat3(instM) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}

      in vec3 vWorldPos;
      in vec3 vNormal;
      in vec2 vUv;
      in vec3 vInstTint;
      out vec4 fragColor;

      void main() {
        vec3 N = normalize(vNormal);
        if (!gl_FrontFacing) N = -N;
        vec3 V = normalize(cameraPosition - vWorldPos);

        // Meadow-Lake-Threejs 1:1 Root-to-Floor Normal Blend (root matches seabed normal, tip uses 3D blade normal!)
        float rootNormBlend = smoothstep(0.14, 0.44, vUv.y);
        vec3 shadeN = normalize(mix(vec3(0.0, 1.0, 0.0), normalize(mix(vec3(0.0, 1.0, 0.0), N, 0.45)), rootNormBlend));

        // 1:1 EXACT SHARED GREEN TURF ALBEDO at root (h = 0..0.28) -> sunlit olive-green tips!
        vec3 exactFloorGreen = evalSharedSeagrassTurfAlbedo(vWorldPos.xz);
        vec3 tipCol = exactFloorGreen * vec3(1.32, 1.30, 1.05) * vInstTint;

        // Meadow-Lake-Threejs Dual-Strand Perceptual Blade-Splitting Trick!
        float sgU = max(0.0, 1.0 - abs(vUv.x - 0.50) * 6.5);
        float splitGroove = sgU * sgU * smoothstep(0.08, 0.42, vUv.y);
        float strandSide = smoothstep(0.42, 0.58, vUv.x);
        vec3 dualTint = mix(vec3(0.92, 0.99, 0.96), vec3(1.05, 1.03, 0.94), strandSide);

        float rootColorBlend = smoothstep(0.12, 0.52, vUv.y);
        vec3 albedo = mix(exactFloorGreen, tipCol * dualTint * (1.0 - splitGroove * 0.22), rootColorBlend);

        // Match seabed canopy shadow & organic caustics 1:1 at root so seam completely disappears!
        float cx = sin(vWorldPos.z * 0.055 + 0.35) * 0.75 + cos(vWorldPos.z * 0.028) * 0.25;
        float bankMask = smoothstep(1.5, 4.8, abs(vWorldPos.x - cx));
        float canopyShadow = 1.0 - bankMask * 0.72;
        float dapple = 0.66 + 0.34 * sin(vWorldPos.x * 0.92 + uTime * 0.25) * cos(vWorldPos.z * 0.68 - uTime * 0.20);

        float NdotL = max(dot(shadeN, uSunDir), 0.0);
        vec3 sunDirect = vec3(1.10, 1.00, 0.78) * (0.28 + 0.84 * NdotL) * canopyShadow * dapple * uSunIntensity;
        vec3 hemiAmbient = mix(vec3(0.05, 0.13, 0.14), vec3(0.16, 0.40, 0.40), shadeN.y * 0.5 + 0.5) * 0.38;

        // Warm honey-olive backlit SSS + wet cuticle sheen on upper 3D blade arcs
        float backLight = pow(clamp(dot(V, -uSunDir) * 0.5 + 0.5, 0.0, 1.0), 2.2);
        vec3 sss = vec3(0.58, 0.72, 0.24) * (0.14 + 0.38 * backLight) * smoothstep(0.32, 0.98, vUv.y) * canopyShadow * uSunIntensity;
        vec3 H = normalize(uSunDir + V);
        float spec = pow(max(dot(shadeN, H), 0.0), 24.0) * 0.18 * smoothstep(0.35, 0.95, vUv.y);

        float caust = sampleOrganicCaustics(vWorldPos, uTime);
        float caustFade = exp(-max(0.0, -vWorldPos.z - 2.0) * 0.032);
        vec3 causticLight = vec3(0.86, 0.96, 0.82) * caust * (0.24 + 0.85 * (1.0 - bankMask)) * caustFade * 0.52;

        vec3 lit = albedo * (sunDirect + hemiAmbient + causticLight) + sss + vec3(0.84, 0.94, 0.86) * spec;
        fragColor = vec4(applyUnderwaterFog(lit, vWorldPos, cameraPosition), 1.0);
      }
    `,
  });

  // Spawn 560 3D seagrass clumps strictly inside the green turf patches (`getSeagrassPatchMask > 0.32`)!
  const grassSpots = [];
  // Hero foreground corners first (broad lush arching eelgrass framing bottom-left & right!)
  for (let i = 0; i < 36; i++) {
    const side = i < 20 ? -1 : 1;
    const x = side * (2.0 + rng() * 3.0);
    const z = 7.4 + rng() * 3.8;
    grassSpots.push({ x, z, sx: 1.15 + rng() * 0.65, sy: 1.25 + rng() * 0.85 });
  }
  let attempts = 0;
  while (grassSpots.length < 560 && attempts < 5000) {
    attempts++;
    const z = 11.2 - rng() * 38.0;
    const cx = getCorridorCenterX(z);
    const x = cx + (rng() - 0.5) * 18.0;
    const mask = getSeagrassPatchMask(x, z);
    if (mask > 0.34 && rng() < mask * 1.15) {
      const s = 0.62 + mask * 0.55 + rng() * 0.45;
      grassSpots.push({ x, z, sx: s, sy: s * (0.78 + rng() * 0.55) });
    }
  }

  const grassCount = grassSpots.length;
  const grassInst = new THREE.InstancedMesh(grassGeo, grassMat, grassCount);
  const grassPhases = new Float32Array(grassCount);

  for (let i = 0; i < grassCount; i++) {
    const g = grassSpots[i];
    const y = getSeabedY(g.x, g.z) - 0.035; // Rooted below seabed
    dummy.position.set(g.x, y, g.z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(g.sx, g.sy, g.sx);
    dummy.updateMatrix();
    grassInst.setMatrixAt(i, dummy.matrix);
    grassPhases[i] = rng() * Math.PI * 2;
    tint.setRGB(0.88 + rng() * 0.24, 0.92 + rng() * 0.18, 0.82 + rng() * 0.20);
    grassInst.setColorAt(i, tint);
  }
  grassGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(grassPhases, 1));
  grassInst.instanceMatrix.needsUpdate = true;
  if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
  grassInst.frustumCulled = false;
  grassInst.matrixAutoUpdate = false;
  grassInst.updateMatrix();
  group.add(grassInst);

  // -----------------------------------------------------------------------
  // 2. SLENDER CURLING TRANSLUCENT PLUM RIBBONS
  // -----------------------------------------------------------------------
  const purpleGeo = createPurpleRibbonClusterGeo();
  const purpleMat = createTexturedSeaweedMaterial(botTex.purpleRibbon, '#521c44', 0.24, 1.05, 0.22, [0.68, 0.58, 0.72]);
  const purpleSpots = [];

  for (const st of stalks) {
    if (st.z < -22.0) continue;
    const n = st.z > -2.0 ? 2 : 1;
    for (let k = 0; k < n; k++) {
      const ang = rng() * Math.PI * 2;
      const dist = 0.45 + rng() * 1.15;
      const px = st.x + Math.cos(ang) * dist;
      const pz = st.z + Math.sin(ang) * dist;
      if (Math.abs(px - getCorridorCenterX(pz)) < 2.45) continue;
      purpleSpots.push({
        x: px, z: pz,
        scale: (st.z > 2.0 ? 0.92 : 0.82) + rng() * 0.34,
      });
    }
  }
  const purpleCount = Math.min(64, purpleSpots.length);
  const purpleInst = new THREE.InstancedMesh(purpleGeo, purpleMat, purpleCount);
  const purplePhases = new Float32Array(purpleCount);

  for (let i = 0; i < purpleCount; i++) {
    const p = purpleSpots[i];
    const y = getSeabedY(p.x, p.z) - 0.08;
    dummy.position.set(p.x, y, p.z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(p.scale, p.scale * (0.86 + rng() * 0.30), p.scale);
    dummy.updateMatrix();
    purpleInst.setMatrixAt(i, dummy.matrix);
    purplePhases[i] = rng() * Math.PI * 2;
    tint.setRGB(0.84 + rng() * 0.24, 0.78 + rng() * 0.18, 0.86 + rng() * 0.24);
    purpleInst.setColorAt(i, tint);
  }
  purpleGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(purplePhases, 1));
  purpleInst.instanceMatrix.needsUpdate = true;
  if (purpleInst.instanceColor) purpleInst.instanceColor.needsUpdate = true;
  purpleInst.frustumCulled = false;
  purpleInst.matrixAutoUpdate = false;
  purpleInst.updateMatrix();
  group.add(purpleInst);

  // -----------------------------------------------------------------------
  // 3. LUSH FOREGROUND CORNER MAGENTA / CRIMSON / ROSE LEAFY ALGAE
  // -----------------------------------------------------------------------
  const redGeo = createCurvedClusterGeo(0.68, 0.56, 3, 0.18, 3);
  const redMat = createTexturedSeaweedMaterial(botTex.redAlgae, '#9a324e', 0.08, 1.35, 0.16, [0.76, 0.68, 0.74]);
  const redSpots = [];

  const heroRedAnchors = [
    { x: -3.2, z: 10.6, s: 1.45 }, { x: -2.6, z: 10.2, s: 1.25 }, { x: -3.8, z: 9.8, s: 1.40 },
    { x: -4.2, z:  9.1, s: 1.35 }, { x: -2.9, z:  8.4, s: 1.15 }, { x: -3.5, z: 5.2, s: 1.00 },
    { x:  3.1, z: 10.5, s: 1.42 }, { x:  2.5, z: 10.1, s: 1.20 }, { x:  3.7, z: 9.6, s: 1.38 },
    { x:  4.2, z:  8.8, s: 1.30 }, { x:  2.8, z:  8.0, s: 1.10 }, { x:  2.9, z: 4.6, s: 0.96 },
    { x: -2.5, z:  1.4, s: 0.92 }, { x:  2.8, z:  0.8, s: 0.94 },
    { x: -2.8, z: -4.4, s: 0.88 }, { x:  3.0, z: -5.2, s: 0.90 },
  ];
  for (const a of heroRedAnchors) {
    for (let k = 0; k < 3; k++) {
      redSpots.push({
        x: a.x + (rng() - 0.5) * 0.72,
        z: a.z + (rng() - 0.5) * 0.72,
        scale: a.s * (0.72 + rng() * 0.42),
      });
    }
  }
  for (const b of heroBoulders) {
    if (Math.abs(b.x - getCorridorCenterX(b.z)) < 2.2) continue;
    for (let k = 0; k < 2; k++) {
      const ang = rng() * Math.PI * 2;
      redSpots.push({
        x: b.x + Math.cos(ang) * (b.sx * 0.82 + 0.14),
        z: b.z + Math.sin(ang) * (b.sz * 0.82 + 0.14),
        scale: 0.62 + rng() * 0.48,
      });
    }
  }

  const redCount = Math.min(96, redSpots.length);
  const redInst = new THREE.InstancedMesh(redGeo, redMat, redCount);
  const redPhases = new Float32Array(redCount);

  for (let i = 0; i < redCount; i++) {
    const r = redSpots[i];
    const y = getSeabedY(r.x, r.z) - 0.05;
    dummy.position.set(r.x, y, r.z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.setScalar(r.scale);
    dummy.updateMatrix();
    redInst.setMatrixAt(i, dummy.matrix);
    redPhases[i] = rng() * Math.PI * 2;
    const hueShift = rng();
    if (hueShift < 0.38) tint.setRGB(1.06, 0.76, 0.78);
    else if (hueShift < 0.74) tint.setRGB(0.98, 0.84, 0.94);
    else tint.setRGB(0.86, 0.70, 1.00);
    redInst.setColorAt(i, tint);
  }
  redGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(redPhases, 1));
  redInst.instanceMatrix.needsUpdate = true;
  if (redInst.instanceColor) redInst.instanceColor.needsUpdate = true;
  redInst.frustumCulled = false;
  redInst.matrixAutoUpdate = false;
  redInst.updateMatrix();
  group.add(redInst);

  // 4. SUBTLE SEAFOAM-MINT REEF ACCENTS
  const mintMat = createTexturedSeaweedMaterial(botTex.redAlgae, '#82d6be', 0.05, 1.15, 0.18, [0.48, 1.18, 1.02]);
  const mintAnchors = [
    { x:  1.75, z: 9.8, s: 0.64 },
    { x: -2.45, z: 6.2, s: 0.48 },
    { x:  3.05, z: 4.2, s: 0.50 },
    { x: -3.20, z: 2.8, s: 0.46 },
  ];
  const mintCount = 10;
  const mintGeo = redGeo.clone();
  const mintInst = new THREE.InstancedMesh(mintGeo, mintMat, mintCount);
  const mintPhases = new Float32Array(mintCount);
  for (let i = 0; i < mintCount; i++) {
    let x, z, s;
    if (i < mintAnchors.length) {
      x = mintAnchors[i].x; z = mintAnchors[i].z; s = mintAnchors[i].s;
    } else {
      const side = i % 2 === 0 ? -1 : 1;
      z = 7.0 - rng() * 18.0;
      x = getCorridorCenterX(z) + side * (2.5 + rng() * 3.0);
      s = 0.36 + rng() * 0.32;
    }
    const y = getSeabedY(x, z) - 0.03;
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.setScalar(s);
    dummy.updateMatrix();
    mintInst.setMatrixAt(i, dummy.matrix);
    mintPhases[i] = rng() * Math.PI * 2;
    tint.setRGB(0.88 + rng() * 0.14, 0.94 + rng() * 0.10, 0.92 + rng() * 0.10);
    mintInst.setColorAt(i, tint);
  }
  mintGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(mintPhases, 1));
  mintInst.instanceMatrix.needsUpdate = true;
  if (mintInst.instanceColor) mintInst.instanceColor.needsUpdate = true;
  mintInst.frustumCulled = false;
  mintInst.matrixAutoUpdate = false;
  mintInst.updateMatrix();
  group.add(mintInst);

  return { group };
}
