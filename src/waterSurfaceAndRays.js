import * as THREE from 'three';
import {
  SURFACE_Y,
  KELP_UNIFORMS,
  UNDERWATER_GLSL_COMMON,
  createRng,
} from './kelpConstants.js';
import { FFT_OCEAN_GLSL } from './fftOcean.js';

// =========================================================================
// OVERHEAD SEA WATER SURFACE FROM BELOW — PHYSICAL SNELL REFRACTION + REAL TIR
// 1. Real 3-cascade Radix-2 2D IFFT NOAA NDBC 46060 ocean surface (trochoidal
//    3D swells + sub-triangle FFT wave normals) — ZERO fake painted textures!
// 2. Inside Snell's Window (water n=1.333 -> air n=1.0, critical angle 48.6°):
//    True 3D Snell refraction `refract(rayDir, N, 1.333)` looking up into a
//    physically shaded above-water sky (Rayleigh azure gradient, solar disc &
//    Mie halo, sunlit coastal clouds) + subtle RGB chromatic dispersion rim.
// 3. Outside Snell's Window & Fresnel Blend (Total Internal Reflection):
//    Real planar underwater reflection (`tUnderwaterRefl`) rendered from a
//    mirrored camera across y = SURFACE_Y, projectively mapped and distorted
//    by the live FFT wave slopes so actual kelp, seabed, rocks & fish reflect!
// =========================================================================

export function createWaterSurfaceAndRays(fftOcean, underwaterReflTex = null) {
  const group = new THREE.Group();

  // 1. UNDERWATER VOLUME BACKDROP DOME (enabled on layer 1 so reflections have matching water depth!)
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
  domeMesh.layers.enable(1);
  group.add(domeMesh);

  // 2. REAL NOAA 46060 3-CASCADE 2D FFT OCEAN SURFACE VIEWED FROM BELOW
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
      uFftOcean:       { value: fftOcean.texture },
      uWaveScale:      { value: 0.95 },
      uFftDomains:     { value: new THREE.Vector3(fftOcean.L, fftOcean.L2, fftOcean.L3) },
      tUnderwaterRefl: { value: underwaterReflTex },
      uReflMatrix:     { value: new THREE.Matrix4() },
      uHasRefl:        { value: underwaterReflTex ? 1.0 : 0.0 },
    },
    vertexShader: /* glsl */ `
      uniform float uCurrentStr;
      uniform mat4 uReflMatrix;
      ${FFT_OCEAN_GLSL}

      out vec3 vWorldPos;
      out vec3 vGeoNormal;
      out vec4 vReflClip;
      out float vWaveH;

      // Exact 3D Trochoidal/Choppy Swell Displacement from Arctic-Sea-Threejs!
      vec3 evalTrochoidalVertex(vec2 xz, float hScale, float medW) {
        vec3 w = sampleNoaaFftOcean(xz, medW);
        float dy = w.x * 1.20 * hScale;
        vec2 dHoriz = -w.yz * 0.85 * hScale;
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
        // Downward-facing analytical geometric normal of the 3D trochoidal ocean underside
        vec3 tx = vec3(dx.x - d0.x, dx.y - d0.y, dx.z - d0.z);
        vec3 tz = vec3(dz.x - d0.x, dz.y - d0.y, dz.z - d0.z);
        vGeoNormal = normalize(cross(tx, tz));
        if (vGeoNormal.y > 0.0) vGeoNormal = -vGeoNormal;

        vec4 wp = modelMatrix * vec4(displaced, 1.0);
        vWorldPos = wp.xyz;
        // Projective clip coordinate in the mirrored underwater reflection camera
        vReflClip = uReflMatrix * wp;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}
      ${FFT_OCEAN_GLSL}

      uniform sampler2D tUnderwaterRefl;
      uniform float uHasRefl;

      in vec3 vWorldPos;
      in vec3 vGeoNormal;
      in vec4 vReflClip;
      in float vWaveH;
      out vec4 fragColor;

      // Exact physical dielectric Fresnel for Seawater (n1) -> Air (n2=1.0) viewed from BELOW!
      // Returns 1.0 when Total Internal Reflection (TIR) occurs beyond the 48.6° critical angle.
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

      // Smooth 3-octave FBM for drifting coastal clouds seen refracted through Snell's window
      float skyFbm(vec2 p) {
        float v = 0.0;
        float a = 0.52;
        mat2 m = mat2(0.80, 0.60, -0.60, 0.80);
        for (int i = 0; i < 3; i++) {
          v += a * sgNoise2(p);
          p = m * p * 2.08 + vec2(1.7, -2.3);
          a *= 0.48;
        }
        return v;
      }

      // Atmospheric coastal above-water sky evaluated along the true Snell-refracted air ray!
      vec3 evalAboveWaterSky(vec3 airDir) {
        vec3 d = normalize(airDir);
        float elev = clamp(d.y, 0.0, 1.0);

        // Crisp Rayleigh azure zenith -> sunlit coastal sky horizon (no flat whiteout)
        vec3 zenithCol  = vec3(0.08, 0.38, 0.86);
        vec3 midSkyCol  = vec3(0.22, 0.60, 0.94);
        vec3 horizCol   = vec3(0.54, 0.80, 0.94);
        vec3 sky = mix(horizCol, midSkyCol, smoothstep(0.0, 0.30, elev));
        sky = mix(sky, zenithCol, smoothstep(0.24, 0.84, elev));

        // Sunlit coastal cumulus/cirrus wisps drifting overhead
        vec2 cloudUv = d.xz / (elev + 0.28) * 0.52 + vec2(uTime * 0.014, -uTime * 0.008);
        float c1 = skyFbm(cloudUv);
        float c2 = skyFbm(cloudUv * 2.1 + vec2(4.2, -1.9));
        float cloud = smoothstep(0.48, 0.78, c1 * 0.72 + c2 * 0.28) * smoothstep(0.03, 0.22, elev);
        float sunAlign = max(dot(d, uSunDir), 0.0);
        vec3 cloudCol = mix(vec3(0.82, 0.90, 0.96), vec3(1.08, 1.05, 0.96), pow(sunAlign, 2.0));
        sky = mix(sky, cloudCol, cloud * 0.62);

        // Solar disc + warm Mie forward-scattering aureole
        float mieHalo = pow(sunAlign, 7.0) * 0.42 + pow(sunAlign, 32.0) * 0.65;
        float sunDisc = smoothstep(0.995, 0.9993, sunAlign) * 2.4;
        sky += vec3(1.00, 0.95, 0.80) * mieHalo + vec3(1.22, 1.16, 0.98) * sunDisc;

        // Subtle seawater absorption through the air-water boundary layer
        return sky * vec3(0.88, 0.98, 1.00) * uSunIntensity;
      }

      void main() {
        vec3 toFrag = vWorldPos - cameraPosition;
        float dist = length(toFrag);
        vec3 rayDir = toFrag / max(dist, 0.0001);
        vec3 V = -rayDir;

        // 1. REAL 3-CASCADE NOAA 46060 2D FFT SUB-TRIANGLE NORMALS + FINE CAPILLARY WAVELETS
        float hFadeN = 1.0 - smoothstep(42.0, 118.0, dist);
        float medWN  = 1.0 - smoothstep(22.0, 82.0, dist);
        vec2 fftXZ   = vWorldPos.xz * 1.40;
        vec3 wMain   = sampleNoaaFftOcean(fftXZ, medWN);
        vec3 wCap    = sampleNoaaFftOcean(fftXZ * 2.75 + vec2(7.3, -4.1), 1.0) * 0.36;
        vec2 totalSlope = (wMain.yz * 1.95 + wCap.yz * 1.45) * hFadeN;

        // Downward-facing liquid normal (N.y < 0)
        vec3 fftN = normalize(vec3(totalSlope.x, -1.0, totalSlope.y));
        vec3 N = normalize(mix(normalize(vGeoNormal), fftN, 0.82));

        // 2. TRUE PHYSICAL SNELL'S LAW REFRACTION OF ABOVE-WATER SKY (WITH RGB DISPERSION AT RIM)
        float cosThetaI = max(dot(N, V), 0.0);
        float F_R = evalUnderwaterFresnel(cosThetaI, 1.330);
        float F_G = evalUnderwaterFresnel(cosThetaI, 1.333);
        float F_B = evalUnderwaterFresnel(cosThetaI, 1.336);

        vec3 refrR = refract(rayDir, N, 1.330);
        vec3 refrG = refract(rayDir, N, 1.333);
        vec3 refrB = refract(rayDir, N, 1.336);

        vec3 skyRefracted = vec3(0.0);
        if (dot(refrR, refrR) > 0.001) skyRefracted.r = evalAboveWaterSky(refrR).r;
        if (dot(refrG, refrG) > 0.001) skyRefracted.g = evalAboveWaterSky(refrG).g;
        if (dot(refrB, refrB) > 0.001) skyRefracted.b = evalAboveWaterSky(refrB).b;

        // 3. REAL PLANAR UNDERWATER REFLECTION (ACTUAL KELP, SEABED, BOULDERS & FISH!)
        vec3 reflDir = reflect(rayDir, N);
        vec3 reflFallback = getWaterVolumeColor(reflDir);
        vec3 reflectedCol = reflFallback;

        if (uHasRefl > 0.5 && vReflClip.w > 0.001) {
          vec2 projUv = (vReflClip.xy / vReflClip.w) * 0.5 + 0.5;
          // Wave-slope distortion warps the mirrored underwater world organically across every ripple
          vec2 waveWarp = totalSlope * vec2(0.062, 0.048) * (1.0 - smoothstep(25.0, 95.0, dist));
          vec2 reflUv = projUv + waveWarp;

          // Smooth edge guard if distorted UV nears the render target border
          float edgeX = smoothstep(0.0, 0.05, reflUv.x) * smoothstep(1.0, 0.95, reflUv.x);
          float edgeY = smoothstep(0.0, 0.05, reflUv.y) * smoothstep(1.0, 0.95, reflUv.y);
          float inBounds = edgeX * edgeY;

          vec2 clampedUv = clamp(reflUv, vec2(0.004), vec2(0.996));
          vec3 sampledRefl = texture(tUnderwaterRefl, clampedUv).rgb;
          // Preserve crisp liquid mirror contrast with subtle underwater interface tint
          sampledRefl = sampledRefl * vec3(0.86, 0.98, 0.99);
          reflectedCol = mix(reflFallback, sampledRefl, inBounds);
        }

        // Subtle liquid caustic shimmer on downward-facing wave crests catching refracted sunlight
        vec3 H = normalize(uSunDir + V);
        float crestSparkle = pow(max(dot(-N, H), 0.0), 44.0) * 0.42 * uSunIntensity;

        // Combine per-channel Fresnel: inside Snell's window = refracted sky, outside = 100% TIR underwater mirror!
        vec3 F = vec3(F_R, F_G, F_B);
        vec3 surfCol = mix(skyRefracted, reflectedCol, F) + vec3(0.88, 0.98, 0.96) * crestSparkle;

        // Seamless distance & shallow grazing fade into unified underwater volume color
        float angleFade = smoothstep(0.012, 0.16, rayDir.y);
        float distFade = exp(-max(0.0, dist - 22.0) * 0.020);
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

  return { group, rayMat, surfMat, surfMesh };
}
