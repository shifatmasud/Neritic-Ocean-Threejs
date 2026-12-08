import * as THREE from 'three';
import {
  SURFACE_Y,
  KELP_UNIFORMS,
  UNDERWATER_GLSL_COMMON,
  getSeabedY,
  getCorridorCenterX,
  createRng,
} from './kelpConstants.js';
import { getBotanicalTextures } from './botanicalTextures.js';

// =========================================================================
// GIANT KELP FOREST (Macrocystis pyrifera) — V6 COLUMNAR GOLDEN PLUMES
// Tight upward-sweeping (20-35 deg off vertical) corrugated golden-ochre
// fronds hugging sinuous entwined stipes, NO artificial base black blobs,
// warm golden-amber backlit SSS & wet specular sheen!
// =========================================================================

// Smooth undulating upward-sweeping kelp frond (7x2 = 28 smooth tris)
function createKelpBladeGeometry(lenSegs = 7, widSegs = 2) {
  const cols = widSegs + 1;
  const rows = lenSegs + 1;
  const positions = [];
  const uvs = [];
  const indices = [];

  for (let iy = 0; iy < rows; iy++) {
    const v = iy / lenSegs;
    const lengthCoord = v * 1.48;
    // Graceful buoyant upward curve with gentle outward-curling ruffled tip!
    const archY = Math.sin(v * Math.PI * 0.72) * 0.34 - Math.pow(v, 2.4) * 0.16;
    const sideS = Math.sin(v * Math.PI * 1.55) * 0.12;
    const twistAngle = Math.sin(v * Math.PI * 1.45) * 0.56;

    for (let ix = 0; ix < cols; ix++) {
      const u = ix / widSegs;
      const s = (u - 0.5) * 2.0;

      // Tight natural Macrocystis ribbon width (40% less horizontal splay than v5!)
      const halfW = 0.155;
      const localX = s * halfW;

      const edgeMask = s * s;
      const ruffle = Math.sin(v * 18.0 + s * 1.5) * 0.044 * edgeMask;
      const midribFold = (1.0 - edgeMask) * -0.020;

      const ct = Math.cos(twistAngle);
      const st = Math.sin(twistAngle);
      const yOff = ruffle + midribFold;
      const rx = localX * ct - yOff * st + sideS;
      const ry = localX * st + yOff * ct;

      positions.push(rx, archY + ry, lengthCoord);
      uvs.push(u, v);
    }
  }

  for (let iy = 0; iy < lenSegs; iy++) {
    for (let ix = 0; ix < widSegs; ix++) {
      const a = iy * cols + ix;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createPneumatocystGeometry() {
  const pts = [
    new THREE.Vector2(0.003, 0.00),
    new THREE.Vector2(0.012, 0.018),
    new THREE.Vector2(0.023, 0.046),
    new THREE.Vector2(0.026, 0.072),
    new THREE.Vector2(0.017, 0.096),
    new THREE.Vector2(0.004, 0.110),
  ];
  const geo = new THREE.LatheGeometry(pts, 7);
  geo.rotateX(Math.PI * 0.5);
  geo.computeVertexNormals();
  return geo;
}

function createStipeGeometry() {
  const geo = new THREE.CylinderGeometry(0.012, 0.026, 1.0, 7, 14, false);
  geo.translate(0, 0.5, 0);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const x = pos.getX(i) + Math.sin(y * Math.PI * 2.1) * 0.14 * y;
    const z = pos.getZ(i) + Math.cos(y * Math.PI * 1.7) * 0.12 * y;
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

const KELP_SWAY_GLSL = /* glsl */ `
  vec3 computeKelpSway(float heightFrac, float phase, float time, float curStr) {
    float flex = pow(clamp(heightFrac, 0.0, 1.2), 1.35);
    float sx = sin(time * 0.85 + phase + heightFrac * 2.5) * 0.28
             + sin(time * 1.40 + phase * 1.7 + heightFrac * 4.0) * 0.08;
    float sz = cos(time * 0.72 + phase * 1.3 + heightFrac * 2.0) * 0.18;
    return vec3(sx, 0.0, sz) * flex * curStr;
  }
`;

export function createGiantKelpForest() {
  const group = new THREE.Group();
  const rng = createRng(774411);
  const botTex = getBotanicalTextures();

  // Organically staggered kelp columns matching reference composition!
  const stalks = [
    // Foreground left framing columns
    { x: -5.15, z:  9.2, scale: 1.16, tier: 0, phase: 0.4, strands: 2 },
    { x: -2.95, z:  8.0, scale: 1.22, tier: 0, phase: 1.6, strands: 2 },
    { x: -4.85, z:  3.8, scale: 1.10, tier: 0, phase: 2.8, strands: 2 },
    { x: -2.45, z:  1.9, scale: 1.14, tier: 0, phase: 4.1, strands: 2 },

    // Foreground right framing columns
    { x:  4.65, z:  9.0, scale: 1.22, tier: 0, phase: 1.1, strands: 2 },
    { x:  3.35, z:  5.4, scale: 1.15, tier: 0, phase: 2.3, strands: 2 },
    { x:  5.10, z:  1.6, scale: 1.08, tier: 0, phase: 3.5, strands: 2 },
    { x:  2.70, z: -0.4, scale: 1.12, tier: 0, phase: 5.0, strands: 2 },

    // Midground avenue columns
    { x: -5.9,  z: -2.2, scale: 1.04, tier: 0, phase: 0.9, strands: 1 },
    { x: -3.1,  z: -4.4, scale: 1.08, tier: 0, phase: 2.2, strands: 2 },
    { x: -6.5,  z: -7.6, scale: 1.02, tier: 0, phase: 3.7, strands: 1 },
    { x: -3.5,  z: -11.2, scale: 1.02, tier: 0, phase: 5.2, strands: 1 },
    { x: -5.4,  z: -15.4, scale: 0.98, tier: 0, phase: 1.4, strands: 1 },
    { x: -2.8,  z: -18.8, scale: 0.95, tier: 0, phase: 2.9, strands: 1 },

    { x:  5.7,  z: -3.6, scale: 1.04, tier: 0, phase: 1.8, strands: 1 },
    { x:  3.5,  z: -6.1, scale: 1.06, tier: 0, phase: 3.1, strands: 2 },
    { x:  6.4,  z: -9.2, scale: 1.02, tier: 0, phase: 4.6, strands: 1 },
    { x:  3.8,  z: -12.4, scale: 1.00, tier: 0, phase: 0.5, strands: 1 },
    { x:  5.1,  z: -16.2, scale: 0.98, tier: 0, phase: 2.1, strands: 1 },
    { x:  3.1,  z: -19.5, scale: 0.95, tier: 0, phase: 3.8, strands: 1 },
  ];

  // Extra outer-flank columns to pack left & right frame edges with layered kelp depth!
  const outerFlanks = [
    { x: -7.2, z:  4.2, scale: 1.08, tier: 1, phase: 0.7, strands: 1 },
    { x: -8.6, z:  0.5, scale: 1.05, tier: 1, phase: 2.1, strands: 1 },
    { x: -7.8, z: -5.5, scale: 1.02, tier: 1, phase: 3.4, strands: 1 },
    { x: -9.4, z: -11.0, scale: 0.98, tier: 1, phase: 4.8, strands: 1 },
    { x: -8.2, z: -16.5, scale: 0.95, tier: 1, phase: 1.3, strands: 1 },
    { x:  7.1, z:  4.0, scale: 1.08, tier: 1, phase: 1.5, strands: 1 },
    { x:  8.5, z:  0.2, scale: 1.05, tier: 1, phase: 2.9, strands: 1 },
    { x:  7.9, z: -5.8, scale: 1.02, tier: 1, phase: 4.2, strands: 1 },
    { x:  9.3, z: -11.5, scale: 0.98, tier: 1, phase: 0.4, strands: 1 },
    { x:  8.4, z: -17.0, scale: 0.95, tier: 1, phase: 2.6, strands: 1 },
  ];
  stalks.push(...outerFlanks);
  for (let i = 0; i < 24; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const z = -20.5 - rng() * 32.0;
    const cx = getCorridorCenterX(z);
    const distFromCenter = (i < 6) ? (3.0 + rng() * 3.5) : (4.0 + rng() * 11.5);
    stalks.push({
      x: cx + side * distFromCenter,
      z,
      scale: 0.86 + rng() * 0.30,
      tier: 1,
      phase: rng() * Math.PI * 2,
      strands: 1,
    });
  }

  const stipeList = [];
  for (const st of stalks) {
    const count = st.strands || 1;
    for (let s = 0; s < count; s++) {
      const ang = s * 2.7 + st.phase;
      const rad = count > 1 ? 0.14 : 0.0;
      const x = st.x + Math.cos(ang) * rad;
      const z = st.z + Math.sin(ang) * rad;
      const baseY = getSeabedY(x, z) - 0.25;
      const height = (SURFACE_Y + 0.45 - baseY) * (0.95 + rng() * 0.07);
      stipeList.push({
        x, y: baseY, z,
        height,
        scale: st.scale,
        tier: st.tier,
        phase: st.phase + s * 0.35,
      });
    }
  }

  // 1. SLENDER SINUOUS STIPES
  const stipeGeo = createStipeGeometry();
  const stipePhaseAttr = new Float32Array(stipeList.length);
  const stipeMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { ...KELP_UNIFORMS },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uCurrentStr;
      attribute float aPhase;
      out vec3 vWorldPos;
      out vec3 vNormal;
      out float vH;
      ${KELP_SWAY_GLSL}
      void main() {
        vH = position.y;
        mat4 instM = modelMatrix * instanceMatrix;
        vec4 wp = instM * vec4(position, 1.0);
        wp.xyz += computeKelpSway(vH, aPhase, uTime, uCurrentStr);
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
      in float vH;
      out vec4 fragColor;
      void main() {
        vec3 N = normalize(vNormal);
        float NdotL = max(dot(N, uSunDir), 0.0);
        vec3 baseCol = mix(vec3(0.14, 0.12, 0.03), vec3(0.42, 0.34, 0.08), smoothstep(0.0, 0.92, vH));
        vec3 lit = baseCol * (0.30 + 0.80 * NdotL) * uSunIntensity;
        fragColor = vec4(applyUnderwaterFog(lit, vWorldPos, cameraPosition), 1.0);
      }
    `,
  });

  const stipeInst = new THREE.InstancedMesh(stipeGeo, stipeMat, stipeList.length);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < stipeList.length; i++) {
    const s = stipeList[i];
    dummy.position.set(s.x, s.y, s.z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(s.scale, s.height, s.scale);
    dummy.updateMatrix();
    stipeInst.setMatrixAt(i, dummy.matrix);
    stipePhaseAttr[i] = s.phase;
  }
  stipeGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(stipePhaseAttr, 1));
  stipeInst.instanceMatrix.needsUpdate = true;
  stipeInst.frustumCulled = false;
  stipeInst.matrixAutoUpdate = false;
  stipeInst.updateMatrix();
  group.add(stipeInst);

  // 2. TIGHT UPWARD-SWEEPING (20-35 DEG OFF VERTICAL) GOLDEN-OCHRE KELP PLUMES!
  const heroBlades = [];
  const farBlades = [];
  const bladders = [];

  for (const s of stipeList) {
    const isHero = s.tier === 0;
    const bladeCount = isHero ? 54 : 22;
    const goldenAngle = 2.3999632;

    for (let b = 0; b < bladeCount; b++) {
      const frac = 0.04 + (b / (bladeCount - 1)) * 0.94;
      const y = s.y + frac * s.height;
      const stipeOffX = Math.sin(frac * Math.PI * 2.1) * 0.14 * frac * s.scale;
      const stipeOffZ = Math.cos(frac * Math.PI * 1.7) * 0.12 * frac * s.scale;

      const yaw = b * goldenAngle + s.phase * 2.0 + (rng() - 0.5) * 0.45;
      // Tight upward-sweeping plume: 20-35 deg off vertical (-0.96 to -1.20 rad) with subtle organic variation!
      const pitch = -0.98 - frac * 0.14 + (rng() - 0.5) * 0.32;
      const roll = (rng() - 0.5) * 0.85;

      const lenScale = s.scale * (0.72 + Math.sin(frac * Math.PI * 0.9) * 0.44) * (0.80 + rng() * 0.36);
      const widScale = s.scale * (0.84 + rng() * 0.34);

      const entry = {
        x: s.x + stipeOffX,
        y,
        z: s.z + stipeOffZ,
        yaw, pitch, roll,
        sx: widScale,
        sy: widScale,
        sz: lenScale,
        hFrac: frac,
        phase: s.phase,
        tintVar: rng(),
      };

      if (isHero) {
        heroBlades.push(entry);
        if (s.z > -3.0 && b % 5 === 0 && bladders.length < 180) {
          bladders.push(entry);
        }
      } else {
        farBlades.push(entry);
      }
    }
  }

  const bladeMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.DoubleSide,
    uniforms: {
      ...KELP_UNIFORMS,
      tKelpBlade: { value: botTex.kelpBlade },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uCurrentStr;
      attribute vec4 aKelpData;

      out vec3 vWorldPos;
      out vec3 vNormal;
      out vec2 vUv;
      out float vHFrac;
      out float vTint;
      ${KELP_SWAY_GLSL}

      void main() {
        vUv = uv;
        vHFrac = aKelpData.x;
        vTint = aKelpData.z;
        float phase = aKelpData.y;
        float bSeed = aKelpData.w;

        vec3 lp = position;
        float flutter = sin(uTime * 1.80 + phase * 2.0 + bSeed * 6.28 - uv.y * 4.5) * 0.075 * uv.y * uv.y * uCurrentStr;
        float crossWave = cos(uTime * 1.25 + bSeed * 4.1 - uv.y * 3.0) * 0.045 * uv.y * uCurrentStr;
        lp.y += flutter;
        lp.x += crossWave;

        mat4 instM = modelMatrix * instanceMatrix;
        vec4 wp = instM * vec4(lp, 1.0);
        wp.xyz += computeKelpSway(vHFrac, phase, uTime, uCurrentStr);

        vWorldPos = wp.xyz;
        vNormal = normalize(mat3(instM) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}
      uniform sampler2D tKelpBlade;

      in vec3 vWorldPos;
      in vec3 vNormal;
      in vec2 vUv;
      in float vHFrac;
      in float vTint;
      out vec4 fragColor;

      void main() {
        vec4 tex = texture(tKelpBlade, vUv);
        if (tex.a < 0.42) discard;

        vec3 N = normalize(vNormal);
        if (!gl_FrontFacing) N = -N;

        // Crinkled bullate micro-normal relief for glossy wet kelp
        float corrug = sin(vUv.y * 54.0 + sin(vUv.x * 16.0) * 2.2) * 0.42;
        float edgeDist = abs(vUv.x - 0.5) * 2.0;
        N = normalize(N + vec3((vUv.x - 0.5) * 0.32, corrug * 0.46, corrug * 0.28));

        vec3 V = normalize(cameraPosition - vWorldPos);
        float NdotL = max(dot(N, uSunDir), 0.0);
        float wrapL = max(0.0, (dot(N, uSunDir) + 0.24) / 1.24);

        // Rich golden-ochre / warm amber-olive kelp pigmentation (ZERO chalky beige-green!)
        float heightGlow = smoothstep(0.04, 0.94, vHFrac);
        vec3 albedo = tex.rgb * mix(vec3(0.74, 0.64, 0.28), vec3(1.24, 1.02, 0.42), 0.30 + 0.50 * heightGlow + 0.20 * vTint);

        // Natural fold self-shadowing (NO artificial dark blob pinned to base!)
        float foldShade = 0.72 + 0.28 * smoothstep(0.0, 0.55, vUv.y);
        albedo *= foldShade * (0.58 + 0.42 * wrapL);

        // Luminous warm golden-amber backlit subsurface scattering on thin ruffled edges!
        float backLight = pow(clamp(dot(V, -uSunDir) * 0.5 + 0.5, 0.0, 1.0), 2.0);
        float rimGlow = pow(1.0 - max(dot(N, V), 0.0), 2.1);
        float sssMask = (0.34 + 0.66 * edgeDist) * (0.42 + 0.58 * heightGlow);
        vec3 sss = vec3(1.00, 0.80, 0.16) * (0.34 + 0.70 * backLight + 0.36 * rimGlow) * sssMask * uSunIntensity;

        // Wet mucilage cuticle specular highlight
        vec3 H = normalize(uSunDir + V);
        float spec = pow(max(dot(N, H), 0.0), 32.0) * 0.42 * (0.4 + 0.6 * heightGlow);

        vec3 ambient = mix(vec3(0.04, 0.10, 0.10), vec3(0.14, 0.30, 0.26), N.y * 0.5 + 0.5) * 0.36;
        vec3 sunDirect = vec3(1.20, 1.02, 0.64) * (0.36 + 0.84 * NdotL) * (0.48 + 0.62 * heightGlow) * uSunIntensity;

        vec3 lit = albedo * (sunDirect + ambient) + sss + vec3(1.0, 0.92, 0.50) * spec;
        fragColor = vec4(applyUnderwaterFog(lit, vWorldPos, cameraPosition), 1.0);
      }
    `,
  });

  function buildBladeInstanced(list, lenSegs, widSegs) {
    const geo = createKelpBladeGeometry(lenSegs, widSegs);
    const dataArr = new Float32Array(list.length * 4);
    const inst = new THREE.InstancedMesh(geo, bladeMat, list.length);
    const q = new THREE.Quaternion();
    const eul = new THREE.Euler();

    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      eul.set(b.pitch, b.yaw, b.roll, 'YXZ');
      q.setFromEuler(eul);
      dummy.position.set(b.x, b.y, b.z);
      dummy.quaternion.copy(q);
      dummy.scale.set(b.sx, b.sy, b.sz);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);

      dataArr[i * 4 + 0] = b.hFrac;
      dataArr[i * 4 + 1] = b.phase;
      dataArr[i * 4 + 2] = b.tintVar;
      dataArr[i * 4 + 3] = rng();
    }
    geo.setAttribute('aKelpData', new THREE.InstancedBufferAttribute(dataArr, 4));
    inst.instanceMatrix.needsUpdate = true;
    inst.frustumCulled = false;
    inst.matrixAutoUpdate = false;
    inst.updateMatrix();
    return inst;
  }

  group.add(buildBladeInstanced(heroBlades, 6, 2));
  group.add(buildBladeInstanced(farBlades, 4, 2));

  // 3. PYRIFORM PNEUMATOCYSTS
  if (bladders.length > 0) {
    const bladGeo = createPneumatocystGeometry();
    const bladData = new Float32Array(bladders.length * 2);
    const bladMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: { ...KELP_UNIFORMS },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uCurrentStr;
        attribute vec2 aBladData;
        out vec3 vWorldPos;
        out vec3 vNormal;
        out float vH;
        ${KELP_SWAY_GLSL}
        void main() {
          vH = aBladData.x;
          mat4 instM = modelMatrix * instanceMatrix;
          vec4 wp = instM * vec4(position, 1.0);
          wp.xyz += computeKelpSway(vH, aBladData.y, uTime, uCurrentStr);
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
        in float vH;
        out vec4 fragColor;
        void main() {
          vec3 N = normalize(vNormal);
          float NdotL = max(dot(N, uSunDir), 0.0);
          vec3 col = mix(vec3(0.46, 0.36, 0.08), vec3(0.84, 0.70, 0.16), smoothstep(0.1, 0.9, vH));
          vec3 lit = col * (0.40 + 0.80 * NdotL) * uSunIntensity;
          fragColor = vec4(applyUnderwaterFog(lit, vWorldPos, cameraPosition), 1.0);
        }
      `,
    });

    const bladInst = new THREE.InstancedMesh(bladGeo, bladMat, bladders.length);
    const eul = new THREE.Euler();
    for (let i = 0; i < bladders.length; i++) {
      const b = bladders[i];
      eul.set(b.pitch, b.yaw, b.roll, 'YXZ');
      dummy.position.set(b.x, b.y, b.z);
      dummy.rotation.copy(eul);
      dummy.scale.setScalar(b.sx * 1.10);
      dummy.updateMatrix();
      bladInst.setMatrixAt(i, dummy.matrix);
      bladData[i * 2 + 0] = b.hFrac;
      bladData[i * 2 + 1] = b.phase;
    }
    bladGeo.setAttribute('aBladData', new THREE.InstancedBufferAttribute(bladData, 2));
    bladInst.instanceMatrix.needsUpdate = true;
    bladInst.frustumCulled = false;
    bladInst.matrixAutoUpdate = false;
    bladInst.updateMatrix();
    group.add(bladInst);
  }

  return { group, stalks };
}
