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
// LUSH UNDERSTORY SEAWEEDS & MEADOW-LAKE-THREEJS UPDATED 3D GRASS — V14
// 1. CLONED & ADAPTED FROM Meadow-Lake-Threejs (commits aa3e1cb, 07506b1, 0a894de)
//    + ZERO-KINK VERTEX SHADER + PER-BLADE GREEN-AREA-ONLY MASKING:
//    - Ring A (camera-following toroidal clipmap): 7-segment smooth-arc 3D blades
//      covering the full near foreground with 28° rolled V-fold normals.
//    - Ring B (wall-to-wall mid/far LOD): 4-segment smooth-arc 3D blades
//      (zero 2-segment mid-blade V-kinks!) with smooth distance crossfade.
//    - C² kink-free vertex shader: smooth `vFolH^2 * (0.45 + 0.55 * vFolH)` arc-preserving
//      sway (uniform phase per blade, no `position.x` twist, no `max()` fattening elbow).
//    - Per-blade root green-turf check (`aBladeRoot` -> `evalSeagrassPatchMask >= 0.56`)
//      so 100% of every blade sits strictly inside the green area (ZERO blades on sand!).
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

// Cloned from Meadow-Lake-Threejs `buildLongCurvy3DGrassGeo` (commits 07506b1 & 0a894de):
// Smooth progressive arc integration, pointed single-vertex tip, 28° rolled V-fold normals,
// per-vertex botanical gradient (`aBladeCol`), `aBladeSide`/`aBladeAxis`, and `aBladeRoot`.
function buildLongCurvy3DGrassGeo(opts = {}) {
  const {
    totalBlades = 7,
    widthMul = 1.32,
    spreadMin = 0.16,
    spreadMax = 0.26,
    seed = 19307,
    segs = 7,
  } = opts;
  const positions = [];
  const normals = [];
  const uvs = [];
  const colors = [];
  const bladeSides = [];
  const bladeAxes = [];
  const bladeRoots = [];
  const indices = [];
  const rng = createRng(seed);

  // Coastal marine seagrass olive-emerald botanical vertex gradient
  const colRoot      = new THREE.Color('#243e22');
  const colLower     = new THREE.Color('#3b5f26');
  const colMid       = new THREE.Color('#5a8434');
  const colTip       = new THREE.Color('#90b24c');
  const colStrawRoot = new THREE.Color('#334a20');
  const colStrawMid  = new THREE.Color('#6f8838');
  const colStrawTip  = new THREE.Color('#a4b652');
  const tmpC = new THREE.Color();

  const rollRad = (28.0 * Math.PI) / 180.0;
  const cosRoll = Math.cos(rollRad);
  const sinRoll = Math.sin(rollRad);

  for (let b = 0; b < totalBlades; b++) {
    const ang = (b / totalBlades) * Math.PI * 2.0 + (rng() - 0.5) * 0.52;
    const isOuter = b >= Math.floor(totalBlades * 0.36);
    const isDroop = b >= Math.floor(totalBlades * 0.68);
    const radMax = isOuter ? (spreadMin + rng() * (spreadMax - spreadMin)) : (spreadMin * 0.62);
    const rad = Math.pow(rng(), 0.58) * radMax;
    const bx = Math.cos(ang) * rad;
    const bz = Math.sin(ang) * rad;

    const yaw = ang + (rng() - 0.5) * 0.90;
    const dx = Math.cos(yaw), dz = Math.sin(yaw);
    const rx = -dz, rz = dx;

    const tier = b / totalBlades;
    const len = tier < 0.22
      ? (0.42 + rng() * 0.14)
      : (tier < 0.66 ? (0.54 + rng() * 0.18) : (0.68 + rng() * 0.22));

    const w0 = (0.0104 + rng() * 0.0030) * widthMul;
    // Supple buoyant marine Zostera eelgrass ribbons: strong natural arch & graceful streaming drape!
    const baseLean = isDroop
      ? (0.38 + rng() * 0.18)
      : (isOuter ? (0.28 + rng() * 0.14) : (0.20 + rng() * 0.12));
    const bendTotal = isDroop
      ? (1.28 + rng() * 0.38)
      : (isOuter ? (1.02 + rng() * 0.30) : (0.76 + rng() * 0.24));

    const isStraw = (b === 4);
    const shadeVar = 0.94 + rng() * 0.12;

    const base = positions.length / 3;
    const segLen = len / segs;
    let reach = 0.0;
    let y = -0.08;

    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      if (s > 0) {
        const tMid = (s - 0.5) / segs;
        const thetaMid = baseLean + bendTotal * (tMid * tMid);
        reach += Math.sin(thetaMid) * segLen;
        y += Math.cos(thetaMid) * segLen;
      }

      const theta = baseLean + bendTotal * (t * t);
      const cosTh = Math.cos(theta);
      const sinTh = Math.sin(theta);

      const sideX = rx;
      const sideZ = rz;

      let fnx = -dx * cosTh;
      let fny = sinTh;
      let fnz = -dz * cosTh;
      const fnLen = Math.hypot(fnx, fny, fnz) || 1.0;
      fnx /= fnLen; fny /= fnLen; fnz /= fnLen;

      let nlx = fnx * cosRoll - sideX * sinRoll;
      let nly = fny * cosRoll;
      let nlz = fnz * cosRoll - sideZ * sinRoll;
      const nll = Math.hypot(nlx, nly, nlz) || 1.0;
      nlx /= nll; nly /= nll; nlz /= nll;

      let nrx = fnx * cosRoll + sideX * sinRoll;
      let nry = fny * cosRoll;
      let nrz = fnz * cosRoll + sideZ * sinRoll;
      const nrl = Math.hypot(nrx, nry, nrz) || 1.0;
      nrx /= nrl; nry /= nrl; nrz /= nrl;

      const cx = bx + dx * reach;
      const cz = bz + dz * reach;
      const hw = w0 * Math.max(0.0, 1.0 - Math.pow(t, 1.35));

      if (isStraw) {
        if (t < 0.5) tmpC.copy(colStrawRoot).lerp(colStrawMid, t * 2.0);
        else tmpC.copy(colStrawMid).lerp(colStrawTip, (t - 0.5) * 2.0);
      } else {
        if (t < 0.35) tmpC.copy(colRoot).lerp(colLower, t / 0.35);
        else if (t < 0.70) tmpC.copy(colLower).lerp(colMid, (t - 0.35) / 0.35);
        else tmpC.copy(colMid).lerp(colTip, (t - 0.70) / 0.30);
      }
      tmpC.multiplyScalar(shadeVar);

      if (s < segs) {
        positions.push(
          cx - sideX * hw, y, cz - sideZ * hw,
          cx + sideX * hw, y, cz + sideZ * hw
        );
        normals.push(nlx, nly, nlz, nrx, nry, nrz);
        uvs.push(0.0, t, 1.0, t);
        colors.push(tmpC.r, tmpC.g, tmpC.b, tmpC.r, tmpC.g, tmpC.b);
        bladeSides.push(-1.0, 1.0);
        bladeAxes.push(rx, rz, rx, rz);
        bladeRoots.push(bx, bz, bx, bz);
      } else {
        positions.push(cx, y, cz);
        normals.push(fnx, fny, fnz);
        uvs.push(0.5, 1.0);
        colors.push(tmpC.r, tmpC.g, tmpC.b);
        bladeSides.push(0.0);
        bladeAxes.push(rx, rz);
        bladeRoots.push(bx, bz);
      }
    }

    for (let s = 0; s < segs - 1; s++) {
      const r0 = base + s * 2;
      const r1 = base + (s + 1) * 2;
      indices.push(r0, r0 + 1, r1, r0 + 1, r1 + 1, r1);
    }
    const lastPair = base + (segs - 1) * 2;
    const tipIdx = base + segs * 2;
    indices.push(lastPair, lastPair + 1, tipIdx);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aBladeCol', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('aBladeSide', new THREE.Float32BufferAttribute(bladeSides, 1));
  geo.setAttribute('aBladeAxis', new THREE.Float32BufferAttribute(bladeAxes, 2));
  geo.setAttribute('aBladeRoot', new THREE.Float32BufferAttribute(bladeRoots, 2));
  geo.setIndex(indices);
  return geo;
}

// Vertex-lit 3D seagrass material with C² kink-free arc-preserving bend & strict per-blade green-area mask
function createMeadowLakeUnderwaterGrassMaterial(opts = {}) {
  const {
    cameraSmartLod3D = false,
    wallToWall3D = false,
    patchSize = 10.6,
    fwdBiasMul = 0.24,
    lodFadeOut = [4.4, 5.9],
    lodOutJit = 1.15,
    ringAIn = null,
    wallThinParams = [22.0, 42.0, 0.72],
  } = opts;

  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.DoubleSide,
    uniforms: {
      ...KELP_UNIFORMS,
      uPatchSize:   { value: patchSize },
      uFwdBiasMul:  { value: fwdBiasMul },
      uLodOut:      { value: new THREE.Vector3(lodFadeOut ? lodFadeOut[0] : 99.0, lodFadeOut ? lodFadeOut[1] : 100.0, lodOutJit) },
      uRingAIn:     { value: ringAIn ? new THREE.Vector4(ringAIn[0], ringAIn[1], ringAIn[2], ringAIn[3]) : new THREE.Vector4(-1.0, -1.0, 1.0, 0.24) },
      uRingAInJit:  { value: 1.15 },
      uWallThin:    { value: new THREE.Vector3(wallThinParams[0], wallThinParams[1], wallThinParams[2]) },
    },
    vertexShader: /* glsl */ `
      ${UNDERWATER_GLSL_COMMON}
      uniform float uCurrentStr;
      uniform float uPatchSize;
      uniform float uFwdBiasMul;
      uniform vec3 uLodOut;
      uniform vec4 uRingAIn;
      uniform float uRingAInJit;
      uniform vec3 uWallThin;

      in vec3 aBladeCol;
      in float aBladeSide;
      in vec2 aBladeAxis;
      in vec2 aBladeRoot;
      ${wallToWall3D ? 'in float aHash;' : ''}

      out vec3 vGrassFinalCol;

      float mfHash(vec2 p) {
        vec3 a = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
        a += dot(a, a.yzx + 33.33);
        return fract((a.x + a.y) * a.z);
      }
      float mfNoise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(mfHash(i), mfHash(i + vec2(1.0, 0.0)), u.x),
          mix(mfHash(i + vec2(0.0, 1.0)), mfHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      float evalSeabedY(vec2 xz) {
        float cx = sin(xz.y * 0.055 + 0.35) * 0.75 + cos(xz.y * 0.028) * 0.25;
        float dx = abs(xz.x - cx);
        float bankLift = smoothstep(2.6, 12.0, dx) * 0.85;
        float broad = sin(xz.x * 0.14 + xz.y * 0.11) * 0.15
                    + cos(xz.x * 0.22 - xz.y * 0.15) * 0.10;
        float ripples = sin(xz.y * 2.2 + sin(xz.x * 0.5) * 1.4) * 0.032;
        float farLift = smoothstep(-16.0, -52.0, xz.y) * 0.65;
        return bankLift + broad + ripples + farLift;
      }

      vec3 evalSeabedSlopeNormal(vec2 xz) {
        float eps = 0.25;
        float hL = evalSeabedY(xz - vec2(eps, 0.0));
        float hR = evalSeabedY(xz + vec2(eps, 0.0));
        float hD = evalSeabedY(xz - vec2(0.0, eps));
        float hU = evalSeabedY(xz + vec2(0.0, eps));
        return normalize(vec3(hL - hR, 2.0 * eps, hD - hU));
      }

      void main() {
        vec3 transformed = position;
        float vFolH = clamp(uv.y, 0.0, 1.0);

        vec3 camFwd = vec3(-viewMatrix[0][2], -viewMatrix[1][2], -viewMatrix[2][2]);
        float horizLen = length(camFwd.xz);
        vec2 camFwdXZ = horizLen > 1e-4 ? (camFwd.xz / horizLen) : vec2(0.0, -1.0);
        float fwdBias = smoothstep(0.15, 0.70, horizLen) * (uPatchSize * uFwdBiasMul);
        vec2 patchCenterXZ = cameraPosition.xz + camFwdXZ * fwdBias;

        vec3 wrapDelta = vec3(0.0);
        vec3 instOrigin;
        float camInstDist;
        float camInstDistXZ;
        bool culled = false;

        ${cameraSmartLod3D ? `
          vec2 baseXZ = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xz;
          vec2 tileCell = floor((patchCenterXZ - baseXZ) / uPatchSize + 0.5);
          vec2 rawWrappedXZ = baseXZ + tileCell * uPatchSize;
          vec2 aperiodicOff = vec2(
            mfHash(rawWrappedXZ * 1.37 + tileCell * 17.3 + vec2(3.1, -9.7)) - 0.5,
            mfHash(rawWrappedXZ * 1.37 + tileCell * 29.1 + vec2(-11.4, 5.9)) - 0.5
          ) * 0.28;
          vec2 wrappedXZ = rawWrappedXZ + aperiodicOff;
          vec2 toInstXZ = wrappedXZ - cameraPosition.xz;
          camInstDistXZ = length(toInstXZ);
          bool behindCamCulled = (horizLen > 0.35) && (camInstDistXZ > 2.2) && (dot(toInstXZ / max(camInstDistXZ, 1e-4), camFwdXZ) < -0.25);
          float patchDistXZ = length(wrappedXZ - patchCenterXZ);
          bool boundsCulled = behindCamCulled || (wrappedXZ.y < -34.0) || (wrappedXZ.y > 13.0) || (abs(wrappedXZ.x) > 16.0)
                            || (patchDistXZ > uLodOut.y + uLodOut.z * 0.55);
          float groundY = boundsCulled ? 0.0 : evalSeabedY(wrappedXZ);
          wrapDelta = vec3(wrappedXZ.x - baseXZ.x, groundY - 0.02, wrappedXZ.y - baseXZ.y);
          instOrigin = vec3(wrappedXZ.x, groundY - 0.02, wrappedXZ.y);
          camInstDist = length(cameraPosition - vec3(wrappedXZ.x, groundY, wrappedXZ.y));

          // Per-blade root green-turf check so ZERO blades ever spill onto yellow sand!
          vec2 bladeRootW = (modelMatrix * (instanceMatrix * vec4(aBladeRoot.x, 0.0, aBladeRoot.y, 1.0) + vec4(wrapDelta, 0.0))).xz;
          float bladeMask = boundsCulled ? 0.0 : evalSeagrassPatchMask(bladeRootW);
          float patchTaper = smoothstep(0.34, 0.58, bladeMask);

          float lodJitOut = (mfHash(wrappedXZ * 1.13 + vec2(7.3, -4.1)) - 0.5) * uLodOut.z;
          float lodOutScale = 1.0 - smoothstep(uLodOut.x, uLodOut.y, patchDistXZ + lodJitOut);
          float clipScale = lodOutScale;
          if (boundsCulled || bladeMask < 0.34 || clipScale < 0.02) {
            culled = true;
            transformed = vec3(0.0);
          } else {
            transformed.y *= (0.48 + 0.52 * patchTaper) * clipScale;
            transformed.xz *= (0.72 + 0.28 * patchTaper) * mix(0.45, 1.0, sqrt(clipScale));
          }
        ` : `
          instOrigin = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          camInstDist = length(cameraPosition - instOrigin);
          vec2 toInstXZ = instOrigin.xz - cameraPosition.xz;
          camInstDistXZ = length(toInstXZ);
          bool behindCamCulled = (horizLen > 0.35) && (camInstDistXZ > 2.2) && (dot(toInstXZ / max(camInstDistXZ, 1e-4), camFwdXZ) < -0.32);

          // Per-blade root green-turf check so ZERO Ring B blades spill onto yellow sand!
          vec2 bladeRootW = (modelMatrix * instanceMatrix * vec4(aBladeRoot.x, 0.0, aBladeRoot.y, 1.0)).xz;
          float bladeMask = behindCamCulled ? 0.0 : evalSeagrassPatchMask(bladeRootW);
          float patchTaper = smoothstep(0.34, 0.58, bladeMask);

          float ringBInScale = 1.0;
          if (uRingAIn.x >= 0.0) {
            float ringAFwdBias = smoothstep(0.15, 0.70, horizLen) * (uRingAIn.z * uRingAIn.w);
            vec2 ringACenterXZ = cameraPosition.xz + camFwdXZ * ringAFwdBias;
            float ringADistXZ = length(instOrigin.xz - ringACenterXZ);
            float lodJitInB = (aHash - 0.5) * uRingAInJit;
            ringBInScale = smoothstep(uRingAIn.x, uRingAIn.y, ringADistXZ + lodJitInB);
          }
          float thinSurvival = mix(1.0, uWallThin.z, smoothstep(uWallThin.x, uWallThin.y, camInstDistXZ));
          bool distThinned = (aHash > thinSurvival);
          float farDenseT = smoothstep(10.0, 34.0, camInstDistXZ);
          float clumpSpreadComp = mix(1.04, 1.48, farDenseT);
          float distHeightComp = mix(1.0, 1.12, farDenseT);
          if (behindCamCulled || distThinned || bladeMask < 0.34 || ringBInScale < 0.02) {
            culled = true;
            transformed = vec3(0.0);
          } else {
            float extraRibbonW = mix(0.0, 0.010, farDenseT) * pow(max(0.0, 1.0 - vFolH), 1.25);
            if (abs(aBladeSide) > 0.01 && extraRibbonW > 0.0001) {
              transformed.xz += aBladeAxis * (aBladeSide * extraRibbonW);
            }
            transformed.xz *= clumpSpreadComp * mix(0.50, 1.0, sqrt(ringBInScale));
            transformed.y *= (0.48 + 0.52 * patchTaper) * distHeightComp * ringBInScale;
          }
        `}

        if (!culled) {
          // Smooth C² Edge-on & Top-down View-Fattening (tapers smoothly to 0 at tip — zero elbow or spearhead kink!)
          vec3 bladeRootSideW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * vec3(aBladeAxis.x, 0.0, aBladeAxis.y));
          vec3 toCamW = normalize(cameraPosition - instOrigin);
          vec3 toCamHoriz = length(toCamW.xz) > 0.001 ? normalize(vec3(toCamW.x, 0.0, toCamW.z)) : vec3(0.0, 0.0, 1.0);
          vec3 camRightW = vec3(toCamHoriz.z, 0.0, -toCamHoriz.x);
          float alignC = dot(bladeRootSideW, camRightW);
          float edgeOn = 1.0 - smoothstep(0.18, 0.78, abs(alignC));
          float topDownAmt = smoothstep(0.35, 0.85, abs(toCamW.y));
          float viewWiden = max(edgeOn, topDownAmt * 0.65);
          float sgn = alignC >= 0.0 ? 1.0 : -1.0;

          float tipTaper = max(0.0, 1.0 - pow(vFolH, 1.35));
          float distBoost = mix(1.0, ${wallToWall3D ? '1.65' : '1.35'}, smoothstep(2.5, ${wallToWall3D ? '28.0' : '10.0'}, camInstDist));
          float totalPad = 0.0085 * tipTaper * viewWiden * distBoost;

          vec3 localCamRight = transpose(mat3(instanceMatrix)) * camRightW;
          localCamRight.y = 0.0;
          float lcrL = length(localCamRight);
          if (lcrL > 0.0001 && abs(aBladeSide) > 0.01) {
            transformed.xz += (localCamRight.xz / lcrL) * (aBladeSide * sgn * totalPad);
          }

          // Smooth C² zero-slope-at-root progressive bend curve (eliminates ALL mid-blade kinks!)
          float bend = vFolH * vFolH * (0.45 + 0.55 * vFolH);

          // Combine coherent ocean current flow sweep + rhythmic surge into ONE smooth arc-preserving deflection
          vec2 swayXZ = vec2(0.0);
          ${cameraSmartLod3D ? `
          {
            // Unified directional ocean current (all eelgrass streams cohesively together at 35-55 deg with gentle eddy variation!)
            float eddyAng = (mfNoise(instOrigin.xz * 0.20 + vec2(4.1, -2.7)) - 0.5) * 0.52;
            float baseCurrAng = 0.42 + eddyAng;
            vec2 flowDirW = vec2(cos(baseCurrAng), sin(baseCurrAng));
            vec3 localFlow = transpose(mat3(instanceMatrix)) * vec3(flowDirW.x, 0.0, flowDirW.y);
            localFlow.y = 0.0;
            float lfLen = length(localFlow);
            vec2 localFlowDir = lfLen > 0.001 ? (localFlow.xz / lfLen) : flowDirW;
            float flowSweep = mix(0.46, 0.72, mfHash(instOrigin.xz * 1.9 + vec2(2.3, -5.7)));
            swayXZ += localFlowDir * (flowSweep * bend);
          }` : ''}

          // Coherent per-clump surge wave (uniform phase across blade width & height -> zero twist/kink!)
          float amp = (0.12 + uCurrentStr * 0.82) * bend;
          float clumpPhase = mfHash(instOrigin.xz * 1.73 + vec2(5.3, -8.1)) * 6.2831853;
          vec2 wWarp = vec2(
            mfNoise(instOrigin.xz * 0.095 + vec2(2.3, -4.1)),
            mfNoise(instOrigin.xz * 0.135 + vec2(-5.7, 3.4))
          ) * 4.6;
          float surgeWave = sin(uTime * 1.32 + wWarp.x + clumpPhase * 0.38) * 0.58
                          + sin(uTime * 2.05 + wWarp.y * 1.25 + clumpPhase * 0.72) * 0.42;
          float crossWave = cos(uTime * 1.12 + wWarp.y - wWarp.x * 0.5 + clumpPhase * 0.52);

          swayXZ.x += (0.42 + surgeWave * 0.22) * amp;
          swayXZ.y += (0.16 + crossWave * 0.13) * amp;

          // Arc-length preserving quadratic drop
          transformed.xz += swayXZ;
          transformed.y -= dot(swayXZ, swayXZ) * 0.55;
        }

        vec4 worldPos4 = modelMatrix * (instanceMatrix * vec4(transformed, 1.0) + vec4(wrapDelta, 0.0));
        vec3 vFolWorldPos = worldPos4.xyz;

        if (culled) {
          vGrassFinalCol = vec3(0.0);
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          return;
        }

        // =================================================================
        // MEADOW-LAKE-THREEJS VERTEX-LIT 3D GRASS SHADING (UNDERWATER)
        // 1:1 Root-to-Floor green match + rolled V-fold normal + caustics + SSS
        // =================================================================
        vec3 instTint = vec3(1.0);
        #ifdef USE_INSTANCING_COLOR
          instTint = instanceColor;
        #endif
        vec3 gBase = aBladeCol * instTint;

        vec3 rawWorldN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
        vec3 bentN = rawWorldN;
        bentN.y = max(bentN.y, 0.48);
        vec3 bladeN = normalize(mix(vec3(0.0, 1.0, 0.0), bentN, 0.34));
        vec3 terrainSlopeN = evalSeabedSlopeNormal(vFolWorldPos.xz);

        float farNormBlendV = smoothstep(7.0, 22.0, camInstDistXZ);
        float detailKeepV = 1.0 - smoothstep(5.0, 16.0, camInstDistXZ);
        float rootNormBlendV = smoothstep(0.14, 0.44, vFolH) * mix(1.0, 0.14, farNormBlendV);
        vec3 fN = normalize(mix(terrainSlopeN, bladeN, rootNormBlendV));
        vec3 fV = normalize(cameraPosition - vFolWorldPos);

        // 1:1 Exact Shared Underwater Seagrass Floor Albedo at root (h = 0..0.28)
        vec3 exactFloorGreen = evalSharedSeagrassTurfAlbedo(vFolWorldPos.xz);
        float selfAO = mix(1.00, 1.26, smoothstep(0.16, 0.78, vFolH));
        selfAO = mix(1.0, selfAO, mix(0.12, 1.0, detailKeepV));

        vec3 landGradCol = mix(exactFloorGreen * mix(0.97, 1.08, vFolH), exactFloorGreen * mix(0.92, 1.34, vFolH), detailKeepV);
        vec3 bladeTint = gBase * selfAO * 0.46;
        vec3 blendedBlade = mix(landGradCol, bladeTint, mix(0.14, 0.62, detailKeepV));
        float tipSunMask = smoothstep(0.64, 0.99, vFolH);
        blendedBlade *= mix(vec3(1.0), vec3(1.22, 1.18, 0.84), tipSunMask * 0.42 * mix(0.12, 1.0, detailKeepV));

        float rootBlend = smoothstep(0.12, mix(0.42, 0.84, farNormBlendV), vFolH);
        vec3 diffCol = mix(exactFloorGreen, blendedBlade, rootBlend * mix(1.0, 0.16, farNormBlendV));
        // Subtle marine underwater cyan-olive color absorption with distance
        diffCol *= mix(vec3(1.0), vec3(0.80, 1.02, 0.96), smoothstep(3.5, 13.5, camInstDistXZ) * 0.52);

        // Exact seabed canopy shadow & dapple match at root so seam completely disappears!
        float cx = sin(vFolWorldPos.z * 0.055 + 0.35) * 0.75 + cos(vFolWorldPos.z * 0.028) * 0.25;
        float bankMask = smoothstep(1.5, 4.8, abs(vFolWorldPos.x - cx));
        float canopyShadow = 1.0 - bankMask * 0.70;
        float dapple = 0.65 + 0.35 * sin(vFolWorldPos.x * 0.92 + uTime * 0.25) * cos(vFolWorldPos.z * 0.68 - uTime * 0.20);

        BakedGISample gi = sampleBakedGI(vFolWorldPos, fN);
        float NdotL = max(dot(fN, uSunDir), 0.0);
        float flankShadeEel = mix(1.0, 0.62, bankMask);
        vec3 sunDirect = vec3(1.16, 1.02, 0.74) * (0.14 + 0.92 * NdotL) * mix(canopyShadow, gi.sunTrans, 0.58) * dapple * gi.ao * flankShadeEel * uSunIntensity;
        vec3 hemiAmbient = (gi.indirect * 0.68 + gi.floorBounce * 0.34) * mix(0.55, 1.0, gi.ao);

        // Strictly sun-ray projected & canopy-occluded caustics flowing seamlessly from seabed onto sunlit eelgrass!
        vec3 caustW = sampleWorldCaustics(vFolWorldPos, uTime);
        float caustFade = exp(-max(0.0, -vFolWorldPos.z - 1.5) * 0.036);
        float eelCaustOcc = max(NdotL, 0.0) * mix(canopyShadow, gi.sunTrans, 0.62) * gi.ao;
        vec3 causticLight = vec3(1.14, 1.22, 1.02) * caustW * eelCaustOcc * caustFade * 1.45 * uSunIntensity;

        // Warm honey-olive backlit SSS + wet cuticle specular sheen on upper 3D blade arcs
        float wrapL = max(dot(fN, uSunDir) * 0.65 + 0.35, 0.0);
        float bDot = clamp(dot(fV, -uSunDir), 0.0, 1.0);
        float backL = (bDot * bDot) * smoothstep(0.05, 0.88, wrapL);
        float tipTrans = smoothstep(0.24, 0.98, vFolH);
        float farDetailKeep = mix(0.08, 1.0, detailKeepV);
        vec3 sss = vec3(0.76, 0.94, 0.26) * diffCol * (0.45 + 1.85 * backL) * tipTrans * farDetailKeep * mix(canopyShadow, gi.sunTrans, 0.5) * uSunIntensity;

        vec3 fH = normalize(uSunDir + fV);
        float cuticleArc = smoothstep(0.36, 0.66, vFolH) * (1.0 - smoothstep(0.88, 1.0, vFolH) * 0.28);
        float nh = max(dot(fN, fH), 0.0);
        float nh2 = nh * nh; float nh4 = nh2 * nh2; float nh8 = nh4 * nh4; float nh16 = nh8 * nh8;
        float specSheen = min(nh16 * cuticleArc * 0.20, 0.26) * farDetailKeep * canopyShadow * uSunIntensity;

        vec3 lit = diffCol * (sunDirect + hemiAmbient + causticLight) + sss + vec3(0.84, 0.94, 0.86) * specSheen;
        vGrassFinalCol = finishOut(applyUnderwaterFog(lit, vFolWorldPos, cameraPosition));

        gl_Position = projectionMatrix * viewMatrix * worldPos4;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      in vec3 vGrassFinalCol;
      out vec4 fragColor;
      void main() {
        fragColor = vec4(vGrassFinalCol, 1.0);
      }
    `,
  });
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

        vec3 albedo = tex.rgb * uTintMul * vInstTint * 1.14;
        float rootAO = smoothstep(0.0, 0.36, vUv.y);
        albedo *= (0.34 + 0.66 * rootAO);

        vec3 sunDir = getUnderSunDir();
        vec3 sunCol = evalBeerSun(vWorldPos.y);
        float wrapL = max(0.0, (dot(shadeN, sunDir) + 0.32) / 1.32);
        float backLight = pow(clamp(dot(V, -sunDir) * 0.5 + 0.5, 0.0, 1.0), 1.9);
        float rim = pow(1.0 - max(dot(N, V), 0.0), 1.8);

        vec3 H = normalize(sunDir + V);
        float spec = pow(max(dot(N, H), 0.0), 28.0) * (uSpecStr * 1.65 + 0.18);

        BakedGISample gi = sampleBakedGI(vWorldPos, shadeN);
        float giSun = mix(0.48, 1.15, gi.sunTrans);
        vec3 sunDirect = sunCol * (0.18 + 1.08 * wrapL) * giSun * mix(1.0, gi.ao, 0.55) * uSunIntensity;
        vec3 ambient = gi.indirect * 0.88 + gi.floorBounce * smoothstep(0.30, -0.5, shadeN.y) * 0.48 + vec3(0.04, 0.14, 0.16) * uSunIntensity;
        vec3 caustRGB = sampleWorldCaustics(vWorldPos, uTime) * pow(max(dot(shadeN, sunDir), 0.0), 0.85) * smoothstep(0.18, 0.86, gi.sunTrans) * gi.ao;
        vec3 sss = uSssColor * sunCol * (0.36 + 0.88 * backLight + 0.68 * rim) * smoothstep(0.10, 0.90, vUv.y) * giSun * uSunIntensity;

        vec3 lit = albedo * (sunDirect + ambient + sunCol * vec3(1.30, 1.42, 1.22) * caustRGB * 3.10 * uSunIntensity) + sss + sunCol * vec3(0.92, 0.98, 0.94) * spec;
        fragColor = vec4(finishOut(applyUnderwaterFog(lit, vWorldPos, cameraPosition)), 1.0);
      }
    `,
  });
}

export function createUnderstorySeaweeds(stalks, heroBoulders, isMobile = false) {
  const group = new THREE.Group();
  const rng = createRng(559922);
  const botTex = getBotanicalTextures();
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();

  // -----------------------------------------------------------------------
  // 1. MEADOW-LAKE-THREEJS UPDATED 3D GRASS (RING A 7-SEG + RING B 4-SEG)
  //    Ring A: 170 camera-following clipmap clumps × 7 blades × 7 segs (15,470 tris)
  //    Ring B: 380 wall-to-wall mid/far clumps × 5 blades × 4 segs (13,300 tris)
  //    Total:  28,770 tris, C² kink-free vertex-lit shader, strictly green-area-only!
  // -----------------------------------------------------------------------
  const PATCH_SIZE_A = 11.4;
  const TARGET_RING_A = isMobile ? 140 : 215;

  // Authentic marine eelgrass (Zostera) emerald-olive chlorophyll palette (never bright terrestrial lawn yellow!)
  const colEmeraldHollow = new THREE.Color('#276840');
  const colMidSward      = new THREE.Color('#448c52');
  const colGoldenFescue  = new THREE.Color('#74a45a');

  const grassGeoA = buildLongCurvy3DGrassGeo({
    segs: 5,
    totalBlades: isMobile ? 8 : 9,
    widthMul: 1.62,
    spreadMin: 0.18,
    spreadMax: 0.30,
    seed: 19307,
  });
  const grassMatA = createMeadowLakeUnderwaterGrassMaterial({
    cameraSmartLod3D: true,
    wallToWall3D: false,
    patchSize: PATCH_SIZE_A,
    fwdBiasMul: 0.24,
    lodFadeOut: [4.4, 5.9],
    lodOutJit: 1.15,
    ringAIn: null,
  });

  // Populate Ring A toroidal clipmap grid (exact Meadow-Lake stratified jitter)
  const gridX = Math.round(Math.sqrt(TARGET_RING_A));
  const gridZ = Math.ceil(TARGET_RING_A / gridX);
  const cellX = PATCH_SIZE_A / gridX;
  const cellZ = PATCH_SIZE_A / gridZ;
  const allCells = [];
  for (let gy = 0; gy < gridZ; gy++) {
    for (let gx = 0; gx < gridX; gx++) allCells.push([gx, gy]);
  }
  for (let i = allCells.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = allCells[i]; allCells[i] = allCells[j]; allCells[j] = tmp;
  }

  const grassInstA = new THREE.InstancedMesh(grassGeoA, grassMatA, TARGET_RING_A);
  grassInstA.frustumCulled = false;
  for (let i = 0; i < TARGET_RING_A; i++) {
    const [gx, gy] = allCells[i];
    let lx = -PATCH_SIZE_A * 0.5 + (gx + (rng() - 0.15) * 1.30) * cellX;
    let lz = -PATCH_SIZE_A * 0.5 + (gy + (rng() - 0.15) * 1.30) * cellZ;
    if (lx < -PATCH_SIZE_A * 0.5) lx += PATCH_SIZE_A; else if (lx > PATCH_SIZE_A * 0.5) lx -= PATCH_SIZE_A;
    if (lz < -PATCH_SIZE_A * 0.5) lz += PATCH_SIZE_A; else if (lz > PATCH_SIZE_A * 0.5) lz -= PATCH_SIZE_A;
    const s = 1.14 + rng() * 0.48;
    dummy.position.set(lx, 0.0, lz);
    dummy.rotation.set((rng() - 0.5) * 0.16, rng() * Math.PI * 2.0, (rng() - 0.5) * 0.16);
    dummy.scale.set(s * (0.78 + rng() * 0.52), s * (0.78 + rng() * 0.58), s * (0.78 + rng() * 0.52));
    dummy.updateMatrix();
    grassInstA.setMatrixAt(i, dummy.matrix);

    const v = 0.94 + rng() * 0.14;
    const fescueMix = rng() < 0.24 ? (0.26 + rng() * 0.24) : 0.0;
    const hollowMix = rng() < 0.26 ? (0.22 + rng() * 0.20) : 0.0;
    tint.copy(colMidSward).lerp(colEmeraldHollow, hollowMix).lerp(colGoldenFescue, fescueMix);
    tint.setRGB(Math.max(0.02, tint.r * v), Math.max(0.03, tint.g * v), Math.max(0.015, tint.b * v));
    grassInstA.setColorAt(i, tint);
  }
  grassInstA.instanceMatrix.needsUpdate = true;
  if (grassInstA.instanceColor) grassInstA.instanceColor.needsUpdate = true;
  grassInstA.matrixAutoUpdate = false;
  grassInstA.updateMatrix();
  group.add(grassInstA);

  // Ring B: 3-segment smooth-arc wall-to-wall mid/far lush seagrass carpet (strictly on green turf!)
  const grassGeoB = buildLongCurvy3DGrassGeo({
    segs: 3,
    totalBlades: 7,
    widthMul: 1.78,
    spreadMin: 0.24,
    spreadMax: 0.40,
    seed: 27409,
  });
  const grassMatB = createMeadowLakeUnderwaterGrassMaterial({
    cameraSmartLod3D: false,
    wallToWall3D: true,
    patchSize: PATCH_SIZE_A,
    fwdBiasMul: 0.24,
    lodFadeOut: null,
    ringAIn: [3.8, 5.4, PATCH_SIZE_A, 0.24],
    wallThinParams: [20.0, 38.0, 0.72],
  });

  const grassSpotsB = [];
  let attempts = 0;
  const TARGET_RING_B = isMobile ? 115 : 435;
  while (grassSpotsB.length < TARGET_RING_B && attempts < 14000) {
    attempts++;
    const z = 11.6 - rng() * 38.0;
    const cx = getCorridorCenterX(z);
    const x = cx + (rng() - 0.5) * 19.5;
    // Strict green-land spawn: clump center AND 0.32m neighborhood must be inside green land!
    const mask = getSeagrassPatchMask(x, z);
    if (mask > 0.38) {
      const mMin = Math.min(
        getSeagrassPatchMask(x + 0.32, z),
        getSeagrassPatchMask(x - 0.32, z),
        getSeagrassPatchMask(x, z + 0.32),
        getSeagrassPatchMask(x, z - 0.32)
      );
      if (mMin > 0.30 && rng() < mask * 1.25) {
        const s = 0.88 + mask * 0.54 + rng() * 0.46;
        grassSpotsB.push({ x, z, sx: s, sy: s * (0.94 + rng() * 0.54) });
      }
    }
  }

  const grassCountB = grassSpotsB.length;
  const hashArrB = new Float32Array(grassCountB);
  const grassInstB = new THREE.InstancedMesh(grassGeoB, grassMatB, grassCountB);
  grassInstB.frustumCulled = false;

  for (let i = 0; i < grassCountB; i++) {
    const g = grassSpotsB[i];
    const y = getSeabedY(g.x, g.z) - 0.025;
    dummy.position.set(g.x, y, g.z);
    dummy.rotation.set((rng() - 0.5) * 0.14, rng() * Math.PI * 2.0, (rng() - 0.5) * 0.14);
    dummy.scale.set(g.sx, g.sy, g.sx);
    dummy.updateMatrix();
    grassInstB.setMatrixAt(i, dummy.matrix);
    hashArrB[i] = rng();

    const v = 0.94 + rng() * 0.14;
    const fescueMix = rng() < 0.24 ? (0.26 + rng() * 0.24) : 0.0;
    const hollowMix = rng() < 0.26 ? (0.22 + rng() * 0.20) : 0.0;
    tint.copy(colMidSward).lerp(colEmeraldHollow, hollowMix).lerp(colGoldenFescue, fescueMix);
    tint.setRGB(Math.max(0.02, tint.r * v), Math.max(0.03, tint.g * v), Math.max(0.015, tint.b * v));
    grassInstB.setColorAt(i, tint);
  }
  grassGeoB.setAttribute('aHash', new THREE.InstancedBufferAttribute(hashArrB, 1));
  grassInstB.instanceMatrix.needsUpdate = true;
  if (grassInstB.instanceColor) grassInstB.instanceColor.needsUpdate = true;
  grassInstB.matrixAutoUpdate = false;
  grassInstB.updateMatrix();
  group.add(grassInstB);

  // -----------------------------------------------------------------------
  // 2. SLENDER CURLING TRANSLUCENT PLUM RIBBONS
  // -----------------------------------------------------------------------
  const purpleGeo = createPurpleRibbonClusterGeo();
  const purpleMat = createTexturedSeaweedMaterial(botTex.purpleRibbon, '#2c3818', 0.22, 1.05, 0.22, [0.62, 0.72, 0.22]);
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
    dummy.scale.set(p.scale * 0.58, p.scale * (0.38 + rng() * 0.16), p.scale * 0.58);
    dummy.updateMatrix();
    purpleInst.setMatrixAt(i, dummy.matrix);
    purplePhases[i] = rng() * Math.PI * 2;
    tint.setRGB(0.76 + rng() * 0.22, 0.82 + rng() * 0.18, 0.44 + rng() * 0.16);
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
  const redMat = createTexturedSeaweedMaterial(botTex.redAlgae, '#1e221b', 0.08, 1.25, 0.10, [0.36, 0.30, 0.24]);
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
    dummy.scale.setScalar(r.scale * 0.58);
    dummy.updateMatrix();
    redInst.setMatrixAt(i, dummy.matrix);
    redPhases[i] = rng() * Math.PI * 2;
    const hueShift = rng();
    if (hueShift < 0.45) tint.setRGB(0.32, 0.34, 0.24);
    else if (hueShift < 0.80) tint.setRGB(0.28, 0.30, 0.26);
    else tint.setRGB(0.36, 0.38, 0.22);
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
  const mintMat = createTexturedSeaweedMaterial(botTex.redAlgae, '#1c2c1a', 0.05, 1.15, 0.10, [0.24, 0.36, 0.18]);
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
