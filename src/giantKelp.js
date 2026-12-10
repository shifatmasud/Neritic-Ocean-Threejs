import * as THREE from 'three';
import {
  SURFACE_Y,
  KELP_UNIFORMS,
  UNDERWATER_GLSL_COMMON,
  getSeabedY,
  getCorridorCenterX,
  createRng,
} from './kelpConstants.js';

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
    this.softBuoyTop = SURFACE_Y - 1.55;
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
    this.carry = Math.min(this.carry + Math.max(0, delta), STEP * 4);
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
    const fresh = (this.ticks++ % 2) === 0;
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

function create17KelpMaterials() {
  const stipeMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { ...KELP_UNIFORMS },
    vertexShader: /* glsl */ `
      in vec4 aP0;
      in vec4 aP1;
      in vec4 aP2;
      in vec4 aP3;

      out vec3 vWorldPos;
      out vec3 vNormal;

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
        float radius = mix(aP1.w, aP2.w, t);
        vec3 wp = centre + n * radius;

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
        float hFrac = clamp(vWorldPos.y / 10.6, 0.0, 1.0);
        vec3 baseCol = mix(vec3(0.10, 0.09, 0.02), vec3(0.32, 0.25, 0.045), smoothstep(0.0, 0.9, hFrac));
        float into = pow(max(dot(-V, sunDir), 0.0), 2.5);
        vec3 through = baseCol * 0.42 * sunCol * vec3(1.18, 0.88, 0.28) * (into * 0.90 + 0.05) * uSunIntensity;
        BakedGISample gi = sampleBakedGI(vWorldPos, N);
        float giSun = mix(0.28, 1.10, gi.sunTrans);
        float caust = sampleOrganicCaustics(vWorldPos, uTime) * max(0.0, N.y * 0.5 + 0.5) * giSun;
        vec3 lit = baseCol * (sunCol * (0.05 + 0.96 * NdotL) * giSun * uSunIntensity + gi.indirect * 0.54 + sunCol * caust * 0.48 * uSunIntensity) + through * giSun;
        fragColor = vec4(applyUnderwaterFog(lit, vWorldPos, cameraPosition), 1.0);
      }
    `,
  });

  const bladeMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.DoubleSide,
    uniforms: { ...KELP_UNIFORMS },
    vertexShader: /* glsl */ `
      ${UNDERWATER_GLSL_COMMON}

      in vec4 aBase;
      in vec4 aAxis;
      in vec4 aFlow;
      in vec4 aOut;

      out vec3 vWorldPos;
      out vec3 vNormal;
      out vec3 vAcross;
      out vec2 vLeafUv;
      out float vCaust;

      void main() {
        float u = position.x;
        float w = position.y;
        float L = aBase.w;
        float phase = aAxis.w;
        float halfW = aFlow.w;

        vec3 axis = normalize(aAxis.xyz + vec3(0.0, 1e-4, 0.0));
        vec3 outward = normalize(aOut.xyz + vec3(1e-4, 0.0, 0.0));
        float rPitch = sin(phase * 1.73) * 0.34;
        float rYaw   = cos(phase * 2.19) * 0.28;
        vec3 startDir = normalize(axis * (0.36 + rPitch * 0.55) + outward * 0.84 + vec3(0.14 + rYaw * 0.35, -0.16 + rPitch * 0.45, rYaw * 0.25));
        vec3 carried  = normalize(axis * (0.14 + rPitch * 0.40) + outward * 0.46 + aFlow.xyz * 2.15 + vec3(0.24 + rYaw * 0.30, -0.34 + rPitch * 0.50, -0.08 - rYaw * 0.25));

        vec3 P1 = startDir * (L * 0.36);
        vec3 P2 = carried * L;
        float one = 1.0 - u;
        vec3 centre = P1 * (2.0 * one * u) + P2 * (u * u);
        vec3 T = normalize(P1 * (2.0 * one) + (P2 - P1) * (2.0 * u) + vec3(0.0, 1e-5, 0.0));
        vec3 flatDir = normalize(cross(axis, outward) + vec3(1e-4, 0.0, 0.0));
        vec3 N = normalize(cross(T, flatDir));

        float twist = sin(u * 2.6 + phase) * 0.68;
        vec3 across = normalize(cross(N, T));
        float ct = cos(twist), st = sin(twist);
        vec3 turned = across * ct + N * st;
        N = N * ct - across * st;
        across = turned;

        float flutter = sin(uTime * 1.45 + phase - u * 5.2) * (L * 0.036) * (u * u);
        centre += N * flutter;

        float W = halfW * smoothstep(0.0, 0.09, u) * pow(max(sin(u * 3.14159265), 0.0), 0.72) * (1.0 - smoothstep(0.78, 1.0, u) * 0.42);

        float freq = L * 36.0;
        float ruffle = W * 0.56 * (w * w) * sin(u * freq + phase * 3.0);
        float pock = W * 0.05 * sin(u * freq * 2.7) * cos(w * 9.0);
        float bulge = ruffle + pock;

        vec3 placed = aBase.xyz + centre + across * (w * W) + N * bulge;

        float dW = W * 0.84 * w * sin(u * freq + phase * 3.0)
                 - W * 0.45 * sin(u * freq * 2.7) * sin(w * 9.0);
        float dU = W * 0.42 * (w * w) * freq * cos(u * freq + phase * 3.0);
        vec3 finalN = normalize(N - across * (dW / max(W, 0.004)) - T * (dU / max(L, 0.1)) * 0.30);

        vWorldPos = placed;
        vNormal = finalN;
        vAcross = across;
        vLeafUv = vec2(u, w);
        vCaust = sampleOrganicCaustics(placed, uTime) * max(0.0, finalN.y * 0.5 + 0.5);

        gl_Position = projectionMatrix * viewMatrix * vec4(placed, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}

      in vec3 vWorldPos;
      in vec3 vNormal;
      in vec3 vAcross;
      in vec2 vLeafUv;
      in float vCaust;
      out vec4 fragColor;

      void main() {
        float u = vLeafUv.x;
        float w = vLeafUv.y;
        // Organic serrated/ruffled Macrocystis blade margin (0 extra tris!)
        float organicTaper = 1.0 - smoothstep(0.62, 1.0, u) * 0.42;
        float serrate = (0.89 + 0.11 * sin(u * 54.0 + vWorldPos.y * 5.2 + vWorldPos.x * 3.4)) * organicTaper;
        if (abs(w) > serrate) discard;

        vec3 N = normalize(vNormal);
        if (!gl_FrontFacing) N = -N;
        vec3 across = normalize(vAcross);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 sunDir = getUnderSunDir();
        vec3 sunCol = evalBeerSun(vWorldPos.y);
        float camDist = length(cameraPosition - vWorldPos);

        float close = smoothstep(14.5, 1.5, camDist);
        // Organic Macrocystis corrugated bullations (replaces regular corduroy stripes!)
        float bull1 = sgNoise2(vec2(u * 24.0 + vWorldPos.x * 2.1, w * 7.5 + vWorldPos.z * 2.1));
        float bull2 = sgNoise2(vec2(u * 52.0 - vWorldPos.z * 3.0, w * 14.0));
        float crinkle = sin(u * 34.0 + abs(w) * 8.0 + bull1 * 3.6) * 0.14;
        float bullGrad = (bull1 - 0.5) * 0.36 + (bull2 - 0.5) * 0.18 + crinkle;
        float midrib = exp(-w * w * 18.0);
        N = normalize(N + across * (bullGrad * close) + vec3(0.0, ((bull2 - 0.5) * 0.16 + crinkle * 0.35) * close, 0.0));

        float blotch = 0.84 + 0.30 * bull1;
        float middle = 1.0 - midrib * 0.24;
        float edge = smoothstep(0.72, 1.0, abs(w)) * 0.16 + 1.0;
        float toTip = mix(0.62, 1.08, smoothstep(0.0, 0.55, u));
        float heightGlow = smoothstep(0.05, 0.92, clamp(vWorldPos.y / 10.6, 0.0, 1.0));

        // Authentic dark wet olive-brown shaded kelp -> warm golden-amber backlit canopy
        vec3 baseBlade = mix(vec3(0.022, 0.030, 0.005), vec3(0.145, 0.102, 0.012), 0.14 + 0.86 * heightGlow);
        vec3 tone = baseBlade * blotch * middle * edge * toTip * (0.88 + 0.24 * bull2);

        float wrapL = max(0.0, (dot(N, sunDir) + 0.10) / 1.10);
        BakedGISample gi = sampleBakedGI(vWorldPos, N);
        float giSun = mix(0.24, 1.12, gi.sunTrans);
        vec3 sunDirect = sunCol * (0.04 + 1.05 * wrapL) * (0.48 + 0.56 * heightGlow) * giSun * uSunIntensity;
        vec3 ambient = gi.indirect * 0.28 + gi.floorBounce * smoothstep(0.30, -0.55, N.y) * 0.18;

        // Warm translucent golden-amber backlit subsurface scattering strictly when backlit
        float thickness = mix(0.18, 1.0, pow(1.0 - abs(w), 1.6)) * mix(1.0, 0.30, smoothstep(0.12, 0.95, u));
        float translucency = 1.0 - thickness * 0.65;
        vec3 sssDir = normalize(sunDir + N * 0.34);
        float backScatter = pow(clamp(dot(V, -sssDir), 0.0, 1.0), 2.6);
        float wrapTrans = pow(max(0.0, dot(-N, sunDir) * 0.50 + 0.50), 2.2);
        float rimTrans = pow(1.0 - max(dot(N, V), 0.0), 2.4);
        vec3 sssTint = mix(vec3(1.45, 0.72, 0.05), vec3(2.10, 1.24, 0.12), translucency) * sunCol;
        vec3 amberGlow = mix(tone * 1.45, vec3(0.18, 0.12, 0.015), 0.42) * sssTint;
        vec3 sss = amberGlow * (0.28 * wrapTrans + 2.15 * backScatter + 0.62 * rimTrans) * translucency * (0.48 + 0.68 * heightGlow) * giSun * uSunIntensity;

        // Crisp wet mucilage specular highlight + projected caustics dancing on fronds!
        vec3 H = normalize(sunDir + V);
        float spec = pow(max(dot(N, H), 0.0), 18.0) * 0.14 * (0.45 + 0.55 * heightGlow) * giSun * uSunIntensity;

        float bladeCaust = max(vCaust, sampleOrganicCaustics(vWorldPos, uTime) * (0.45 + 0.55 * wrapL));
        vec3 caustCol = sunCol * bladeCaust * giSun * 1.85 * uSunIntensity;
        vec3 lit = tone * (sunDirect + ambient + caustCol) + sss + sunCol * vec3(0.86, 0.76, 0.38) * spec;
        fragColor = vec4(applyUnderwaterFog(lit, vWorldPos, cameraPosition), 1.0);
      }
    `,
  });

  const floatMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { ...KELP_UNIFORMS },
    vertexShader: /* glsl */ `
      in vec4 aBase;
      in vec4 aAxis;
      in vec4 aOut;

      out vec3 vWorldPos;
      out vec3 vNormal;

      void main() {
        vec3 axis = normalize(aAxis.xyz + vec3(0.0, 1e-4, 0.0));
        vec3 along = normalize(axis * 0.55 + normalize(aOut.xyz + vec3(1e-4, 0.0, 0.0)) * 0.85);
        vec3 flatDir = normalize(cross(axis, aOut.xyz) + vec3(1e-4, 0.0, 0.0));
        vec3 third = cross(along, flatDir);
        float s = aBase.w * 0.028 + 0.011;
        vec3 wp = aBase.xyz
                + along * (position.y * (s * 1.85) + s * 0.78)
                + flatDir * (position.x * s)
                + third * (position.z * s);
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
        vec3 lit = col * (sunCol * (0.06 + 0.96 * NdotL) * giSun * uSunIntensity + gi.indirect * 0.48) + floatSss * giSun + sunCol * vec3(1.0, 0.95, 0.65) * spec * giSun;
        fragColor = vec4(applyUnderwaterFog(lit, vWorldPos, cameraPosition), 1.0);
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
        float caust = sampleOrganicCaustics(vWorldPos, uTime) * max(0.0, N.y * 0.5 + 0.5) * giSun;
        vec3 lit = col * (sunCol * (0.06 + 0.94 * NdotL) * giSun * gi.ao * uSunIntensity + gi.indirect * 0.60 + sunCol * caust * 0.48 * uSunIntensity);
        fragColor = vec4(applyUnderwaterFog(lit, vWorldPos, cameraPosition), 1.0);
      }
    `,
  });

  return { stipeMat, bladeMat, floatMat, rootMat };
}

function buildKelpSet(stipesMeta, chains, nodes, near, rng) {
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
  tubeGeo.instanceCount = segments;

  const sites = [];
  for (let i = 0; i < stipeCount; i++) {
    const meta = stipesMeta[i];
    const perNode = 2;
    for (let k = 1; k < nodes; k++) {
      for (let j = 0; j < perNode; j++) {
        const tip = k / (nodes - 1);
        const crownTaper = tip > 0.76 ? (1.0 - ((tip - 0.76) / 0.24) * 0.58) : 1.0;
        const size = (meta.length < 7.0 ? (0.62 + 0.38 * (1.0 - tip)) : (0.86 + 0.24 * Math.sin(tip * Math.PI))) * crownTaper * meta.scale;
        const turn = k * 2.3999632 + j * Math.PI + (rng() - 0.5) * 0.75;
        sites.push({
          stipe: i,
          node: k,
          length: (0.80 + rng() * 0.54) * size,
          width: (0.086 + rng() * 0.050) * size,
          phase: rng() * 100.0,
          cx: Math.cos(turn),
          cz: Math.sin(turn),
        });
      }
    }
  }

  const along = near ? 6 : 2;
  const across = 2;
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

  for (let i = 0; i < sites.length; i++) {
    baseAttr.array[i * 4 + 3]   = sites[i].length;
    axisAttr.array[i * 4 + 3]   = sites[i].phase;
    streamAttr.array[i * 4 + 3] = sites[i].width;
  }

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
      e1[o + 3] = (0.030 - 0.012 * Math.min(1, k / 6)) * (1.0 - 0.45 * Math.pow(tipFrac1, 3.0)) * thick;
      e2[o + 3] = (0.030 - 0.012 * Math.min(1, (k + 1) / 6)) * (1.0 - 0.45 * Math.pow(tipFrac2, 3.0)) * thick;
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

export function createGiantKelpForest() {
  const group = new THREE.Group();
  const rng = createRng(774411);

  const stalks = [
    { x: -5.05, z:  9.0, scale: 1.12, tier: 0, phase: 0.4, stems: 2, heroClose: true },
    { x: -3.05, z:  7.8, scale: 1.18, tier: 0, phase: 1.6, stems: 3, heroClose: true },
    { x: -4.75, z:  3.6, scale: 1.08, tier: 0, phase: 2.8, stems: 2, heroClose: true },
    { x: -2.55, z:  1.7, scale: 1.14, tier: 0, phase: 4.1, stems: 2, heroClose: true },

    { x:  4.55, z:  8.8, scale: 1.16, tier: 0, phase: 1.1, stems: 2, heroClose: true },
    { x:  3.30, z:  5.2, scale: 1.15, tier: 0, phase: 2.3, stems: 3, heroClose: true },
    { x:  5.05, z:  1.4, scale: 1.06, tier: 0, phase: 3.5, stems: 2, heroClose: false },
    { x:  2.75, z: -0.6, scale: 1.10, tier: 0, phase: 5.0, stems: 2, heroClose: false },

    { x: -3.2,  z: -4.6, scale: 1.06, tier: 0, phase: 2.2, stems: 2, heroClose: false },
    { x:  3.5,  z: -6.0, scale: 1.06, tier: 0, phase: 3.1, stems: 2, heroClose: false },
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
      const ry = getSeabedY(rx, rz) + 0.06;
      const waterDepth = Math.max(4.0, SURFACE_Y - ry);
      const grown = (s === 0) || (rng() < 0.65);
      const length = grown
        ? waterDepth * (0.68 + rng() * 0.16)
        : waterDepth * (0.44 + rng() * 0.24);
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
    const maxBranch = Math.max(0.0, (SURFACE_Y - 1.8) - root.y);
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

  const nearBuilt = buildKelpSet(nearMeta, nearChains, NEAR_NODES, true, rng);
  const farBuilt  = buildKelpSet(farMeta,  farChains,  FAR_NODES,  false, rng);
  fillKelpSet(nearBuilt);
  fillKelpSet(farBuilt);

  const { stipeMat, bladeMat, floatMat, rootMat } = create17KelpMaterials();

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
  addMesh(nearBuilt.floatGeo, floatMat, false);
  addMesh(farBuilt.tubeGeo,   stipeMat);
  addMesh(farBuilt.leafGeo,   bladeMat);

  const holdfastGeo = buildHoldfastGeometry(stalks, rng);
  addMesh(holdfastGeo, rootMat, false);

  function update(dt, curStr = 1.0) {
    nearChains.update(dt, curStr);
    farChains.update(dt, curStr);
    fillKelpSet(nearBuilt);
    fillKelpSet(farBuilt);
  }

  return { group, stalks, update };
}
