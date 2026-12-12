import * as THREE from 'three';
import {
  SURFACE_Y,
  KELP_UNIFORMS,
  UNDERWATER_GLSL_COMMON,
  getSeabedY,
  getCorridorCenterX,
  createRng,
} from './kelpConstants.js';
import { NANO_KELP_NORMAL_URI, NANO_KELP_SSS_URI } from './nanoPbrMaps.js';

function loadKelpSssTex() {
  const tex = new THREE.TextureLoader().load(NANO_KELP_SSS_URI);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.NoColorSpace;
  tex.generateMipmaps = true;
  return tex;
}

function loadKelpNormalTex() {
  const tex = new THREE.TextureLoader().load(NANO_KELP_NORMAL_URI);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.NoColorSpace;
  tex.generateMipmaps = true;
  return tex;
}

// =========================================================================
// GIANT KELP FOREST (Macrocystis pyrifera) — NATURAL FREE-SWAYING CANOPY
// =========================================================================

const NEAR_NODES = 22;
const FAR_NODES = 16;
const STEP = 1 / 60;
const MOST_SPEED = 0.52;

function flowAt(x, y, z, t, out, curStr, lag, pace) {
  const tt = t * pace + lag;
  const hNorm = Math.max(0, Math.min(1, y / SURFACE_Y));
  const hFac = 0.28 + 0.72 * Math.pow(hNorm, 0.95);
  const depthWave = Math.sin(hNorm * Math.PI * 1.45 - tt * 0.72);
  const swellX = Math.sin(tt * 0.62 + z * 0.14 + x * 0.09 + hNorm * 1.5) * 0.20
               + depthWave * 0.11
               + Math.sin(tt * 1.12 - x * 0.16 + y * 0.20) * 0.06;
  const swellZ = Math.cos(tt * 0.54 + x * 0.13 - z * 0.12 + hNorm * 1.3) * 0.14
               + Math.cos(hNorm * Math.PI * 1.25 - tt * 0.64) * 0.08;
  const swellY = Math.sin(tt * 0.76 + x * 0.16 + z * 0.14) * 0.04;
  const s = (0.42 + 0.62 * curStr) * hFac;
  out[0] = (0.20 + swellX * 1.25) * s;
  out[1] = swellY * s;
  out[2] = (-0.10 + swellZ * 1.35) * s;
}

class KelpChains {
  constructor(specs, nodes, groundFn, settleSteps = 160) {
    this.specs = specs;
    this.nodes = nodes;
    this.ground = groundFn;
    this.softBuoyTop = SURFACE_Y - 0.55;
    this.dragRoot = 1.6;
    this.dragTip = 2.9;
    this.time = 0;
    this.carry = 0;
    this.ticks = 0;
    this.water = new Float32Array(3);

    const count = specs.length;
    const total = count * nodes;
    this.lag = new Float32Array(count);
    this.pace = new Float32Array(count);
    this.segment = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const spec = specs[i];
      this.segment[i] = spec.length / (nodes - 1);
      if (spec.parent !== undefined) {
        const from = Math.floor(spec.parent / nodes);
        this.lag[i] = this.lag[from];
        this.pace[i] = this.pace[from];
      } else {
        const h = Math.sin(spec.root.x * 12.9898 + spec.root.z * 78.233) * 43758.5453;
        const r = h - Math.floor(h);
        this.lag[i] = r * Math.PI * 2;
        this.pace[i] = 0.85 + ((r * 7.31) % 1) * 0.30;
      }
    }

    this.position = new Float32Array(total * 3);
    this.previous = new Float32Array(total * 3);
    this.last = new Float32Array(total * 3);
    this.shown = new Float32Array(total * 3);
    this.stream = new Float32Array(total * 3);
    this.sampled = new Float32Array(total * 3);

    for (let i = 0; i < count; i++) {
      const s = specs[i];
      const lean = s.lean.clone().normalize();
      const seg = this.segment[i];
      for (let k = 0; k < nodes; k++) {
        const o = (i * nodes + k) * 3;
        this.position[o]     = s.root.x + lean.x * seg * k;
        this.position[o + 1] = s.root.y + lean.y * seg * k;
        this.position[o + 2] = s.root.z + lean.z * seg * k;
      }
    }
    this.previous.set(this.position);

    for (let s = 0; s < settleSteps; s++) this.step(STEP, 1.0);
    this.last.set(this.position);
    this.shown.set(this.position);
  }

  update(delta, curStr = 1.0) {
    this.carry = Math.min(this.carry + Math.max(0, delta), STEP * 3.0);
    while (this.carry >= STEP) {
      this.last.set(this.position);
      this.step(STEP, curStr);
      this.carry -= STEP;
    }
    const a = this.carry / STEP;
    const p = this.position, l = this.last, s = this.shown;
    for (let i = 0; i < s.length; i++) s[i] = l[i] + (p[i] - l[i]) * a;
  }

  step(dt, curStr) {
    this.time += dt;
    const t = this.time;
    const p = this.position;
    const q = this.previous;
    const water = this.water;
    const fresh = true;
    const sampled = this.sampled;
    const smooth = 1.0 - Math.exp(-dt * 1.4);
    const N = this.nodes;

    for (let i = 0; i < this.specs.length; i++) {
      const spec = this.specs[i];
      const base = i * N;
      if (spec.parent !== undefined) {
        const r = base * 3;
        const f = spec.parent * 3;
        p[r]     = p[f];     q[r]     = q[f];
        p[r + 1] = p[f + 1]; q[r + 1] = q[f + 1];
        p[r + 2] = p[f + 2]; q[r + 2] = q[f + 2];
      }

      for (let k = 1; k < N; k++) {
        const o = (base + k) * 3;
        const x = p[o], y = p[o + 1], z = p[o + 2];
        if (fresh) {
          flowAt(x, y, z, t, water, curStr, this.lag[i], this.pace[i]);
          sampled[o] = water[0]; sampled[o + 1] = water[1]; sampled[o + 2] = water[2];
        } else {
          water[0] = sampled[o]; water[1] = sampled[o + 1]; water[2] = sampled[o + 2];
        }
        let vx = (x - q[o]) / dt;
        let vy = (y - q[o + 1]) / dt;
        let vz = (z - q[o + 2]) / dt;
        const fast = Math.hypot(vx, vy, vz);
        if (fast > MOST_SPEED) {
          const sc = MOST_SPEED / fast;
          vx *= sc; vy *= sc; vz *= sc;
        }
        this.stream[o]     += (water[0] - vx - this.stream[o])     * smooth;
        this.stream[o + 1] += (water[1] - vy - this.stream[o + 1]) * smooth;
        this.stream[o + 2] += (water[2] - vz - this.stream[o + 2]) * smooth;

        const along = k / N;
        const drag = this.dragRoot + (this.dragTip - this.dragRoot) * along;
        const upperFade = Math.max(0.0, Math.min(1.0, (this.softBuoyTop - y) / 1.8));
        const lift = spec.lift * (0.85 + along * 1.05) * (0.25 + 0.75 * upperFade * upperFade * (3.0 - 2.0 * upperFade));
        q[o] = x; q[o + 1] = y; q[o + 2] = z;
        p[o]     = x + vx * dt + (water[0] - vx) * drag * dt * dt;
        p[o + 1] = y + vy * dt + ((water[1] - vy) * drag + lift) * dt * dt;
        p[o + 2] = z + vz * dt + (water[2] - vz) * drag * dt * dt;
      }

      const segLen = this.segment[i];
      for (let k = 1; k < N; k++) {
        const o = (base + k) * 3;
        const a = o - 3;
        const dx = p[o] - p[a];
        const dy = p[o + 1] - p[a + 1];
        const dz = p[o + 2] - p[a + 2];
        const f = segLen / (Math.hypot(dx, dy, dz) || 1.0);
        const nx = p[a] + dx * f;
        const ny = p[a + 1] + dy * f;
        const nz = p[a + 2] + dz * f;
        q[o]     += (nx - p[o])     * 0.9;
        q[o + 1] += (ny - p[o + 1]) * 0.9;
        q[o + 2] += (nz - p[o + 2]) * 0.9;
        p[o] = nx; p[o + 1] = ny; p[o + 2] = nz;

        const ground = this.ground(p[o], p[o + 2]) + 0.04;
        if (p[o + 1] < ground) {
          q[o + 1] += ground - p[o + 1];
          p[o + 1] = ground;
        }
      }
    }
  }
}

function buildTaperedTubeData(curve, segments, r0, r1, radial, outPos, outNorm, outIdx) {
  const frames = curve.computeFrenetFrames(segments, false);
  const p = new THREE.Vector3();
  const base = outPos.length / 3;
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    curve.getPointAt(t, p);
    const r = r0 + (r1 - r0) * Math.pow(t, 0.8);
    const nVec = frames.normals[i];
    const bVec = frames.binormals[i];
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const nx = nVec.x * ca + bVec.x * sa;
      const ny = nVec.y * ca + bVec.y * sa;
      const nz = nVec.z * ca + bVec.z * sa;
      outPos.push(p.x + nx * r, p.y + ny * r, p.z + nz * r);
      outNorm.push(nx, ny, nz);
    }
  }
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < radial; j++) {
      const a = base + i * (radial + 1) + j;
      const b = a + radial + 1;
      outIdx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
}

function buildHoldfastGeometry(plants, rng) {
  const pos = [], norm = [], idx = [];
  const grow = (from, a, reach, rise, r0, r1, depth, plantY) => {
    const end = new THREE.Vector3(
      from.x + Math.cos(a) * reach,
      plantY - 0.04 - rng() * 0.03,
      from.z + Math.sin(a) * reach
    );
    const mid = from.clone().lerp(end, 0.45);
    mid.y += rise;
    const curve = new THREE.CatmullRomCurve3([from, mid, end]);
    const segs = depth === 0 ? 6 : 4;
    const rad = depth === 0 ? 5 : 4;
    buildTaperedTubeData(curve, segs, r0, r1, rad, pos, norm, idx);
    if (depth >= 1) return;
    const forks = 2;
    for (let f = 0; f < forks; f++) {
      const t = 0.42 + rng() * 0.28;
      const at = curve.getPoint(t);
      const r = r0 + (r1 - r0) * t;
      grow(at, a + (rng() - 0.5) * 1.25, reach * (0.45 + rng() * 0.30), rise * 0.4, r * 0.72, Math.max(0.004, r * 0.28), depth + 1, plantY);
    }
  };

  for (const pl of plants) {
    if (pl.tier !== 0 || pl.z < -8.0) continue;
    const count = Math.round(10 * pl.scale);
    for (let r = 0; r < count; r++) {
      const a = (r / count) * Math.PI * 2 + (rng() - 0.5) * 0.45;
      const up = Math.pow(rng(), 1.5);
      const from = new THREE.Vector3(
        pl.x + Math.cos(a) * (0.07 - up * 0.04),
        pl.y + 0.02 + up * 0.26 * pl.scale,
        pl.z + Math.sin(a) * (0.07 - up * 0.04)
      );
      const reach = (0.18 + rng() * 0.16 + up * 0.16) * pl.scale;
      grow(from, a + (rng() - 0.5) * 0.35, reach, 0.02 + rng() * 0.04, (0.015 + rng() * 0.010) * pl.scale, 0.005, 0, pl.y);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setIndex(idx);
  return geo;
}

function create17KelpMaterials(isLite = false) {
  const stipeMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { ...KELP_UNIFORMS },
    vertexShader: /* glsl */ `
      ${isLite ? UNDERWATER_GLSL_COMMON : ''}
      in vec4 aP0;
      in vec4 aP1;
      in vec4 aP2;
      in vec4 aP3;
      in float aSplitRole;

      ${isLite ? 'out vec3 vStipeCol;' : 'out vec3 vWorldPos; out vec3 vNormal;'}

      void main() {
        float t = position.x;
        float ang = position.y;
        vec3 a = aP1.xyz * 2.0;
        vec3 b = aP2.xyz - aP0.xyz;
        vec3 c = aP0.xyz * 2.0 - aP1.xyz * 5.0 + aP2.xyz * 4.0 - aP3.xyz;
        vec3 d = aP1.xyz * 3.0 - aP0.xyz - aP2.xyz * 3.0 + aP3.xyz;
        vec3 centre = (a + b * t + c * (t * t) + d * (t * t * t)) * 0.5;
        vec3 T = normalize(b + c * (2.0 * t) + d * (3.0 * t * t) + vec3(0.0, 1e-5, 0.0));
        vec3 ref = abs(T.z) > 0.94 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);
        vec3 side = normalize(cross(T, ref));
        vec3 bi = cross(side, T);
        vec3 n = side * cos(ang) + bi * sin(ang);
        float isSplitStipeV = 0.0; // Unified single scene
        if (isSplitStipeV > 0.5 && aSplitRole < 0.5) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          return;
        }
        float sHero = step(1.5, aSplitRole);
        float radius = mix(aP1.w, aP2.w, t) * mix(1.0, mix(1.45, 2.05, sHero), isSplitStipeV);
        vec3 wp = centre + n * radius;
        // Pull hero stalk cleanly to center-right (~60% X) and arch sharply rightward into dense horizontal canopy under right crest (~62-86% X)!
        wp.x += (-1.20 * sHero) * isSplitStipeV;
        wp.z += (3.10 * sHero) * isSplitStipeV;
        float stipeRise = smoothstep(6.2, 10.8, centre.y);
        float stipeSweep = pow(smoothstep(5.4, 11.0, centre.y), 1.55);
        float stipeSway = (sin(centre.y * 0.72 + centre.z * 0.45) * 0.34 + cos(centre.y * 1.28 - centre.x * 0.35) * 0.14) * smoothstep(1.2, 5.5, centre.y);
        wp.y = min(11.85, wp.y);
        wp.x += (stipeSweep * mix(0.55, 3.65, sHero) + stipeSway) * isSplitStipeV;

        ${isLite ? `
        vec3 Nv = normalize(n);
        vec3 sunDirV = getUnderSunDir();
        vec3 sunColV = evalBeerSun(wp.y);
        float NdotLV = max(dot(Nv, sunDirV), 0.0);
        float hFracV = clamp(wp.y / 10.6, 0.0, 1.0);
        vec3 baseColV = mix(vec3(0.10, 0.09, 0.02), vec3(0.32, 0.25, 0.045), smoothstep(0.0, 0.9, hFracV));
        BakedGISample giV = sampleBakedGI(wp, Nv);
        float giSunV = mix(0.28, 1.10, giV.sunTrans);
        vec3 litV = baseColV * (sunColV * (0.08 + 0.96 * NdotLV) * giSunV * uSunIntensity + giV.indirect * 0.56);
        vStipeCol = finishOut(applyUnderwaterFog(litV, wp, cameraPosition));` : `
        vWorldPos = wp;
        vNormal = n;`}
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${isLite ? `
      in vec3 vStipeCol;
      out vec4 fragColor;
      void main() { fragColor = vec4(vStipeCol, 1.0); }` : `
      ${UNDERWATER_GLSL_COMMON}
      in vec3 vWorldPos;
      in vec3 vNormal;
      out vec4 fragColor;

      void main() {
        vec3 N = normalize(vNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 sunDir = getUnderSunDir();
        vec3 sunCol = evalBeerSun(vWorldPos.y);
        float NdotL = max(dot(N, sunDir), 0.0);
        float hFrac = clamp(vWorldPos.y / 10.6, 0.0, 1.0);
        vec3 baseCol = mix(vec3(0.10, 0.09, 0.02), vec3(0.32, 0.25, 0.045), smoothstep(0.0, 0.9, hFrac));
        float into = pow(max(dot(-V, sunDir), 0.0), 2.5);
        vec3 through = baseCol * 0.42 * sunCol * vec3(1.18, 0.88, 0.28) * (into * 0.90 + 0.05) * uSunIntensity;
        BakedGISample gi = sampleBakedGI(vWorldPos, N);
        float giSun = mix(0.28, 1.10, gi.sunTrans);
        vec3 caustRGB = sampleWorldCaustics(vWorldPos, uTime) * pow(max(NdotL, 0.0), 0.85) * giSun;
        vec3 lit = baseCol * (sunCol * (0.05 + 0.96 * NdotL) * giSun * uSunIntensity + gi.indirect * 0.54 + sunCol * vec3(1.28, 1.38, 1.18) * caustRGB * 2.40 * uSunIntensity) + through * giSun;
        fragColor = vec4(finishOut(applyUnderwaterFog(lit, vWorldPos, cameraPosition)), 1.0);
      }`}
    `,
  });

  const dummy1x1 = isLite ? (() => { const t = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1, THREE.RGBAFormat); t.needsUpdate = true; return t; })() : null;
  const kelpNormalTex = isLite ? dummy1x1 : loadKelpNormalTex();
  const bladeMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.DoubleSide,
    uniforms: {
      ...KELP_UNIFORMS,
      uKelpNormalTex: { value: kelpNormalTex },
      uKelpSssTex: { value: isLite ? dummy1x1 : loadKelpSssTex() },
    },
    vertexShader: /* glsl */ `
      ${UNDERWATER_GLSL_COMMON}

      in vec4 aBase;
      in vec4 aAxis;
      in vec4 aFlow;
      in vec4 aOut;
      in float aSplitRole;

      ${isLite ? `
      out vec3 vFinalCol;` : `
      out vec3 vWorldPos;
      out vec3 vNormal;
      out vec3 vAcross;
      out vec2 vLeafUv;
`}

      void main() {
        float u = position.x;
        float w = position.y;
        float L = aBase.w;
        float phase = aAxis.w;
        float halfW = aFlow.w;

        vec3 axis = normalize(aAxis.xyz + vec3(0.0, 1e-4, 0.0));
        vec3 outward = normalize(aOut.xyz + vec3(1e-4, 0.0, 0.0));
        float isSplitBladeV = 0.0; // Unified single scene
        float isSplitOnlyBlade = step(5.0, aSplitRole);
        float cleanRole = aSplitRole - isSplitOnlyBlade * 10.0;
        if ((isSplitBladeV > 0.5 && cleanRole < 0.5) || (isSplitBladeV < 0.5 && isSplitOnlyBlade > 0.5)) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          return;
        }
        float bHeroW = step(1.5, cleanRole);
        float bUpper = smoothstep(4.6, 10.2, aBase.y);

        // LONG, THIN, CURVY, ORGANICALLY VARIED DENSE MACROCYSTIS BLADES (breaks parallel repetition! NB3 Boxes 04 & 05!)
        float h1 = fract(sin(phase * 12.9898) * 43758.5453);
        float h2 = fract(sin(phase * 78.2330) * 29183.1234);
        float h3 = fract(sin(phase * 39.4250) * 19482.7654);
        float lenVar = mix(1.0, 0.70 + 0.62 * h1, isSplitBladeV);
        float L_eff = L * lenVar * mix(1.0, mix(2.15, mix(2.35, 2.85, bUpper), bHeroW), isSplitBladeV);

        float rPitch = sin(phase * 1.73) * 0.36;
        float rYaw   = cos(phase * 2.19) * 0.32;
        vec3 startDirBase = normalize(axis * (0.36 + rPitch * 0.55) + outward * 0.84 + vec3(0.14 + rYaw * 0.35, -0.16 + rPitch * 0.45, rYaw * 0.25));
        vec3 carriedBase  = normalize(axis * (0.14 + rPitch * 0.40) + outward * 0.46 + aFlow.xyz * 2.15 + vec3(0.24 + rYaw * 0.30, -0.34 + rPitch * 0.50, -0.08 - rYaw * 0.25));

        // Non-parallel organic orientation variance: each blade emerges and drapes uniquely (kills Venetian-blind parallelism!)
        float flopY = mix(-0.72, 0.18, h2) + mix(0.0, 0.28, bUpper);
        float sweepX = mix(0.32, 1.05, h3) * mix(0.75, 1.0, bUpper);
        float spreadZ = (h1 - 0.5) * 0.85;
        vec3 startDirSplit = normalize(axis * (0.46 + (h2 - 0.5) * 0.65) + outward * (0.68 + (h3 - 0.5) * 0.40) + vec3(0.22 + (h1 - 0.5) * 0.55, 0.28 + (h2 - 0.5) * 0.55, spreadZ * 0.65));
        vec3 carriedSplit  = normalize(axis * (0.04 + (h3 - 0.5) * 0.38) + outward * (0.36 + (h1 - 0.5) * 0.30) + aFlow.xyz * 1.05 + vec3(sweepX, flopY, spreadZ));

        vec3 startDir = mix(startDirBase, startDirSplit, isSplitBladeV);
        vec3 carried  = mix(carriedBase,  carriedSplit,  isSplitBladeV);

        vec3 P1 = startDir * (L_eff * mix(0.36, 0.42 + 0.14 * h2, isSplitBladeV));
        vec3 P2 = carried * L_eff;
        float one = 1.0 - u;
        vec3 centre = P1 * (2.0 * one * u) + P2 * (u * u);

        // Organic 3D floppy tip curl + non-uniform serpentine ribbon wave (kills rigid straight blades! NB3 Box 04!)
        vec3 flatDir = normalize(cross(axis, outward) + vec3(1e-4, 0.0, 0.0));
        float archAmp = (0.12 + 0.14 * h2);
        float droopAmp = (0.14 + 0.22 * (1.0 - h3));
        float sArchY = (sin(u * 3.14159265) * archAmp - pow(u, 1.85) * droopAmp) * L_eff;
        float serpFreq = 3.2 + 2.6 * h1;
        float serpWave = sin(u * serpFreq + phase * 1.35) * L_eff * (0.10 + 0.10 * h3) * pow(u, 1.15);
        centre += (vec3(0.0, sArchY, 0.0) + flatDir * serpWave) * isSplitBladeV;

        vec3 T = normalize(P1 * (2.0 * one) + (P2 - P1) * (2.0 * u)
                 + (vec3(0.0, (cos(u * 3.14159265) * archAmp * 3.14 - 1.85 * pow(max(u, 1e-4), 0.85) * droopAmp) * L_eff, 0.0)
                    + flatDir * cos(u * serpFreq + phase * 1.35) * L_eff * (0.10 + 0.10 * h3) * serpFreq * u) * isSplitBladeV
                 + vec3(0.0, 1e-5, 0.0));

        vec3 toCam = normalize(cameraPosition - aBase.xyz + vec3(0.0, 0.0, 0.01));
        vec3 camBroad = normalize(cross(T, toCam) + vec3(0.0, 1e-4, 0.0));
        vec3 flatDirSplit = normalize(mix(flatDir, camBroad * sign(dot(flatDir, camBroad) + 0.001), 0.42));
        vec3 useFlat = mix(flatDir, flatDirSplit, isSplitBladeV);
        vec3 N = normalize(cross(T, useFlat));

        // Variable organic 3D ribbon twist per blade (-0.85..+0.85 rad)
        float twistSign = (h1 > 0.5) ? 1.0 : -1.0;
        float twist = sin(u * mix(2.6, 2.2 + 1.8 * h2, isSplitBladeV) + phase) * mix(0.68, (0.45 + 0.45 * h3) * twistSign, isSplitBladeV);
        vec3 across = normalize(cross(N, T));
        float ct = cos(twist), st = sin(twist);
        vec3 turned = across * ct + N * st;
        N = N * ct - across * st;
        across = turned;

        float flutter = sin(uTime * 1.45 + phase - u * 5.2) * (L_eff * 0.028) * (u * u);
        centre += N * flutter;

        // SLENDER 5:1-7:1 LANCEOLATE MACROCYSTIS RIBBON PROFILE (long, thin, curvy, graceful whip-tip!)
        float baseProfile  = smoothstep(0.0, 0.04, u) * pow(max(sin(u * 3.14159265), 0.0), 0.58) * (1.0 - smoothstep(0.84, 1.0, u) * 0.20);
        float lanceProfile = smoothstep(0.0, 0.05, u) * pow(max(u, 1e-4), 0.38) * pow(max(1.0 - u, 1e-4), 0.78) * 2.22;
        float splitWScale = mix(1.55, mix(1.42, 1.72, bUpper), bHeroW);
        float W = halfW * mix(baseProfile, splitWScale * lanceProfile, isSplitBladeV);
        ${isLite ? `W *= (0.90 + 0.10 * sin(u * 18.0 + phase * 3.0)) * (1.0 - smoothstep(0.62, 1.0, u) * 0.42);` : ''}

        // Supple organic leaf edge undulation
        float freq = L_eff * mix(36.0, 14.5, isSplitBladeV);
        float ruffle = W * mix(0.56, 0.26, isSplitBladeV) * (w * w) * sin(u * freq + phase * 3.0);
        float pock = W * 0.05 * sin(u * freq * 2.5) * cos(w * 8.0);
        float bulge = ruffle + pock;

        // Offset blade slightly outward past the teardrop pneumatocyst bulb so stipe -> bladder -> leaf reads cleanly!
        vec3 bulbOffset = outward * (0.045 * mix(0.8, 1.25, bHeroW)) * isSplitBladeV;
        vec3 placed = aBase.xyz + bulbOffset + centre + across * (w * W) + N * bulge;

        // Strictly Split-only unified canopy arch + sinuous stipe sway parity (1:1 with stipeMat!)
        float anchorY = aBase.y;
        float bHero = step(1.5, cleanRole);
        vec3 bladeDelta = placed - aBase.xyz;
        placed = aBase.xyz + bladeDelta * mix(1.0, mix(1.04, mix(1.08, 1.15, bUpper), bHero), isSplitBladeV);
        placed.x += (-1.20 * bHero) * isSplitBladeV;
        placed.z += (3.10 * bHero) * isSplitBladeV;
        float splitCanopyRise = smoothstep(6.2, 10.8, anchorY);
        float splitCanopySweep = pow(smoothstep(5.4, 11.0, anchorY), 1.55);
        float bladeStipeSway = (sin(anchorY * 0.72 + aBase.z * 0.45) * 0.34 + cos(anchorY * 1.28 - aBase.x * 0.35) * 0.14) * smoothstep(1.2, 5.5, anchorY);
        float liftedAnchorY = min(12.15, anchorY + splitCanopyRise * mix(1.15, 2.85, bHero));
        placed.y = min(11.85, placed.y);
        placed.x += (splitCanopySweep * mix(0.55, 3.65, bHero) + bladeStipeSway) * isSplitBladeV;

        float dW = W * 0.52 * w * sin(u * freq + phase * 3.0)
                 - W * 0.45 * sin(u * freq * 2.7) * sin(w * 9.0);
        float dU = W * 0.42 * (w * w) * freq * cos(u * freq + phase * 3.0);
        vec3 finalN = normalize(N - across * (dW / max(W, 0.004)) - T * (dU / max(L, 0.1)) * 0.30);

        ${isLite ? "" : "vWorldPos = placed;"}
        ${isLite ? `
        vec3 Vv = normalize(cameraPosition - placed);
        vec3 Nv = dot(finalN, Vv) < 0.0 ? -finalN : finalN;
        vec3 sunDirV = getUnderSunDir();
        vec3 sunColV = evalBeerSun(placed.y);
        float heightGlowV = smoothstep(0.05, 0.92, clamp(placed.y / 10.6, 0.0, 1.0));
        float toTipV = mix(0.18, 1.16, smoothstep(0.0, 0.66, u));
        float midribV = 1.0 - exp(-w * w * 14.0) * 0.26;
        float crinkleV = 0.84 + 0.24 * sin(u * 18.0 + phase * 2.3 + w * 4.5);
        vec3 baseBladeV = mix(vec3(0.024, 0.028, 0.005), vec3(0.155, 0.108, 0.014), 0.12 + 0.88 * heightGlowV);
        vec3 toneV = baseBladeV * toTipV * midribV * crinkleV * 0.92 * mix(vec3(0.68, 0.56, 0.28), vec3(1.24, 0.90, 0.32), smoothstep(0.18, 0.84, u));
        float wrapLV = pow(max(0.0, (dot(Nv, sunDirV) + 0.24) / 1.24), 1.55);
        float giSunTransV = mix(0.55, 0.96, heightGlowV);
        float giAoV = mix(0.62, 0.96, heightGlowV);
        float giSunV = mix(0.24, 1.18, giSunTransV);
        float coreShadeV = mix(0.42, 1.0, smoothstep(0.0, 0.56, u));
        vec3 sunDirectV = sunColV * (0.14 + 0.88 * wrapLV) * mix(0.68, 1.08, heightGlowV) * giSunV * mix(0.36, 1.0, giAoV) * coreShadeV * uSunIntensity;
        vec3 ambientV = vec3(0.055, 0.165, 0.195) * (0.42 + 0.36 * smoothstep(0.35, -0.55, Nv.y)) * mix(0.44, 1.0, giAoV) * coreShadeV;
        float translucencyV = clamp(0.46 + 0.36 * abs(w), 0.15, 0.88);
        vec3 sssDirV = normalize(sunDirV + Nv * 0.34);
        float backScatterV = pow(clamp(dot(Vv, -sssDirV), 0.0, 1.0), 2.8);
        float wrapTransV = pow(max(0.0, dot(-Nv, sunDirV) * 0.50 + 0.50), 2.2);
        float rimTransV = pow(1.0 - max(dot(Nv, Vv), 0.0), 2.5);
        vec3 amberGlowV = mix(toneV * 1.15, vec3(0.14, 0.095, 0.022), 0.40) * mix(vec3(2.25, 0.96, 0.02), vec3(3.45, 1.52, 0.04), translucencyV) * sunColV;
        float sssOcclV = mix(0.28, 1.0, giAoV) * mix(0.38, 1.0, coreShadeV);
        vec3 sssV = amberGlowV * (0.16 * wrapTransV + 2.45 * backScatterV + 1.15 * rimTransV) * translucencyV * sssOcclV * (0.28 + 0.92 * heightGlowV) * giSunV * uSunIntensity;
        vec3 Hv = normalize(sunDirV + Vv);
        float specV = pow(max(dot(Nv, Hv), 0.0), 42.0) * 0.72 * (0.40 + 0.60 * heightGlowV) * giSunV * uSunIntensity;
        vec3 litBaseV = toneV * (sunDirectV + ambientV) + sssV + sunColV * vec3(0.82, 0.72, 0.32) * specV;
        float sunIncV = pow(max(dot(Nv, sunDirV), 0.0), 0.88);
        float backIncV = pow(max(dot(-Nv, sunDirV), 0.0), 1.15);
        float cMaskV = smoothstep(0.18, 0.88, giSunTransV) * mix(0.12, 1.0, giAoV) * coreShadeV;
        vec3 caustGainV = (toneV * sunColV * vec3(1.26, 1.34, 1.08) * sunIncV * 1.95 + amberGlowV * backIncV * translucencyV * sssOcclV * (0.22 + 0.68 * heightGlowV) * 0.75) * cMaskV * uSunIntensity;
        vec3 caustRGBV = sampleWorldCaustics(placed, uTime);
        vec3 litV = litBaseV + caustGainV * caustRGBV;
        vec3 toV = placed - cameraPosition;
        float dV = length(toV);
        vec3 fogColV = getWaterVolumeColor(toV / max(dV, 0.001));
        float fogTV = clamp(1.0 - exp(-max(0.0, dV - 3.5) * 0.034), 0.0, 0.92);
        vFinalCol = finishOut(mix(litV, fogColV, fogTV));` : `
        vNormal = finalN;
        vAcross = across;
        vLeafUv = vec2(u, w);
`}

        gl_Position = projectionMatrix * viewMatrix * vec4(placed, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}

      uniform sampler2D uKelpNormalTex;
      uniform sampler2D uKelpSssTex;

      ${isLite ? `
      in vec3 vFinalCol;
      out vec4 fragColor;
      void main() {
        fragColor = vec4(vFinalCol, 1.0);
      }
      ` : `
      in vec3 vWorldPos;
      in vec3 vNormal;
      in vec3 vAcross;
      in vec2 vLeafUv;
      out vec4 fragColor;

      void main() {
        float u = vLeafUv.x;
        float w = vLeafUv.y;
        float isSplitKelpMask = 0.0; // Unified single scene
        // Organic serrated/ruffled Macrocystis blade margin (0 extra tris!)
        // In Split View: crisp lanceolate whip-tip taper + fine biological marginal denticles matching TARGET!
        float baseTaper  = 1.0 - smoothstep(0.62, 1.0, u) * 0.42;
        float splitTaper = smoothstep(0.0, 0.03, u) * (1.0 - smoothstep(0.78, 0.998, u) * 0.88);
        float organicTaper = mix(baseTaper, splitTaper, isSplitKelpMask);
        float toothFreq = mix(54.0, 112.0, isSplitKelpMask);
        float toothAmp  = mix(0.11, 0.042, isSplitKelpMask) * smoothstep(0.04, 0.16, u) * (1.0 - smoothstep(0.82, 0.98, u));
        // Subtle organic wave-torn margin nibbles + delicate biological serrations (kills synthetic smooth CG cutout! NB3 Box 04!)
        ${isLite ? "float tearN = 0.5 + 0.5 * sin(u * 14.0 + vWorldPos.x * 2.3 + sign(w) * 3.1);" : "float tearN = sgNoise2(vec2(u * 14.0 + vWorldPos.x * 2.3, sign(w) * 3.7 + vWorldPos.z * 2.1));"}
        float tearNotch = smoothstep(0.76, 0.94, tearN) * 0.26 * smoothstep(0.18, 0.70, u) * isSplitKelpMask;
        float serrate = (mix(0.89, 0.955, isSplitKelpMask) - tearNotch + toothAmp * sin(u * toothFreq + vWorldPos.y * 5.2 + vWorldPos.x * 3.4)) * organicTaper;
        ${isLite ? "" : "if (abs(w) > serrate) discard;"}

        vec3 N = normalize(vNormal);
        if (!gl_FrontFacing) N = -N;
        vec3 across = normalize(vAcross);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 sunDir = getUnderSunDir();
        vec3 sunCol = evalBeerSun(vWorldPos.y);
        float camDist = length(cameraPosition - vWorldPos);

        float close = smoothstep(14.5, 1.5, camDist);
        // Nano Banana 3 photographic corrugated Macrocystis blade tangent-space normal map!
        vec2 kelpUv = vec2(w * 0.5 + 0.5, u * 1.75 + fract(vWorldPos.x * 0.37 + vWorldPos.z * 0.29));
        ${isLite ? "vec3 kelpNMap = vec3(0.0, 0.0, 1.0);" : "vec3 kelpNMap = texture(uKelpNormalTex, kelpUv).xyz * 2.0 - 1.0;"}
        vec3 along = normalize(cross(N, across) + vec3(0.0, 0.001, 0.0));
        ${isLite ? "float bull1 = 0.5 + 0.5 * sin(u * 18.0 + w * 6.0 + vWorldPos.x * 1.7);" : "float bull1 = sgNoise2(vec2(u * 18.0 + vWorldPos.x * 1.7, w * 6.0 + vWorldPos.z * 1.7));"}
        float bull2 = 0.5 + 0.5 * clamp(kelpNMap.x * 0.7 + kelpNMap.y * 0.5, -0.5, 0.5);
        float midrib = exp(-w * w * 18.0);
        ${isLite ? "float kelpSssMap = 0.62;" : "float kelpSssMap = texture(uKelpSssTex, kelpUv).r;"}
        N = normalize(N + across * (kelpNMap.x * 0.86 * close) + along * (kelpNMap.y * 0.68 * close));

        float blotch = 0.90 + 0.18 * bull1;
        float middle = 1.0 - midrib * 0.24;
        float edge = smoothstep(0.72, 1.0, abs(w)) * 0.16 + 1.0;
        float toTip = mix(0.14, 1.16, smoothstep(0.0, 0.66, u));
        float heightGlow = smoothstep(0.05, 0.92, clamp(vWorldPos.y / 10.6, 0.0, 1.0));

        // Rich translucent olive-amber Macrocystis blade shading (eliminates harsh black zebra shadow-banding!)
        vec3 baseBlade = mix(vec3(0.026, 0.032, 0.008), vec3(0.175, 0.125, 0.018), 0.12 + 0.88 * heightGlow);
        vec3 tone = baseBlade * blotch * middle * edge * toTip * mix(0.58, 1.18, kelpSssMap);

        float wrapL = pow(max(0.0, (dot(N, sunDir) + 0.28) / 1.28), 1.48);
        BakedGISample gi = sampleBakedGI(vWorldPos, N);
        float giSun = mix(0.24, 1.26, gi.sunTrans);
        float coreShade = mix(0.44, 1.0, smoothstep(0.0, 0.56, u));
        float lowerDepthShadow = mix(0.72, 1.12, heightGlow);
        vec3 sunDirect = sunCol * (0.18 + 0.92 * wrapL) * lowerDepthShadow * giSun * mix(0.38, 1.0, gi.ao) * coreShade * uSunIntensity;
        vec3 ambient = (gi.indirect * 0.44 + gi.floorBounce * smoothstep(0.35, -0.55, N.y) * 0.44) * mix(0.46, 1.0, gi.ao) * coreShade;

        // Warm translucent golden-amber backlit subsurface scattering strictly when backlit
        float thickness = mix(0.18, 1.0, pow(1.0 - abs(w), 1.6)) * mix(1.0, 0.30, smoothstep(0.12, 0.95, u));
        float translucency = clamp((1.0 - thickness * 0.65) * mix(0.28, 1.48, kelpSssMap), 0.05, 1.35);
        vec3 sssDir = normalize(sunDir + N * 0.34);
        float backScatter = pow(clamp(dot(V, -sssDir), 0.0, 1.0), 2.6);
        float wrapTrans = pow(max(0.0, dot(-N, sunDir) * 0.50 + 0.50), 2.2);
        float rimTrans = pow(1.0 - max(dot(N, V), 0.0), 2.4);
        float isSplitKelp = 0.0; // Unified single scene
        vec3 baseSssTint = mix(vec3(2.95, 1.24, 0.02), vec3(4.35, 1.98, 0.05), translucency);
        vec3 splitSssTint = mix(vec3(1.45, 0.98, 0.24), vec3(2.15, 1.44, 0.32), translucency);
        vec3 sssTint = mix(baseSssTint, splitSssTint, isSplitKelp) * sunCol;
        vec3 amberGlow = mix(tone * 1.35, vec3(0.19, 0.14, 0.04), 0.44) * sssTint;
        tone *= mix(vec3(0.62, 0.52, 0.32), vec3(1.24, 0.92, 0.42), smoothstep(0.18, 0.84, u));
        float splitShadeDepth = mix(0.52, 1.04, smoothstep(0.05, 0.80, wrapL));
        float farRightDim = mix(1.0, 0.78, smoothstep(6.2, 9.6, vWorldPos.x) * isSplitKelp);
        float upperCanopyLit = smoothstep(7.6, 11.3, vWorldPos.y) * smoothstep(-0.5, 2.6, vWorldPos.x);
        // Organic 2D crinkled Macrocystis bullation (kills linear pinstripes!) + warm translucent olive-amber undersides (kills charcoal backs!)
        ${isLite ? "float orgBull = 0.5 + 0.5 * cos(u * 20.0 + vWorldPos.y * 1.8 + w * 8.0);" : "float orgBull = sgNoise2(vec2(u * 24.0 + vWorldPos.y * 1.8, w * 9.0 + sin(u * 14.0) * 0.6));"}
        float crinkleShade = mix(0.76, 1.14, orgBull * 0.52 + bull2 * 0.48);
        tone *= mix(0.86, 1.08, crinkleShade);
        vec3 oliveOchre = mix(vec3(0.38, 0.34, 0.13), vec3(0.92, 0.58, 0.16), upperCanopyLit);
        float liftedShadeDepth = mix(0.68, 1.05, smoothstep(0.05, 0.80, wrapL));
        tone = mix(tone, max(tone * oliveOchre * liftedShadeDepth * crinkleShade * farRightDim, vec3(0.022, 0.020, 0.006)), isSplitKelp * 0.95);
        float sssOccl = mix(0.30, 1.0, gi.ao) * mix(0.38, 1.0, coreShade) * farRightDim;
        // Soft natural translucent glow across the whole blade (kills sharp yellow outline!)
        float edgeThin = 0.84 + 0.24 * smoothstep(0.40, 0.95, abs(w));
        float splitUpperSss = mix(0.46, 1.24, upperCanopyLit) * mix(0.80, 1.14, orgBull) * edgeThin;
        // Soft margin rolloff strictly inside Split View eliminates stair-stepped bright aliased edge pixels! (Box 2!)
        float marginAA = mix(1.0, smoothstep(serrate, max(serrate - 0.16, 0.0), abs(w)), isSplitKelp);
        vec3 sss = amberGlow * (0.22 * wrapTrans + 4.95 * backScatter + 2.25 * rimTrans * marginAA) * translucency * sssOccl * (0.30 + 1.12 * heightGlow) * giSun * mix(1.0, splitUpperSss, isSplitKelp) * uSunIntensity;

        // Crisp wet mucilage specular highlight (margin-softened to prevent jagged edge sparkles!)
        vec3 H = normalize(sunDir + V);
        float spec = pow(max(dot(N, H), 0.0), 48.0) * mix(1.12, 0.48, isSplitKelp) * marginAA * (0.42 + 0.58 * heightGlow) * giSun * uSunIntensity;

        // Strictly sun-ray projected caustics: zero pasted floor on shadowed backsides, crisp focus on sun-facing folds + soft backlit transmission!
        vec3 bladeCaustRGB = sampleWorldCaustics(vWorldPos, uTime);
        float sunIncidence = pow(max(dot(N, sunDir), 0.0), 0.85);
        float backIncidence = pow(max(dot(-N, sunDir), 0.0), 1.15);
        float caustShadowMask = smoothstep(0.18, 0.88, gi.sunTrans) * mix(0.12, 1.0, gi.ao) * coreShade;
        vec3 caustCol = sunCol * vec3(1.32, 1.42, 1.16) * bladeCaustRGB * sunIncidence * caustShadowMask * 2.35 * uSunIntensity;
        vec3 caustTrans = amberGlow * bladeCaustRGB * backIncidence * translucency * sssOccl * (0.25 + 0.75 * heightGlow) * caustShadowMask * 0.95 * uSunIntensity;
        vec3 lit = tone * (sunDirect + ambient + caustCol) + sss + caustTrans + sunCol * vec3(0.86, 0.76, 0.38) * spec;
        vec3 foggedKelp = applyUnderwaterFog(lit, vWorldPos, cameraPosition);
        // Soften distant background kelp smoothly into the teal water column in Split View
        float bgHaze = isSplitKelp * smoothstep(14.5, 29.0, length(vWorldPos - cameraPosition)) * 0.36;
        vec3 bgTeal = getWaterVolumeColor(normalize(vWorldPos - cameraPosition)) * vec3(0.16, 0.56, 0.62);
        fragColor = vec4(finishOut(mix(foggedKelp, bgTeal, bgHaze)), 1.0);
      }`}
    `,
  });

  const floatMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { ...KELP_UNIFORMS },
    vertexShader: /* glsl */ `
      in vec4 aBase;
      in vec4 aAxis;
      in vec4 aOut;
      in float aSplitRole;

      out vec3 vWorldPos;
      out vec3 vNormal;

      void main() {
        vec3 axis = normalize(aAxis.xyz + vec3(0.0, 1e-4, 0.0));
        vec3 along = normalize(axis * 0.55 + normalize(aOut.xyz + vec3(1e-4, 0.0, 0.0)) * 0.85);
        vec3 flatDir = normalize(cross(axis, aOut.xyz) + vec3(1e-4, 0.0, 0.0));
        vec3 third = cross(along, flatDir);
        float isSplitFloatV = 0.0; // Unified single scene
        float isSplitOnlyFlt = step(5.0, aSplitRole);
        float cleanFltRole = aSplitRole - isSplitOnlyFlt * 10.0;
        if ((isSplitFloatV > 0.5 && cleanFltRole < 0.5) || (isSplitFloatV < 0.5 && isSplitOnlyFlt > 0.5)) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          return;
        }
        float fHero = step(1.5, cleanFltRole);
        float s = (aBase.w * 0.028 + 0.011) * mix(1.0, mix(1.85, 2.45, fHero), isSplitFloatV);
        vec3 wp = aBase.xyz
                + along * (position.y * (s * 2.05) + s * 0.85)
                + flatDir * (position.x * s)
                + third * (position.z * s);
        wp.x += (-1.20 * fHero) * isSplitFloatV;
        wp.z += (3.10 * fHero) * isSplitFloatV;
        float fltRise = smoothstep(6.2, 10.8, aBase.y);
        float fltSweep = pow(smoothstep(5.4, 11.0, aBase.y), 1.55);
        float fltSway = (sin(aBase.y * 0.72 + aBase.z * 0.45) * 0.34 + cos(aBase.y * 1.28 - aBase.x * 0.35) * 0.14) * smoothstep(1.2, 5.5, aBase.y);
        wp.y = min(11.85, wp.y);
        wp.x += (fltSweep * mix(0.55, 3.65, fHero) + fltSway) * isSplitFloatV;
        vec3 n = normalize(along * position.y + flatDir * position.x + third * position.z);
        vWorldPos = wp;
        vNormal = n;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}
      in vec3 vWorldPos;
      in vec3 vNormal;
      out vec4 fragColor;

      void main() {
        vec3 N = normalize(vNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 sunDir = getUnderSunDir();
        vec3 sunCol = evalBeerSun(vWorldPos.y);
        float NdotL = max(dot(N, sunDir), 0.0);
        vec3 col = vec3(0.048, 0.042, 0.008);
        vec3 H = normalize(sunDir + V);
        float spec = pow(max(dot(N, H), 0.0), 46.0) * 0.58 * uSunIntensity;
        vec3 sssDir = normalize(sunDir + N * 0.35);
        float backS = pow(clamp(dot(V, -sssDir), 0.0, 1.0), 2.4);
        float rimS = pow(1.0 - max(dot(N, V), 0.0), 2.2);
        vec3 floatSss = sunCol * vec3(1.22, 0.80, 0.10) * col * (0.14 + 1.45 * backS + 0.48 * rimS) * uSunIntensity;
        BakedGISample gi = sampleBakedGI(vWorldPos, N);
        float giSun = mix(0.30, 1.10, gi.sunTrans);
        vec3 floatCaust = sampleWorldCaustics(vWorldPos, uTime) * pow(max(NdotL, 0.0), 0.85) * smoothstep(0.18, 0.88, gi.sunTrans) * gi.ao;
        vec3 lit = col * (sunCol * (0.06 + 0.96 * NdotL) * giSun * uSunIntensity + sunCol * vec3(1.22, 1.28, 1.08) * floatCaust * 1.90 * uSunIntensity + gi.indirect * 0.48) + floatSss * giSun + sunCol * vec3(1.0, 0.95, 0.65) * spec * giSun;
        fragColor = vec4(finishOut(applyUnderwaterFog(lit, vWorldPos, cameraPosition)), 1.0);
      }
    `,
  });

  const rootMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { ...KELP_UNIFORMS },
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
      in vec3 vWorldPos;
      in vec3 vNormal;
      out vec4 fragColor;

      void main() {
        vec3 N = normalize(vNormal);
        vec3 sunDir = getUnderSunDir();
        vec3 sunCol = evalBeerSun(vWorldPos.y);
        float NdotL = max(dot(N, sunDir), 0.0);
        float mottle = 0.82 + 0.30 * sgNoise2(vWorldPos.xz * 18.0 + vWorldPos.y * 12.0);
        vec3 col = vec3(0.16, 0.13, 0.04) * mottle;
        BakedGISample gi = sampleBakedGI(vWorldPos, N);
        float giSun = mix(0.24, 1.05, gi.sunTrans);
        vec3 caustRGB = sampleWorldCaustics(vWorldPos, uTime) * pow(max(NdotL, 0.0), 0.85) * giSun;
        vec3 lit = col * (sunCol * (0.06 + 0.94 * NdotL) * giSun * gi.ao * uSunIntensity + gi.indirect * 0.60 + sunCol * vec3(1.28, 1.38, 1.18) * caustRGB * 2.40 * uSunIntensity);
        fragColor = vec4(finishOut(applyUnderwaterFog(lit, vWorldPos, cameraPosition)), 1.0);
      }
    `,
  });

  return { stipeMat, bladeMat, floatMat, rootMat };
}

function buildKelpSet(stipesMeta, chains, nodes, near, rng, isLite = false) {
  const stipeCount = stipesMeta.length;
  const segments = stipeCount * (nodes - 1);

  const rings = 2;
  const sides = 4;
  const tubePts = [];
  const tubeIdx = [];
  for (let r = 0; r <= rings; r++) {
    for (let s = 0; s <= sides; s++) {
      tubePts.push(r / rings, (s / sides) * Math.PI * 2, 0);
    }
  }
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < sides; s++) {
      const a = r * (sides + 1) + s;
      const b = a + sides + 1;
      tubeIdx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const tubeGeo = new THREE.InstancedBufferGeometry();
  tubeGeo.setAttribute('position', new THREE.Float32BufferAttribute(tubePts, 3));
  tubeGeo.setIndex(tubeIdx);
  const ends = ['aP0', 'aP1', 'aP2', 'aP3'].map((name) => {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(segments * 4), 4);
    tubeGeo.setAttribute(name, a);
    return a;
  });
  // Compute per-stipe Split View role: 0=hide intrusive foreground stalks (z>-7.2 or blocking right boulder), 1=clean vertical midground stalks, 2=hero right-arching canopy stalk
  const stipeRoles = new Float32Array(stipeCount);
  for (let i = 0; i < stipeCount; i++) {
    const spec = chains.specs[i];
    if (spec.parent !== undefined) {
      // Inherit parent stipe role so branches NEVER float detached if their parent stipe was hidden! (NB3 Box 06!)
      const parentIdx = Math.floor(spec.parent / nodes);
      stipeRoles[i] = (parentIdx >= 0 && parentIdx < i) ? stipeRoles[parentIdx] : 0.0;
      continue;
    }
    const r = spec.root;
    // Also cull lone isolated mid-left background stalks that read as unanchored floating clumps (NB3 Box 06!)
    if (r.z > -7.2 || (r.x > 6.0 && r.z > -12.0) || (r.x < -5.8 && r.z > -10.0) || (r.x > -4.2 && r.x < -2.2 && r.z > -13.0) || (r.x < -4.4 && r.z > -32.0)) {
      stipeRoles[i] = 0.0;
    } else if (r.x > 2.5 && r.x < 4.5 && r.z <= -10.0 && r.z >= -14.0) {
      stipeRoles[i] = 2.0;
    } else {
      stipeRoles[i] = 1.0;
    }
  }
  const tubeRoleArr = new Float32Array(segments);
  for (let i = 0; i < stipeCount; i++) {
    for (let k = 0; k < nodes - 1; k++) {
      tubeRoleArr[i * (nodes - 1) + k] = stipeRoles[i];
    }
  }
  tubeGeo.setAttribute('aSplitRole', new THREE.InstancedBufferAttribute(tubeRoleArr, 1));
  tubeGeo.instanceCount = segments;

  const sites = [];
  for (let i = 0; i < stipeCount; i++) {
    const meta = stipesMeta[i];
    const baseRole = stipeRoles[i];
    // Dense count in Split View (4 blades/node near, 3 far) while j>=2 is culled in Air/Underwater via +10.0 role tag!
    const perNode = isLite ? (near ? 2 : 1) : ((baseRole > 0.5) ? (near ? 4 : 3) : 2);
    for (let k = 1; k < nodes; k++) {
      if (isLite && !near && (k % 2 === 0)) continue;
      for (let j = 0; j < perNode; j++) {
        const tip = k / (nodes - 1);
        const crownTaper = tip > 0.76 ? (1.0 - ((tip - 0.76) / 0.24) * 0.58) : 1.0;
        const size = (meta.length < 7.0 ? (0.62 + 0.38 * (1.0 - tip)) : (0.86 + 0.24 * Math.sin(tip * Math.PI))) * crownTaper * meta.scale;
        const turn = k * 2.3999632 + j * (Math.PI * 2.0 / perNode) + (rng() - 0.5) * 0.65;
        sites.push({
          stipe: i,
          node: k,
          length: (0.80 + rng() * 0.54) * size,
          width: (0.086 + rng() * 0.050) * size,
          phase: rng() * 100.0,
          cx: Math.cos(turn),
          cz: Math.sin(turn),
          splitOnly: j >= 2,
        });
      }
    }
  }

  // Smooth curvy ribbons (along=7 near, along=4 far) with across=1 quad-strip -> 2x dense blades within mobile <200k tri budget!
  const along = isLite ? (near ? 4 : 2) : (near ? 10 : 5);
  const across = 1;
  const leafPts = [];
  const leafIdx = [];
  for (let a = 0; a <= along; a++) {
    for (let c = 0; c <= across; c++) {
      leafPts.push(a / along, (c / across) * 2 - 1, 0);
    }
  }
  for (let a = 0; a < along; a++) {
    for (let c = 0; c < across; c++) {
      const i = a * (across + 1) + c;
      const j = i + across + 1;
      leafIdx.push(i, j, i + 1, i + 1, j, j + 1);
    }
  }
  const leafGeo = new THREE.InstancedBufferGeometry();
  leafGeo.setAttribute('position', new THREE.Float32BufferAttribute(leafPts, 3));
  leafGeo.setIndex(leafIdx);

  const makeAttr = (name) => {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(sites.length * 4), 4);
    leafGeo.setAttribute(name, a);
    return a;
  };
  const baseAttr   = makeAttr('aBase');
  const axisAttr   = makeAttr('aAxis');
  const streamAttr = makeAttr('aFlow');
  const outAttr    = makeAttr('aOut');
  leafGeo.instanceCount = sites.length;

  const siteRoleArr = new Float32Array(sites.length);
  for (let i = 0; i < sites.length; i++) {
    baseAttr.array[i * 4 + 3]   = sites[i].length;
    axisAttr.array[i * 4 + 3]   = sites[i].phase;
    streamAttr.array[i * 4 + 3] = sites[i].width;
    siteRoleArr[i] = stipeRoles[sites[i].stipe] + (sites[i].splitOnly ? 10.0 : 0.0);
  }
  const siteRoleAttr = new THREE.InstancedBufferAttribute(siteRoleArr, 1);
  leafGeo.setAttribute('aSplitRole', siteRoleAttr);

  let floatGeo = null;
  if (near) {
    const sph = new THREE.SphereGeometry(1, 4, 3);
    floatGeo = new THREE.InstancedBufferGeometry();
    floatGeo.setAttribute('position', sph.getAttribute('position'));
    floatGeo.setAttribute('normal', sph.getAttribute('normal'));
    floatGeo.setIndex(sph.getIndex());
    floatGeo.setAttribute('aBase', baseAttr);
    floatGeo.setAttribute('aAxis', axisAttr);
    floatGeo.setAttribute('aOut', outAttr);
    floatGeo.setAttribute('aSplitRole', siteRoleAttr);
    floatGeo.instanceCount = sites.length;
    sph.dispose();
  }

  return { stipesMeta, chains, nodes, tubeGeo, ends, leafGeo, floatGeo, baseAttr, axisAttr, streamAttr, outAttr, sites };
}

const _tan = new THREE.Vector3();
const _out = new THREE.Vector3();

function fillKelpSet(built) {
  const { stipesMeta, chains, nodes, ends, baseAttr, axisAttr, streamAttr, outAttr, sites } = built;
  const p = chains.shown;
  const rel = chains.stream;
  const e0 = ends[0].array, e1 = ends[1].array, e2 = ends[2].array, e3 = ends[3].array;
  const last = nodes - 1;
  let o = 0;

  for (let i = 0; i < stipesMeta.length; i++) {
    const first = i * nodes;
    const thick = stipesMeta[i].thick;
    for (let k = 0; k < last; k++) {
      const q0 = (first + Math.max(0, k - 1)) * 3;
      const q1 = (first + k) * 3;
      const q2 = (first + k + 1) * 3;
      const q3 = (first + Math.min(last, k + 2)) * 3;
      e0[o] = p[q0]; e0[o + 1] = p[q0 + 1]; e0[o + 2] = p[q0 + 2];
      e1[o] = p[q1]; e1[o + 1] = p[q1 + 1]; e1[o + 2] = p[q1 + 2];
      e2[o] = p[q2]; e2[o + 1] = p[q2 + 1]; e2[o + 2] = p[q2 + 2];
      e3[o] = p[q3]; e3[o + 1] = p[q3 + 1]; e3[o + 2] = p[q3 + 2];
      const tipFrac1 = k / last;
      const tipFrac2 = (k + 1) / last;
      e1[o + 3] = (0.030 - 0.012 * Math.min(1, k / 6)) * (1.0 - 0.45 * (tipFrac1 * tipFrac1 * tipFrac1)) * thick;
      e2[o + 3] = (0.030 - 0.012 * Math.min(1, (k + 1) / 6)) * (1.0 - 0.45 * (tipFrac2 * tipFrac2 * tipFrac2)) * thick;
      o += 4;
    }
  }
  for (const a of ends) a.needsUpdate = true;

  const b = baseAttr.array, a = axisAttr.array, f = streamAttr.array, out = outAttr.array;
  for (let i = 0; i < sites.length; i++) {
    const site = sites[i];
    const first = site.stipe * nodes;
    const q = (first + site.node) * 3;
    const before = (first + Math.max(0, site.node - 1)) * 3;
    const after = (first + Math.min(last, site.node + 1)) * 3;
    _tan.set(p[after] - p[before], p[after + 1] - p[before + 1], p[after + 2] - p[before + 2]).normalize();
    const tx = _tan.x, ty = _tan.y, tz = _tan.z;
    const d = site.cx * tx + site.cz * tz;
    _out.set(site.cx - tx * d - 0.3 * tz, -ty * d, site.cz - tz * d + 0.3 * tx).normalize();

    const j = i * 4;
    b[j] = p[q];       b[j + 1] = p[q + 1];   b[j + 2] = p[q + 2];
    a[j] = _tan.x;     a[j + 1] = _tan.y;     a[j + 2] = _tan.z;
    f[j] = rel[q];     f[j + 1] = rel[q + 1]; f[j + 2] = rel[q + 2];
    out[j] = _out.x;   out[j + 1] = _out.y;   out[j + 2] = _out.z;
  }
  baseAttr.needsUpdate = true;
  axisAttr.needsUpdate = true;
  streamAttr.needsUpdate = true;
  outAttr.needsUpdate = true;
}

export function createGiantKelpForest(isLite = false) {
  const group = new THREE.Group();
  const rng = createRng(774411);

  const stalks = [
    { x: -5.05, z:  9.0, scale: 1.12, tier: 0, phase: 0.4, stems: 2, heroClose: true },
    { x: -3.65, z:  7.4, scale: 1.16, tier: 0, phase: 1.6, stems: 3, heroClose: true },
    { x: -4.75, z:  3.6, scale: 1.08, tier: 0, phase: 2.8, stems: 2, heroClose: true },
    { x: -1.75, z:  2.1, scale: 1.14, tier: 0, phase: 4.1, stems: 2, heroClose: true },

    { x:  4.55, z:  8.8, scale: 1.16, tier: 0, phase: 1.1, stems: 2, heroClose: true },
    { x:  3.30, z:  5.2, scale: 1.15, tier: 0, phase: 2.3, stems: 3, heroClose: true },
    { x:  5.05, z:  1.4, scale: 1.06, tier: 0, phase: 3.5, stems: 2, heroClose: false },
    { x:  2.10, z: -1.2, scale: 1.10, tier: 0, phase: 5.0, stems: 2, heroClose: false },

    { x: -1.95, z: -5.2, scale: 1.06, tier: 0, phase: 2.2, stems: 2, heroClose: false },
    { x:  3.5,  z: -6.0, scale: 1.06, tier: 0, phase: 3.1, stems: 2, heroClose: false },
    { x:  4.6,  z: -4.4, scale: 1.10, tier: 1, phase: 1.8, stems: 2, heroClose: false },
    { x: -3.6,  z: -10.8, scale: 1.00, tier: 0, phase: 5.2, stems: 2, heroClose: false },
    { x:  3.8,  z: -11.8, scale: 1.00, tier: 0, phase: 0.5, stems: 2, heroClose: false },

    { x: -6.8,  z:  3.8, scale: 1.05, tier: 1, phase: 0.7, stems: 1 },
    { x: -6.0,  z: -2.4, scale: 1.02, tier: 1, phase: 0.9, stems: 1 },
    { x: -7.2,  z: -7.5, scale: 1.00, tier: 1, phase: 3.7, stems: 1 },
    { x: -5.4,  z: -15.4, scale: 0.96, tier: 1, phase: 1.4, stems: 1 },
    { x: -2.9,  z: -18.8, scale: 0.94, tier: 1, phase: 2.9, stems: 2 },
    { x:  6.7,  z:  3.6, scale: 1.05, tier: 1, phase: 1.5, stems: 1 },
    { x:  5.8,  z: -3.6, scale: 1.02, tier: 1, phase: 1.8, stems: 1 },
    { x:  6.9,  z: -9.2, scale: 1.00, tier: 1, phase: 4.6, stems: 1 },
    { x:  5.2,  z: -16.0, scale: 0.96, tier: 1, phase: 2.1, stems: 1 },
    { x:  3.2,  z: -19.2, scale: 0.94, tier: 1, phase: 3.8, stems: 2 },
  ];

  for (let i = 0; i < 12; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const z = -22.0 - rng() * 22.0;
    const cx = getCorridorCenterX(z);
    stalks.push({
      x: cx + side * (3.2 + rng() * 6.5),
      z,
      scale: 0.88 + rng() * 0.24,
      tier: 1,
      phase: rng() * Math.PI * 2,
      stems: 1,
    });
  }

  for (const pl of stalks) pl.y = getSeabedY(pl.x, pl.z);

  const nearSpecs = [], nearMeta = [];
  const farSpecs = [], farMeta = [];

  for (const pl of stalks) {
    const isNear = pl.tier === 0;
    const specs = isNear ? nearSpecs : farSpecs;
    const meta = isNear ? nearMeta : farMeta;
    const count = pl.stems || 1;
    for (let s = 0; s < count; s++) {
      const a = (s / count) * Math.PI * 2 + pl.phase;
      const rad = count > 1 ? 0.14 : 0.0;
      const rx = pl.x + Math.cos(a) * rad;
      const rz = pl.z + Math.sin(a) * rad;
      const ry = getSeabedY(rx, rz) - 0.32;
      const waterDepth = Math.max(4.0, SURFACE_Y - ry);
      const grown = (s === 0) || (rng() < 0.65);
      const length = grown
        ? waterDepth * (0.86 + rng() * 0.11)
        : waterDepth * (0.58 + rng() * 0.24);
      meta.push({ scale: pl.scale, length, thick: 1.0, heroClose: !!pl.heroClose });
      specs.push({
        root: new THREE.Vector3(rx, ry, rz),
        length,
        lift: 0.48 + rng() * 0.24,
        lean: new THREE.Vector3(0.24 + (rng() - 0.5) * 0.46, 1.55, -0.08 + (rng() - 0.5) * 0.42),
      });
    }
  }

  const mainNearCount = nearSpecs.length;
  for (let i = 0; i < mainNearCount; i++) {
    if (!nearMeta[i].heroClose || rng() > 0.45) continue;
    const from = nearSpecs[i];
    const node = 4 + Math.floor(rng() * 5);
    const up = Math.min(0.85, (node / (NEAR_NODES - 1)) * (from.length / Math.max(4.0, SURFACE_Y - from.root.y)));
    const root = from.root.clone().setY(from.root.y + up * (SURFACE_Y - from.root.y) * 0.85);
    const maxBranch = Math.max(0.0, (SURFACE_Y - 0.70) - root.y);
    const length = Math.min(maxBranch, 1.6 + rng() * 2.0);
    if (length < 1.2) continue;
    nearMeta.push({ scale: nearMeta[i].scale * 0.82, length, thick: 0.65, heroClose: false });
    nearSpecs.push({
      root,
      length,
      lift: 0.58 + rng() * 0.24,
      lean: new THREE.Vector3((rng() - 0.5) * 0.36, 1.55, (rng() - 0.5) * 0.36),
      parent: i * NEAR_NODES + node,
    });
  }

  const nearChains = new KelpChains(nearSpecs, NEAR_NODES, getSeabedY, 160);
  const farChains  = new KelpChains(farSpecs,  FAR_NODES,  getSeabedY, 120);

  const nearBuilt = buildKelpSet(nearMeta, nearChains, NEAR_NODES, true, rng, isLite);
  const farBuilt  = buildKelpSet(farMeta,  farChains,  FAR_NODES,  false, rng, isLite);
  fillKelpSet(nearBuilt);
  fillKelpSet(farBuilt);

  const { stipeMat, bladeMat, floatMat, rootMat } = create17KelpMaterials(isLite);

  const addMesh = (geo, mat, inRefl = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false;
    m.matrixAutoUpdate = false;
    m.updateMatrix();
    if (inRefl) m.layers.enable(1);
    group.add(m);
    return m;
  };

  addMesh(nearBuilt.tubeGeo,  stipeMat);
  addMesh(nearBuilt.leafGeo,  bladeMat);
  if (!isLite) addMesh(nearBuilt.floatGeo, floatMat, false);
  if (!isLite) addMesh(farBuilt.tubeGeo, stipeMat);
  if (!isLite) addMesh(farBuilt.leafGeo,   bladeMat);

  if (!isLite) {
    const holdfastGeo = buildHoldfastGeometry(stalks, rng);
    addMesh(holdfastGeo, rootMat, false);
  }

  function update(dt, curStr = 1.0) {
    if (isLite) return;
    nearChains.update(dt, curStr);
    farChains.update(dt, curStr);
    fillKelpSet(nearBuilt);
    fillKelpSet(farBuilt);
  }

  return { group, stalks, update };
}
