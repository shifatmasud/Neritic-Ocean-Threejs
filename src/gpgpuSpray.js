import * as THREE from 'three';
import {
  SURFACE_Y,
  KELP_UNIFORMS,
  UNDERWATER_GLSL_COMMON,
} from './kelpConstants.js';
import { FFT_OCEAN_GLSL } from './fftOcean.js';

// =========================================================================
// GPGPU VOLUMETRIC SWELL SPRAY & FINE FOAM PARTICLE SIMULATION (WEBGL2)
// - Ping-pong RGBA16F GPU simulation (posLife + velRole) sampling live
//   NOAA 46060 3-cascade 2D FFT wave crests directly on the GPU!
// - Shade Device Lab tuned:
//     * Mobile (Adreno 506): 48x48 = 2,304 tiny particles (72 KB VRAM)
//     * Desktop (Intel UHD 600): 64x64 = 4,096 tiny particles (128 KB VRAM)
// - Zero CPU per-particle loop, zero triangles, 1 Points draw call,
//   strictly above displaced wave surface (hardware depth-occluded from
//   underwater with ZERO camera-position triggers!).
// =========================================================================

export function createGpgpuWaveSpray(renderer, fftOcean, isMobileDev = false) {
  const TEX_SIZE = isMobileDev ? 56 : 72;
  const PARTICLE_COUNT = TEX_SIZE * TEX_SIZE;

  const rtOpts = {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    type: THREE.HalfFloatType,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  };

  const posRT = [
    new THREE.WebGLRenderTarget(TEX_SIZE, TEX_SIZE, rtOpts),
    new THREE.WebGLRenderTarget(TEX_SIZE, TEX_SIZE, rtOpts),
  ];
  const velRT = [
    new THREE.WebGLRenderTarget(TEX_SIZE, TEX_SIZE, rtOpts),
    new THREE.WebGLRenderTarget(TEX_SIZE, TEX_SIZE, rtOpts),
  ];

  // Seed static per-particle spawn anchors & random attributes (immutable DataTexture)
  const seedData = new Float32Array(PARTICLE_COUNT * 4);
  let rngState = 0x51a7c391;
  const rand = () => {
    rngState = (rngState + 0x6D2B79F5) | 0;
    let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (let i = 0; i < PARTICLE_COUNT; i++) {
    // Concentrate tiny particles across the visible open-ocean swell zone
    const rx = rand() * 2.0 - 1.0;
    const rz = rand() * 2.0 - 1.0;
    const wx = Math.sign(rx) * Math.pow(Math.abs(rx), 1.45) * 44.0;
    const wz = Math.sign(rz) * Math.pow(Math.abs(rz), 1.40) * 46.0 - 14.0;
    seedData[i * 4 + 0] = wx;
    seedData[i * 4 + 1] = wz;
    seedData[i * 4 + 2] = rand(); // role: <0.42 fine crest foam bead, >=0.42 airborne micro-spray droplet
    seedData[i * 4 + 3] = rand(); // phase & size jitter
  }

  const seedTex = new THREE.DataTexture(seedData, TEX_SIZE, TEX_SIZE, THREE.RGBAFormat, THREE.FloatType);
  seedTex.minFilter = THREE.NearestFilter;
  seedTex.magFilter = THREE.NearestFilter;
  seedTex.needsUpdate = true;

  // Initial dormant state (pre-warmed on GPU immediately after init)
  const initPos = new Float32Array(PARTICLE_COUNT * 4);
  const initVel = new Float32Array(PARTICLE_COUNT * 4);
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    initPos[i * 4 + 0] = seedData[i * 4 + 0];
    initPos[i * 4 + 1] = SURFACE_Y;
    initPos[i * 4 + 2] = seedData[i * 4 + 1];
    initPos[i * 4 + 3] = -rand(); // Staggered initial respawn
    initVel[i * 4 + 0] = 0.0;
    initVel[i * 4 + 1] = 0.0;
    initVel[i * 4 + 2] = 0.0;
    initVel[i * 4 + 3] = seedData[i * 4 + 2];
  }
  const initPosTex = new THREE.DataTexture(initPos, TEX_SIZE, TEX_SIZE, THREE.RGBAFormat, THREE.FloatType);
  initPosTex.minFilter = THREE.NearestFilter;
  initPosTex.magFilter = THREE.NearestFilter;
  initPosTex.needsUpdate = true;

  const initVelTex = new THREE.DataTexture(initVel, TEX_SIZE, TEX_SIZE, THREE.RGBAFormat, THREE.FloatType);
  initVelTex.minFilter = THREE.NearestFilter;
  initVelTex.magFilter = THREE.NearestFilter;
  initVelTex.needsUpdate = true;

  const simScene = new THREE.Scene();
  const simCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const simQuadGeo = new THREE.PlaneGeometry(2, 2);

  const simVert = /* glsl */ `
    out vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position.xy, 0.0, 1.0);
    }
  `;

  // Shared GPU crest-emission helper so Velocity & Position passes agree 100% on respawn frames!
  const SIM_COMMON_GLSL = /* glsl */ `
    precision highp float;
    uniform sampler2D tPos;
    uniform sampler2D tVel;
    uniform sampler2D tSeed;
    uniform float uTime;
    uniform float uDt;
    uniform float uCurrentStr;
    uniform float uSurfaceY;
    ${FFT_OCEAN_GLSL}

    float gpHash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    vec2 getSpawnXZ(vec4 seed, float cycle) {
      float jx = (gpHash(seed.xy + vec2(cycle * 1.7, 3.1)) - 0.5) * 2.4;
      float jz = (gpHash(seed.yx + vec2(2.3, cycle * 2.1)) - 0.5) * 2.4;
      return seed.xy + vec2(jx, jz);
    }
  `;

  // Pass 1: GPGPU Velocity & Role Update
  const velMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tPos:        { value: initPosTex },
      tVel:        { value: initVelTex },
      tSeed:       { value: seedTex },
      uTime:       { value: 0.0 },
      uDt:         { value: 0.016 },
      uCurrentStr: KELP_UNIFORMS.uCurrentStr,
      uSurfaceY:   { value: SURFACE_Y },
      uFftOcean:   { value: fftOcean.texture },
      uWaveScale:  { value: 1.12 },
      uFftDomains: { value: new THREE.Vector3(fftOcean.L, fftOcean.L2, fftOcean.L3) },
    },
    vertexShader: simVert,
    fragmentShader: /* glsl */ `
      ${SIM_COMMON_GLSL}
      in vec2 vUv;
      out vec4 outVel;

      void main() {
        vec4 posLife = texture(tPos, vUv);
        vec4 velRole = texture(tVel, vUv);
        vec4 seed    = texture(tSeed, vUv);

        float life = posLife.w;
        float role = seed.z; // <0.42: fine crest foam bead, >=0.42: airborne micro-spray droplet
        float isSpray = step(0.42, role);

        // Check if particle needs respawn (synced to 6-train Gerstner + NOAA FFT breaking crests!)
        float hScale = clamp(uCurrentStr, 0.3, 1.8);
        vec3 wCur = sampleNoaaFftOcean(posLife.xz, 0.85);
        GerstnerResult gwCur = evalGerstnerGravityWaves(posLife.xz, uTime, 0.96 * hScale, 14.0);
        float surfCur = uSurfaceY + wCur.x * 1.15 * hScale + gwCur.disp.y;
        bool dead = (life <= 0.0) || (isSpray > 0.5 && posLife.y < surfCur + 0.02);

        if (dead) {
          float cycle = floor(uTime * 1.35 + seed.w * 19.0);
          vec2 sxz = getSpawnXZ(seed, cycle);
          vec3 wS = sampleNoaaFftOcean(sxz, 1.0);
          GerstnerResult gwS = evalGerstnerGravityWaves(sxz, uTime, 0.96 * hScale, 14.0);
          float crestH = wS.x * 1.15 * hScale + gwS.disp.y;
          float slopeMag = length(wS.yz * 1.22 * hScale + gwS.grad);
          float crestScore = crestH + slopeMag * 0.38;

          if ((gwS.jacobian < 0.58 && crestH > 0.22) || (crestH > 0.48 && crestScore > 0.72)) {
            float r1 = gpHash(seed.xy + vec2(cycle, 7.1));
            float r2 = gpHash(seed.yx + vec2(11.3, cycle));
            float r3 = gpHash(seed.zw + vec2(cycle * 0.7, 5.9));
            // Wind-whipped ballistic spray vs rolling crest micro-foam
            vec3 sprayVel = vec3(
              1.65 + r1 * 2.40 + slopeMag * 1.2,
              0.85 + r2 * 1.65 + crestScore * 0.9,
              -0.55 - r3 * 1.10
            );
            vec3 foamVel = vec3(
              0.42 + (r1 - 0.5) * 0.55,
              0.0,
              -0.18 + (r2 - 0.5) * 0.45
            );
            vec3 v0 = mix(foamVel, sprayVel, isSpray);
            outVel = vec4(v0, role);
            return;
          }
          outVel = vec4(0.0, 0.0, 0.0, role);
          return;
        }

        // Active GPU physics integration
        vec3 v = velRole.xyz;
        if (isSpray > 0.5) {
          // Ballistic gravity + aerodynamic drag + gust shear
          v.y -= 3.95 * uDt;
          v.x += 1.35 * uDt;
          v.z -= 0.45 * uDt;
          float gust = sin(posLife.x * 0.45 + uTime * 2.2 + seed.w * 6.28) * 0.35;
          v.x += gust * uDt;
          v *= exp(-0.95 * uDt);
        } else {
          // Fine crest foam follows gentle orbital swell drift
          v.x = mix(v.x, 0.48 - wCur.y * 0.65, min(1.0, uDt * 2.5));
          v.z = mix(v.z, -0.22 - wCur.z * 0.65, min(1.0, uDt * 2.5));
          v.y = 0.0;
        }
        outVel = vec4(v, role);
      }
    `,
  });

  // Pass 2: GPGPU Position & Life Update
  const posMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tPos:        { value: initPosTex },
      tVel:        { value: initVelTex },
      tSeed:       { value: seedTex },
      uTime:       { value: 0.0 },
      uDt:         { value: 0.016 },
      uCurrentStr: KELP_UNIFORMS.uCurrentStr,
      uSurfaceY:   { value: SURFACE_Y },
      uFftOcean:   { value: fftOcean.texture },
      uWaveScale:  { value: 1.12 },
      uFftDomains: { value: new THREE.Vector3(fftOcean.L, fftOcean.L2, fftOcean.L3) },
    },
    vertexShader: simVert,
    fragmentShader: /* glsl */ `
      ${SIM_COMMON_GLSL}
      in vec2 vUv;
      out vec4 outPos;

      void main() {
        vec4 posLife = texture(tPos, vUv);
        vec4 velRole = texture(tVel, vUv);
        vec4 seed    = texture(tSeed, vUv);

        float life = posLife.w;
        float role = seed.z;
        float isSpray = step(0.42, role);
        float hScale = clamp(uCurrentStr, 0.3, 1.8);

        vec3 wCur = sampleNoaaFftOcean(posLife.xz, 0.85);
        GerstnerResult gwCur = evalGerstnerGravityWaves(posLife.xz, uTime, 0.96 * hScale, 14.0);
        float surfCur = uSurfaceY + wCur.x * 1.15 * hScale + gwCur.disp.y;
        bool dead = (life <= 0.0) || (isSpray > 0.5 && posLife.y < surfCur + 0.02);

        if (dead) {
          float cycle = floor(uTime * 1.35 + seed.w * 19.0);
          vec2 sxz = getSpawnXZ(seed, cycle);
          vec3 wS = sampleNoaaFftOcean(sxz, 1.0);
          GerstnerResult gwS = evalGerstnerGravityWaves(sxz, uTime, 0.96 * hScale, 14.0);
          float crestH = wS.x * 1.15 * hScale + gwS.disp.y;
          float slopeMag = length(wS.yz * 1.22 * hScale + gwS.grad);
          float crestScore = crestH + slopeMag * 0.38;

          if ((gwS.jacobian < 0.58 && crestH > 0.22) || (crestH > 0.48 && crestScore > 0.72)) {
            vec2 horiz = -wS.yz * 0.72 * hScale + gwS.disp.xz;
            float rLife = 0.58 + 0.48 * gpHash(seed.xy + vec2(cycle, 13.7));
            float startY = uSurfaceY + crestH + mix(0.06, 0.16, isSpray);
            outPos = vec4(sxz.x + horiz.x, startY, sxz.y + horiz.y, rLife);
            return;
          }
          // Remain dormant in wave troughs (zero trough particles!)
          outPos = vec4(sxz.x, uSurfaceY - 4.0, sxz.y, -0.1);
          return;
        }

        // Advance position along GPU velocity
        vec3 p = posLife.xyz + velRole.xyz * uDt;
        if (isSpray < 0.5) {
          // Fine foam beads ride smoothly atop the live Gerstner + FFT displaced swell crest
          vec3 wNext = sampleNoaaFftOcean(p.xz, 0.85);
          GerstnerResult gwNext = evalGerstnerGravityWaves(p.xz, uTime, 0.96 * hScale, 14.0);
          p.y = uSurfaceY + wNext.x * 1.15 * hScale + gwNext.disp.y + 0.065;
        }

        float decay = mix(0.42, 0.92, isSpray) * (0.75 + 0.50 * seed.w);
        float nextLife = life - uDt * decay;
        outPos = vec4(p, nextLife);
      }
    `,
  });

  const simMesh = new THREE.Mesh(simQuadGeo, velMat);
  simMesh.frustumCulled = false;
  simScene.add(simMesh);

  // Render Geometry: 1 vertex per GPGPU particle (ZERO triangles, 1 draw call!)
  const renderGeo = new THREE.BufferGeometry();
  const dummyPos = new Float32Array(PARTICLE_COUNT * 3);
  const refUvs = new Float32Array(PARTICLE_COUNT * 2);
  const randSize = new Float32Array(PARTICLE_COUNT * 2);

  for (let y = 0; y < TEX_SIZE; y++) {
    for (let x = 0; x < TEX_SIZE; x++) {
      const idx = y * TEX_SIZE + x;
      refUvs[idx * 2 + 0] = (x + 0.5) / TEX_SIZE;
      refUvs[idx * 2 + 1] = (y + 0.5) / TEX_SIZE;
      randSize[idx * 2 + 0] = seedData[idx * 4 + 2]; // role
      randSize[idx * 2 + 1] = seedData[idx * 4 + 3]; // size jitter
    }
  }
  renderGeo.setAttribute('position', new THREE.BufferAttribute(dummyPos, 3));
  renderGeo.setAttribute('aRefUv', new THREE.BufferAttribute(refUvs, 2));
  renderGeo.setAttribute('aMeta', new THREE.BufferAttribute(randSize, 2));

  const renderMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    uniforms: {
      ...KELP_UNIFORMS,
      tGpgpuPos:    { value: posRT[0].texture },
      tGpgpuVel:    { value: velRT[0].texture },
      uPixelRatio:  { value: renderer.getPixelRatio() },
      uMaxPtSize:   { value: isMobileDev ? 3.8 : 5.2 },
    },
    vertexShader: /* glsl */ `
      uniform sampler2D tGpgpuPos;
      uniform sampler2D tGpgpuVel;
      uniform float uPixelRatio;
      uniform float uMaxPtSize;

      attribute vec2 aRefUv;
      attribute vec2 aMeta; // x: role (<0.42 foam bead, >=0.42 airborne micro-spray), y: jitter

      out float vAlpha;
      out float vIsSpray;
      out float vSpeed;
      out vec3  vWorldPos;

      void main() {
        vec4 posLife = texture(tGpgpuPos, aRefUv);
        float life = posLife.w;
        if (life <= 0.01) {
          vAlpha = 0.0;
          vIsSpray = 0.0;
          vSpeed = 0.0;
          vWorldPos = vec3(0.0);
          gl_PointSize = 0.0;
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          return;
        }

        vec3 wp = posLife.xyz;
        vec4 mv = viewMatrix * modelMatrix * vec4(wp, 1.0);
        float zDist = max(1.5, -mv.z);
        if (zDist > 92.0) {
          vAlpha = 0.0;
          gl_PointSize = 0.0;
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          return;
        }

        float isSpray = step(0.42, aMeta.x);
        float jitter = aMeta.y;
        float env = smoothstep(0.0, 0.20, life) * smoothstep(1.0, 0.72, life);

        // Many tiny crisp droplets (1.4px..4.2px) & fine aerated crest micro-foam (2.2px..7.5px)!
        float worldRadius = mix(0.058 + jitter * 0.068, 0.028 + jitter * 0.038, isSpray);
        float pxSize = worldRadius * (420.0 / zDist) * uPixelRatio * (0.72 + 0.38 * env);
        gl_PointSize = clamp(pxSize, 1.25, mix(uMaxPtSize, uMaxPtSize * 0.56, isSpray));

        float nearSoft = smoothstep(2.0, 5.5, zDist);
        float farSoft  = smoothstep(88.0, 18.0, zDist);
        vAlpha = env * mix(0.62, 0.78, isSpray) * nearSoft * farSoft;
        vIsSpray = isSpray;
        vSpeed = length(texture(tGpgpuVel, aRefUv).xyz);
        vWorldPos = wp;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}

      in float vAlpha;
      in float vIsSpray;
      in float vSpeed;
      in vec3  vWorldPos;
      out vec4 fragColor;

      void main() {
        if (vAlpha <= 0.008) discard;
        vec2 uv = gl_PointCoord * 2.0 - 1.0;
        // Slight horizontal wind-streak elongation on fast spray droplets
        vec2 p = vec2(uv.x * mix(0.82, 0.72, vIsSpray), uv.y * mix(1.18, 1.10, vIsSpray));
        float r2 = dot(p, p);
        if (r2 > 1.0) discard;

        // Crisp sparkling micro-droplet core with feathery outer rim
        float softDisk = exp(-r2 * mix(2.6, 3.4, vIsSpray)) * smoothstep(1.0, 0.15, r2);
        if (softDisk <= 0.02) discard;

        // Volumetric sun-glint + Caribbean aqua underside tint
        float topLit = clamp(-uv.y * 0.55 + 0.58, 0.0, 1.0);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float mieGlint = pow(max(dot(-V, uSunDir), 0.0), 4.0) * 0.35;
        vec3 aquaShadow = vec3(0.56, 0.88, 0.92);
        vec3 sunWhite   = vec3(1.00, 1.00, 1.00) + vec3(0.22, 0.19, 0.12) * mieGlint;
        vec3 col = mix(aquaShadow, sunWhite, smoothstep(0.10, 0.82, topLit)) * uSunIntensity;

        fragColor = vec4(col, softDisk * vAlpha);
      }
    `,
  });

  const points = new THREE.Points(renderGeo, renderMat);
  points.renderOrder = 7;
  points.frustumCulled = false;
  points.matrixAutoUpdate = false;
  points.updateMatrix();

  let curIdx = 0;
  let simTime = 0.0;
  let initialized = false;

  function step(dt, elapsed) {
    const prevTarget = renderer.getRenderTarget();
    const nextIdx = 1 - curIdx;
    const srcPosTex = initialized ? posRT[curIdx].texture : initPosTex;
    const srcVelTex = initialized ? velRT[curIdx].texture : initVelTex;

    // 1. Update Velocity RT
    velMat.uniforms.tPos.value = srcPosTex;
    velMat.uniforms.tVel.value = srcVelTex;
    velMat.uniforms.uTime.value = elapsed;
    velMat.uniforms.uDt.value = dt;
    simMesh.material = velMat;
    renderer.setRenderTarget(velRT[nextIdx]);
    renderer.render(simScene, simCam);

    // 2. Update Position RT (reads freshly updated velocity)
    posMat.uniforms.tPos.value = srcPosTex;
    posMat.uniforms.tVel.value = velRT[nextIdx].texture;
    posMat.uniforms.uTime.value = elapsed;
    posMat.uniforms.uDt.value = dt;
    simMesh.material = posMat;
    renderer.setRenderTarget(posRT[nextIdx]);
    renderer.render(simScene, simCam);

    renderer.setRenderTarget(prevTarget);

    curIdx = nextIdx;
    initialized = true;
    renderMat.uniforms.tGpgpuPos.value = posRT[curIdx].texture;
    renderMat.uniforms.tGpgpuVel.value = velRT[curIdx].texture;
    renderMat.uniforms.uPixelRatio.value = renderer.getPixelRatio();
  }

  // Pre-warm 18 GPU steps at startup so crests immediately have dense, tiny spray & foam!
  for (let k = 0; k < 18; k++) {
    simTime += 0.055;
    step(0.055, simTime);
  }

  return {
    points,
    particleCount: PARTICLE_COUNT,
    texSize: TEX_SIZE,
    update(dt, elapsed) {
      step(Math.min(0.05, Math.max(0.001, dt)), elapsed);
    },
  };
}
