import * as THREE from 'three';
import {
  KELP_UNIFORMS,
  UNDERWATER_GLSL_COMMON,
  createRng,
} from './kelpConstants.js';

// =========================================================================
// MARINE LIFE & ATMOSPHERE — V12 COHESIVE 3D CURVY-LOOP SCHOOLING FISH
// 1. 1,150 Sleek 8-Tri Pyramid Silver Fish swimming together head-first along
//    a closed, organic 3D figure-8 curvy loop path in the sunlit kelp corridor!
//    - 100% GPU vertex-shader Frenet tangent orientation + natural turn banking
//    - Synchronized organic schooling wave + individual tail-fin undulation
// 2. 210 Optically Refractive Micro Water Bubbles drifting with underwater current
// 3. 220 Sunlit Marine Snow Motes carried by the underwater surge
// =========================================================================

function createPyramidFishGeometry() {
  // Nose at +Z (+0.50), tail tip at -Z (-0.50)
  const positions = new Float32Array([
     0.00,  0.00,  0.50,
     0.00,  0.09,  0.08,
     0.00, -0.08,  0.08,
    -0.045, 0.00,  0.08,
     0.045, 0.00,  0.08,
     0.00,  0.00, -0.50,
  ]);
  const indices = [
    0, 1, 4,   0, 4, 2,   0, 2, 3,   0, 3, 1,
    5, 4, 1,   5, 2, 4,   5, 3, 2,   5, 1, 3,
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function createMarineLife() {
  const group = new THREE.Group();
  const rng = createRng(339911);
  const dummy = new THREE.Object3D();

  // -----------------------------------------------------------------------
  // 1. 1,150 PYRAMID SILVER FISH — REAL-LIFE COHESIVE CURVY 3D LOOP PATH!
  // -----------------------------------------------------------------------
  const fishCount = 1150;
  const fishGeo = createPyramidFishGeometry();
  // aFishPath: x = arcOffset along school ribbon, y = radialRight, z = radialUp, w = scale
  // aFishAnim: x = swimPhase, y = tailSpeed, z = weaveAmp, w = lanePhase
  const fishPathArr = new Float32Array(fishCount * 4);
  const fishAnimArr = new Float32Array(fishCount * 4);

  const fishMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { ...KELP_UNIFORMS },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uCurrentStr;
      attribute vec4 aFishPath; // x: arcOffset, y: radRight, z: radUp, w: scale
      attribute vec4 aFishAnim; // x: swimPhase, y: tailSpeed, z: weaveAmp, w: lanePhase

      out vec3 vWorldPos;
      out vec3 vNormal;
      out float vLocalY;

      // Graceful closed 3D curvy figure-8 / meandering loop right through the sunlit kelp corridor!
      // Stays cleanly inside x in [-4.5..+4.5], y in [2.6..6.2], z in [-21..-9] avoiding kelp trunks
      vec3 evalSchoolLoop(float s) {
        float x = sin(s) * 3.45 + sin(s * 2.0 + 0.5) * 0.95;
        float y = 4.35 + sin(s * 2.0 + 0.8) * 1.05 + cos(s * 3.0) * 0.28;
        float z = -14.8 + cos(s) * 4.85 + sin(s * 2.0 - 0.6) * 1.15;
        return vec3(x, y, z);
      }

      void main() {
        float arcOff    = aFishPath.x;
        float radRight  = aFishPath.y;
        float radUp     = aFishPath.z;
        float fishScale = aFishPath.w;

        float swimPhase = aFishAnim.x;
        float tailSpeed = aFishAnim.y;
        float weaveAmp  = aFishAnim.z;
        float lanePhase = aFishAnim.w;

        // Advance the entire school cohesively along the closed 3D curvy loop!
        float loopSpeed = 0.26 * (0.65 + 0.35 * uCurrentStr);
        float s = uTime * loopSpeed - arcOff;

        // Evaluate curve position, forward tangent, and curvature for natural turn banking!
        vec3 pCenter = evalSchoolLoop(s);
        vec3 pAhead  = evalSchoolLoop(s + 0.06);
        vec3 pBehind = evalSchoolLoop(s - 0.06);
        vec3 fwd     = normalize(pAhead - pBehind);
        vec3 fwdNext = normalize(evalSchoolLoop(s + 0.14) - pAhead);

        vec3 worldUp = vec3(0.0, 1.0, 0.0);
        vec3 right   = normalize(cross(fwd, worldUp));
        vec3 up      = normalize(cross(right, fwd));

        // Natural centripetal banking roll as the fish school leans into curvy turns!
        float turnYaw = dot(cross(fwd, fwdNext), worldUp);
        float bankAng = clamp(turnYaw * 5.5, -0.52, 0.52);
        float cb = cos(bankAng), sb = sin(bankAng);
        vec3 bankedRight = right * cb + up * sb;
        vec3 bankedUp    = -right * sb + up * cb;

        // Subtle living organic school breathing & individual micro-weaving inside the baitball
        float breath = 1.0 + 0.14 * sin(uTime * 0.9 + arcOff * 2.2);
        float wR = sin(uTime * 1.45 + lanePhase) * weaveAmp;
        float wU = cos(uTime * 1.20 + lanePhase * 1.3) * weaveAmp * 0.72;
        vec3 worldOffset = bankedRight * (radRight * breath + wR) + bankedUp * (radUp * breath + wU);

        // Individual fish swimming tail undulation (head at +Z steady, tail at -Z wags smoothly)
        vec3 lp = position * fishScale;
        float tailMask = smoothstep(0.25 * fishScale, -0.50 * fishScale, lp.z);
        lp.x += sin(uTime * (9.5 + tailSpeed * 3.5) + swimPhase) * 0.085 * fishScale * tailMask;

        // Orient fish head-first along exact curve tangent + banked roll!
        mat3 basis = mat3(bankedRight, bankedUp, fwd);
        vec3 worldPos = pCenter + worldOffset + basis * lp;
        vec3 worldNorm = normalize(basis * normal);

        vWorldPos = worldPos;
        vNormal = worldNorm;
        vLocalY = position.y;
        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${UNDERWATER_GLSL_COMMON}
      in vec3 vWorldPos;
      in vec3 vNormal;
      in float vLocalY;
      out vec4 fragColor;

      void main() {
        vec3 N = normalize(vNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 H = normalize(uSunDir + V);

        vec3 dorsalCol   = vec3(0.05, 0.18, 0.22);
        vec3 silverFlank = vec3(0.46, 0.66, 0.70);
        vec3 albedo = mix(silverFlank, dorsalCol, smoothstep(-0.02, 0.04, vLocalY));

        float NdotL = max(dot(N, uSunDir), 0.0);
        // Shimmering silvery metallic flash as the school banks together through turns!
        float spec = pow(max(dot(N, H), 0.0), 22.0) * 1.45;

        BakedGISample gi = sampleBakedGI(vWorldPos, N);
        float giSun = mix(0.40, 1.12, gi.sunTrans);
        vec3 bellyBounce = gi.floorBounce * smoothstep(0.25, -0.55, N.y) * 0.55;
        vec3 lit = albedo * ((0.22 + 0.68 * NdotL) * giSun * uSunIntensity + gi.indirect * 0.88 + bellyBounce)
                 + vec3(0.92, 1.00, 1.00) * spec * giSun * uSunIntensity;

        vec3 fogged = applyUnderwaterFog(lit, vWorldPos, cameraPosition);
        fragColor = vec4(mix(lit, fogged, 0.84), 1.0);
      }
    `,
  });

  const fishInst = new THREE.InstancedMesh(fishGeo, fishMat, fishCount);
  const identMat = new THREE.Matrix4();
  for (let i = 0; i < fishCount; i++) {
    // Cohesive hydrodynamic teardrop/ribbon distribution along ~1.55 radians of the curvy loop!
    const t = Math.pow(rng(), 0.78); // 0 = leading vanguard, 1 = tapering tail of school
    const env = Math.sin(t * Math.PI); // Tight leading nose, lush swelling middle, feathered tail
    const arcOffset = t * 1.55;

    const rAng = rng() * Math.PI * 2;
    const rMag = Math.pow(rng(), 0.82); // Denser core, organic feathered outer margin
    const radRight = (0.28 + 1.45 * env) * rMag * Math.cos(rAng);
    const radUp    = (0.20 + 0.92 * env) * rMag * Math.sin(rAng);
    const s        = 0.20 + rng() * 0.14;

    fishInst.setMatrixAt(i, identMat);
    fishPathArr[i * 4 + 0] = arcOffset;
    fishPathArr[i * 4 + 1] = radRight;
    fishPathArr[i * 4 + 2] = radUp;
    fishPathArr[i * 4 + 3] = s;

    fishAnimArr[i * 4 + 0] = rng() * Math.PI * 2;
    fishAnimArr[i * 4 + 1] = 0.6 + rng() * 0.8;
    fishAnimArr[i * 4 + 2] = 0.08 + rng() * 0.16;
    fishAnimArr[i * 4 + 3] = rng() * Math.PI * 2;
  }
  fishGeo.setAttribute('aFishPath', new THREE.InstancedBufferAttribute(fishPathArr, 4));
  fishGeo.setAttribute('aFishAnim', new THREE.InstancedBufferAttribute(fishAnimArr, 4));
  fishInst.instanceMatrix.needsUpdate = true;
  fishInst.frustumCulled = false;
  fishInst.matrixAutoUpdate = false;
  fishInst.updateMatrix();
  fishInst.layers.enable(1);
  group.add(fishInst);

  // -----------------------------------------------------------------------
  // 2. 210 OPTICALLY REFRACTIVE MICRO WATER BUBBLES DRIFTING WITH CURRENT
  // -----------------------------------------------------------------------
  const bubbleCount = 210;
  const bubbleGeo = new THREE.SphereGeometry(1.0, 8, 6);
  const bubbleData = new Float32Array(bubbleCount * 4);

  const bubbleMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    transparent: true,
    depthWrite: false,
    uniforms: { ...KELP_UNIFORMS },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uCurrentStr;
      attribute vec4 aBubData;
      out vec3 vWorldPos;
      out vec3 vNormal;

      void main() {
        float yOff = aBubData.x;
        float speed = aBubData.y;
        float phase = aBubData.z;
        float wob = aBubData.w;

        float travel = mod(yOff + uTime * speed, 9.2);
        float currentDrift = sin(uTime * 0.85 + travel * 0.45) * 0.28 * uCurrentStr;
        float wobbleX = sin(uTime * 2.2 + phase + travel * 1.4) * wob + currentDrift;
        float wobbleZ = cos(uTime * 1.8 + phase * 1.3 + travel * 1.2) * wob;

        mat4 instM = modelMatrix * instanceMatrix;
        vec4 wp = instM * vec4(position, 1.0);
        wp.y += travel;
        wp.x += wobbleX;
        wp.z += wobbleZ;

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
      out vec4 fragColor;

      void main() {
        vec3 N = normalize(vNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 H = normalize(uSunDir + V);

        float ndv = max(dot(N, V), 0.0);
        float rim = pow(1.0 - ndv, 1.9);
        float pinpoint = pow(max(dot(N, H), 0.0), 32.0);
        float upperArc = smoothstep(0.0, 0.85, N.y) * rim;
        float lowerDark = smoothstep(0.2, -0.75, N.y) * (0.45 + 0.55 * rim);

        vec3 col = mix(vec3(0.08, 0.28, 0.30), vec3(1.0, 1.0, 1.0), clamp(upperArc * 1.5 + pinpoint * 2.4 + rim * 0.72, 0.0, 1.0));
        col *= (1.0 - lowerDark * 0.55);

        float alpha = clamp(0.14 + rim * 0.94 + pinpoint * 1.0, 0.0, 0.98);
        alpha *= smoothstep(0.4, 1.2, vWorldPos.y) * smoothstep(10.2, 8.8, vWorldPos.y);
        fragColor = vec4(col * uSunIntensity, alpha);
      }
    `,
  });

  const bubbleInst = new THREE.InstancedMesh(bubbleGeo, bubbleMat, bubbleCount);
  const emitters = [
    { x: -2.05, z: 7.4, spread: 0.22 },
    { x:  2.25, z: 6.8, spread: 0.22 },
    { x: -1.65, z: -2.0, spread: 0.32 },
    { x:  1.95, z: -5.5, spread: 0.32 },
  ];

  for (let i = 0; i < bubbleCount; i++) {
    const em = emitters[i < 75 ? 0 : i < 150 ? 1 : i < 180 ? 2 : 3];
    const r = 0.008 + Math.pow(rng(), 2.1) * 0.036;
    dummy.position.set(
      em.x + (rng() - 0.5) * em.spread,
      0.5,
      em.z + (rng() - 0.5) * em.spread
    );
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(r * 1.06, r * 0.88, r * 1.06);
    dummy.updateMatrix();
    bubbleInst.setMatrixAt(i, dummy.matrix);

    bubbleData[i * 4 + 0] = rng() * 9.2;
    bubbleData[i * 4 + 1] = 0.55 + rng() * 0.65;
    bubbleData[i * 4 + 2] = rng() * Math.PI * 2;
    bubbleData[i * 4 + 3] = 0.04 + rng() * 0.07;
  }
  bubbleGeo.setAttribute('aBubData', new THREE.InstancedBufferAttribute(bubbleData, 4));
  bubbleInst.instanceMatrix.needsUpdate = true;
  bubbleInst.renderOrder = 6;
  bubbleInst.frustumCulled = false;
  bubbleInst.matrixAutoUpdate = false;
  bubbleInst.updateMatrix();
  group.add(bubbleInst);

  // -----------------------------------------------------------------------
  // 3. DRIFTING SUNLIT MARINE SNOW MOTES CARRIED BY UNDERWATER CURRENT
  // -----------------------------------------------------------------------
  const moteCount = 220;
  const motePos = new Float32Array(moteCount * 3);
  const motePhase = new Float32Array(moteCount);
  const moteSize = new Float32Array(moteCount);
  for (let i = 0; i < moteCount; i++) {
    motePos[i * 3 + 0] = (rng() - 0.5) * 18.0;
    motePos[i * 3 + 1] = 0.6 + rng() * 10.6;
    motePos[i * 3 + 2] = 10.5 - rng() * 30.0;
    motePhase[i] = rng() * Math.PI * 2;
    moteSize[i] = 1.8 + rng() * 2.8;
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
  moteGeo.setAttribute('aPhase', new THREE.BufferAttribute(motePhase, 1));
  moteGeo.setAttribute('aSize', new THREE.BufferAttribute(moteSize, 1));

  const moteMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { ...KELP_UNIFORMS },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uCurrentStr;
      attribute float aPhase;
      attribute float aSize;
      out float vAlpha;
      void main() {
        vec3 p = position;
        p.x = mod(p.x + uTime * 0.35 * uCurrentStr + 9.0, 18.0) - 9.0;
        p.y += cos(uTime * 0.28 + aPhase * 1.3) * 0.22;
        vec4 mv = viewMatrix * modelMatrix * vec4(p, 1.0);
        float dist = max(1.0, -mv.z);
        gl_PointSize = clamp(aSize * (16.0 / dist), 1.4, 5.5);
        vAlpha = smoothstep(26.0, 3.0, dist) * (0.28 + 0.20 * sin(uTime * 1.1 + aPhase));
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      in float vAlpha;
      out vec4 fragColor;
      void main() {
        float d = length(gl_PointCoord - vec2(0.5)) * 2.0;
        float soft = exp(-d * d * 3.6);
        fragColor = vec4(vec3(0.80, 0.98, 0.92) * soft * vAlpha, 1.0);
      }
    `,
  });
  const motes = new THREE.Points(moteGeo, moteMat);
  motes.renderOrder = 6;
  motes.frustumCulled = false;
  motes.matrixAutoUpdate = false;
  motes.updateMatrix();
  group.add(motes);

  return { group };
}
