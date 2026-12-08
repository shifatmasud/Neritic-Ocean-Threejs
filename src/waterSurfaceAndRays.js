import * as THREE from 'three';
import {
  SURFACE_Y,
  KELP_UNIFORMS,
  UNDERWATER_GLSL_COMMON,
  createRng,
} from './kelpConstants.js';
import { FFT_OCEAN_GLSL } from './fftOcean.js';

// =========================================================================
// OVERHEAD SEA WATER SURFACE FROM BELOW — REAL NOAA NDBC 46060 2D FFT OCEAN!
// Exact 3-cascade Radix-2 2D IFFT ocean solver from Arctic-Sea-Threejs
// (92.0m @ 0 deg, 53.7m @ +37 deg, 14.8m @ -23 deg) with true 3D trochoidal
// vertex swells, sub-triangle FFT wave normals, exact water->air dielectric
// Fresnel & Snell's window (n=1.333, critical angle 48.6 deg), and crisp
// FFT-warped inverted golden kelp canopy reflections in the TIR zone!
// =========================================================================

export function createWaterSurfaceAndRays(fftOcean) {
  const group = new THREE.Group();

  // 1. UNDERWATER VOLUME BACKDROP DOME
  const domeGeo = new THREE.SphereGeometry(120, 28, 18);
  const domeMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { ...KELP_UNIFORMS },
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
      in vec3 vWorldDir;
      out vec4 fragColor;
      void main() {
        fragColor = vec4(getWaterVolumeColor(normalize(vWorldDir)), 1.0);
      }
    `,
  });
  const domeMesh = new THREE.Mesh(domeGeo, domeMat);
  domeMesh.renderOrder = -10;
  domeMesh.frustumCulled = false;
  domeMesh.matrixAutoUpdate = false;
  domeMesh.updateMatrix();
  group.add(domeMesh);

  // 2. REAL NOAA 46060 3-CASCADE 2D FFT OCEAN SURFACE VIEWED FROM BELOW!
  // Non-linearly concentrated 84x84 grid (dense right overhead in corridor, stretching smoothly to 240m)
  const OCEAN_SIZE = 240.0;
  const surfGeo = new THREE.PlaneGeometry(OCEAN_SIZE, OCEAN_SIZE, 76, 76);
  surfGeo.rotateX(Math.PI * 0.5); // Face downward toward underwater camera
  const pos = surfGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const nx = pos.getX(i) / (OCEAN_SIZE * 0.5);
    const nz = pos.getZ(i) / (OCEAN_SIZE * 0.5);
    const x = Math.sign(nx) * Math.pow(Math.abs(nx), 1.42) * (OCEAN_SIZE * 0.5);
    const z = Math.sign(nz) * Math.pow(Math.abs(nz), 1.42) * (OCEAN_SIZE * 0.5) - 18.0;
    pos.setX(i, x);
    pos.setY(i, SURFACE_Y);
    pos.setZ(i, z);
  }
  pos.needsUpdate = true;

  const surfMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.DoubleSide,
    uniforms: {
      ...KELP_UNIFORMS,
      uFftOcean:      { value: fftOcean.texture },
      uWaveScale:     { value: 0.95 },
      uFftDomains:    { value: new THREE.Vector3(fftOcean.L, fftOcean.L2, fftOcean.L3) },
    },
    vertexShader: /* glsl */ `
      uniform float uCurrentStr;
      ${FFT_OCEAN_GLSL}

      out vec3 vWorldPos;
      out vec3 vGeoNormal;
      out float vWaveH;

      // Exact 3D Trochoidal/Choppy Swell Displacement from Arctic-Sea-Threejs!
      vec3 evalTrochoidalVertex(vec2 xz, float hScale, float medW) {
        vec3 w = sampleNoaaFftOcean(xz, medW);
        float dy = w.x * 1.35 * hScale;
        vec2 dHoriz = -w.yz * 0.95 * hScale;
        return vec3(xz.x + dHoriz.x, dy, xz.y + dHoriz.y);
      }

      void main() {
        vec3 p = position;
        float distCam = length(p.xz - cameraPosition.xz);
        float hFade = (1.0 - smoothstep(45.0, 125.0, distCam)) * clamp(uCurrentStr, 0.3, 1.8);
        float medW = 1.0 - smoothstep(26.0, 88.0, distCam);

        vec3 d0 = evalTrochoidalVertex(p.xz, hFade, medW);
        float eps = 0.55;
        vec3 dx = evalTrochoidalVertex(p.xz + vec2(eps, 0.0), hFade, medW);
        vec3 dz = evalTrochoidalVertex(p.xz + vec2(0.0, eps), hFade, medW);

        vec3 displaced = vec3(d0.x, ${SURFACE_Y.toFixed(2)} + d0.y, d0.z);
        vWaveH = d0.y;
        // Downward-facing analytical geometric normal of the 3D trochoidal ocean underside!
        vec3 tx = vec3(dx.x - d0.x, dx.y - d0.y, dx.z - d0.z);
        vec3 tz = vec3(dz.x - d0.x, dz.y - d0.y, dz.z - d0.z);
        vGeoNormal = normalize(cross(tx, tz));
        if (vGeoNormal.y > 0.0) vGeoNormal = -vGeoNormal;

        vec4 wp = modelMatrix * vec4(displaced, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}
      ${FFT_OCEAN_GLSL}

      in vec3 vWorldPos;
      in vec3 vGeoNormal;
      in float vWaveH;
      out vec4 fragColor;

      // Exact physical dielectric Fresnel for Seawater (n1=1.333) -> Air (n2=1.0) viewed from BELOW!
      // Handles Total Internal Reflection (TIR) cleanly when sin(theta_i) > 1/1.333 (critical angle 48.6 deg)!
      float evalUnderwaterFresnel(float cosThetaI, out vec3 refrAirDir) {
        float n1 = 1.333;
        float n2 = 1.0;
        float ci = clamp(cosThetaI, 0.0, 1.0);
        float eta = n1 / n2;
        float sin2T = eta * eta * max(0.0, 1.0 - ci * ci);
        if (sin2T >= 1.0) {
          refrAirDir = vec3(0.0, 0.0, 0.0);
          return 1.0; // Total Internal Reflection!
        }
        float ct = sqrt(max(0.0, 1.0 - sin2T));
        float rs = (n1 * ci - n2 * ct) / max(n1 * ci + n2 * ct, 1e-5);
        float rp = (n1 * ct - n2 * ci) / max(n1 * ct + n2 * ci, 1e-5);
        refrAirDir = vec3(0.0, ct, 0.0);
        return clamp(0.5 * (rs * rs + rp * rp), 0.02, 1.0);
      }

      // FFT-wave-distorted mirrored reflection of the outer flanking golden kelp tops (strictly in flanks!)
      float kelpCanopyReflection(vec2 xz, vec2 slope) {
        vec2 p = xz + slope * 2.2;
        float r = 0.0;
        vec2 s = vec2(0.45, 0.32);
        r += exp(-dot((p - vec2(-5.15,  9.2)) * s, (p - vec2(-5.15,  9.2)) * s));
        r += exp(-dot((p - vec2(-2.95,  8.0)) * s, (p - vec2(-2.95,  8.0)) * s));
        r += exp(-dot((p - vec2(-4.85,  3.8)) * s, (p - vec2(-4.85,  3.8)) * s));
        r += exp(-dot((p - vec2(-2.45,  1.9)) * s, (p - vec2(-2.45,  1.9)) * s));
        r += exp(-dot((p - vec2( 4.65,  9.0)) * s, (p - vec2( 4.65,  9.0)) * s));
        r += exp(-dot((p - vec2( 3.35,  5.4)) * s, (p - vec2( 3.35,  5.4)) * s));
        r += exp(-dot((p - vec2( 5.10,  1.6)) * s, (p - vec2( 5.10,  1.6)) * s));
        r += exp(-dot((p - vec2( 2.70, -0.4)) * s, (p - vec2( 2.70, -0.4)) * s));
        r += exp(-dot((p - vec2(-3.10, -4.4)) * s, (p - vec2(-3.10, -4.4)) * s)) * 0.85;
        r += exp(-dot((p - vec2( 3.50, -6.1)) * s, (p - vec2( 3.50, -6.1)) * s)) * 0.85;
        return clamp(r, 0.0, 1.0) * smoothstep(2.0, 3.6, abs(xz.x));
      }

      void main() {
        vec3 toFrag = vWorldPos - cameraPosition;
        float dist = length(toFrag);
        vec3 rayDir = toFrag / max(dist, 0.0001);
        vec3 V = -rayDir;

        // 1. REAL 3-CASCADE NOAA 46060 2D FFT SUB-TRIANGLE NORMALS + FINE 4TH CAPILLARY CASCADE!
        float hFadeN = 1.0 - smoothstep(42.0, 115.0, dist);
        float medWN  = 1.0 - smoothstep(22.0, 82.0, dist);
        // Scale FFT sampling slightly tighter overhead so real NOAA 46060 swells & chop read crisply in the 12m corridor!
        vec2 fftXZ   = vWorldPos.xz * 1.45;
        vec3 wMain   = sampleNoaaFftOcean(fftXZ, medWN);
        vec3 wCap    = sampleNoaaFftOcean(fftXZ * 2.8 + vec2(7.3, -4.1), 1.0) * 0.42;
        vec2 totalSlope = (wMain.yz * 3.6 + wCap.yz * 2.8) * hFadeN;

        // Downward-facing liquid FFT normal (tilts into & out of Snell's window on every real wave facet!)
        vec3 fftN = normalize(vec3(totalSlope.x, -1.0, totalSlope.y));
        vec3 N = normalize(mix(normalize(vGeoNormal), fftN, 0.82));

        // 2. PHYSICAL WATER->AIR SNELL'S WINDOW & LIQUID WAVE-FACET CONTRAST
        float cosThetaI = max(dot(N, V), 0.0);
        // Wave facets tilted toward camera break cleanly into silvery-white sunlit sky transmission!
        float centerSun = exp(-pow(vWorldPos.x * 0.13, 2.0)) * smoothstep(6.0, -24.0, vWorldPos.z);
        float snellBreak = smoothstep(0.24, 0.62, cosThetaI + centerSun * 0.14);

        // Sunlit sky + brilliant liquid silver-white crests breaking through the FFT wave facets!
        vec3 H = normalize(uSunDir + V);
        float sunGlint = pow(max(dot(-N, H), 0.0), 26.0);
        float crestFlash = pow(smoothstep(0.32, 0.72, cosThetaI), 1.8);
        vec3 skyCol = mix(vec3(0.38, 0.80, 0.80), vec3(0.96, 1.00, 0.98), clamp(crestFlash * 0.75 + centerSun * 0.45, 0.0, 1.0));
        skyCol += vec3(1.00, 0.99, 0.92) * sunGlint * (1.15 + 0.85 * centerSun);

        // 3. DEEP GLOSSY LIQUID TIR TROUGHS + FFT-WARPED GOLDEN KELP CANOPY REFLECTIONS!
        float facetShade = smoothstep(-0.35, 0.35, dot(totalSlope, vec2(0.35, -0.75)) + wMain.x * 1.4);
        vec3 tirWater = mix(vec3(0.05, 0.24, 0.28), vec3(0.20, 0.56, 0.56), facetShade);
        tirWater += vec3(0.72, 0.96, 0.94) * pow(max(dot(-N, H), 0.0), 48.0) * 0.85;

        // Crisp FFT-wave-distorted mirrored golden-amber kelp reflections above outer flanking stalks!
        float kelpRefl = kelpCanopyReflection(vWorldPos.xz, totalSlope * 0.45);
        vec3 goldenKelpRefl = mix(vec3(0.38, 0.32, 0.08), vec3(0.84, 0.70, 0.18), facetShade);
        tirWater = mix(tirWater, goldenKelpRefl, kelpRefl * 0.82);

        vec3 surfCol = mix(tirWater, skyCol, snellBreak) * uSunIntensity;

        // Seamless distance & shallow grazing fade into unified water volume color (ZERO horizon seam!)
        float angleFade = smoothstep(0.012, 0.18, rayDir.y);
        float distFade = exp(-max(0.0, dist - 20.0) * 0.024);
        float vis = clamp(angleFade * distFade, 0.0, 1.0);
        fragColor = vec4(mix(getWaterVolumeColor(rayDir), surfCol, vis), 1.0);
      }
    `,
  });

  const surfMesh = new THREE.Mesh(surfGeo, surfMat);
  surfMesh.frustumCulled = false;
  surfMesh.matrixAutoUpdate = false;
  surfMesh.updateMatrix();
  group.add(surfMesh);

  // 3. SOFT ATMOSPHERIC VOLUMETRIC GOD-RAYS
  const rayGeo = new THREE.PlaneGeometry(1.0, 1.0, 1, 1);
  const rayMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      ...KELP_UNIFORMS,
      uRayStrength: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      attribute vec2 aRayData;
      out vec2 vUv;
      out float vPhase;
      out float vIntensity;
      void main() {
        vUv = uv;
        vPhase = aRayData.x;
        vIntensity = aRayData.y;
        vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uTime;
      uniform float uSunIntensity;
      uniform float uRayStrength;
      in vec2 vUv;
      in float vPhase;
      in float vIntensity;
      out vec4 fragColor;

      void main() {
        float dx = (vUv.x - 0.5) * 2.0;
        float horiz = exp(-dx * dx * 3.0);
        float vert = smoothstep(0.0, 0.72, vUv.y) * smoothstep(1.0, 0.88, vUv.y);
        float bands = 0.58 + 0.42 * sin(vUv.x * 10.0 + uTime * 0.40 + vPhase);
        vec3 rayCol = vec3(0.46, 0.88, 0.84) * horiz * vert * bands * vIntensity * 0.095 * uRayStrength * uSunIntensity;
        fragColor = vec4(rayCol, 1.0);
      }
    `,
  });

  const rng = createRng(884422);
  const rayCount = 12;
  const rayInst = new THREE.InstancedMesh(rayGeo, rayMat, rayCount);
  const rayData = new Float32Array(rayCount * 2);
  const dummy = new THREE.Object3D();

  for (let i = 0; i < rayCount; i++) {
    const z = 2.5 - (i / rayCount) * 26.0 + (rng() - 0.5) * 2.0;
    const x = (rng() - 0.5) * 5.8;
    const width = 3.6 + rng() * 2.6;
    const height = SURFACE_Y + 0.6;
    dummy.position.set(x, height * 0.56, z);
    dummy.rotation.set(0.04, (rng() - 0.5) * 0.45, -0.06 + (rng() - 0.5) * 0.05);
    dummy.scale.set(width, height, 1.0);
    dummy.updateMatrix();
    rayInst.setMatrixAt(i, dummy.matrix);
    rayData[i * 2 + 0] = rng() * Math.PI * 2;
    rayData[i * 2 + 1] = 0.72 + rng() * 0.45;
  }
  rayGeo.setAttribute('aRayData', new THREE.InstancedBufferAttribute(rayData, 2));
  rayInst.instanceMatrix.needsUpdate = true;
  rayInst.frustumCulled = false;
  rayInst.matrixAutoUpdate = false;
  rayInst.updateMatrix();
  group.add(rayInst);

  return { group, rayMat, surfMat };
}
