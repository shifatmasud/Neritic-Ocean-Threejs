import * as THREE from 'three';
import {
  SURFACE_Y,
  SUN_DIRECTION,
  BEER_LAMBERT_SIGMA,
  KELP_UNIFORMS,
  getSeabedY,
  getSeagrassPatchMask,
  clamp,
  smoothstep,
} from './kelpConstants.js';

// =========================================================================
// BAKED 3D VOLUMETRIC GLOBAL ILLUMINATION (MULTI-BOUNCE RADIOSITY SOLVER)
// Bakes once at startup (<10ms CPU, 258KB VRAM, 0 extra draw calls/frame!):
//   1. tGiTop (48x12x56 RGBA8 Data3DTexture):
//      RGB = Overhead Beer-Lambert Caribbean sky irradiance + golden-amber
//            Macrocystis kelp canopy multi-scatter color bleed (range 0..2.0)
//      A   = Volumetric 3D ambient occlusion (boulders, seabed, holdfasts)
//   2. tGiBot (48x12x56 RGBA8 Data3DTexture):
//      RGB = Upward multi-scale Gaussian radiosity bounce from sunlit coral
//            sand corridor (warm gold) & mossy seagrass banks (range 0..2.0)
//      A   = Directional 3D sun transmittance along SUN_DIRECTION through
//            real kelp columns, floating canopy crowns, and reef boulders
// =========================================================================

export const GI_BOUNDS = {
  minX: -24.0, maxX: 24.0,
  minY:   0.0, maxY: SURFACE_Y,
  minZ: -44.0, maxZ: 14.0,
};

const NX = 48;
const NY = 12;
const NZ = 56;

// Separable 2D Gaussian blur for fast diffuse hemisphere radiosity convolution
function blur2D(src, w, h, channels, radius) {
  const tmp = new Float32Array(w * h * channels);
  const dst = new Float32Array(w * h * channels);
  const weights = new Float32Array(radius * 2 + 1);
  const sigma = Math.max(0.8, radius * 0.55);
  let wSum = 0.0;
  for (let k = -radius; k <= radius; k++) {
    const wt = Math.exp(-(k * k) / (2.0 * sigma * sigma));
    weights[k + radius] = wt;
    wSum += wt;
  }
  for (let i = 0; i < weights.length; i++) weights[i] /= wSum;

  // Horizontal pass
  for (let z = 0; z < h; z++) {
    for (let x = 0; x < w; x++) {
      const dstIdx = (z * w + x) * channels;
      for (let c = 0; c < channels; c++) {
        let acc = 0.0;
        for (let k = -radius; k <= radius; k++) {
          const sx = clamp(x + k, 0, w - 1);
          acc += src[(z * w + sx) * channels + c] * weights[k + radius];
        }
        tmp[dstIdx + c] = acc;
      }
    }
  }
  // Vertical pass
  for (let z = 0; z < h; z++) {
    for (let x = 0; x < w; x++) {
      const dstIdx = (z * w + x) * channels;
      for (let c = 0; c < channels; c++) {
        let acc = 0.0;
        for (let k = -radius; k <= radius; k++) {
          const sz = clamp(z + k, 0, h - 1);
          acc += tmp[(sz * w + x) * channels + c] * weights[k + radius];
        }
        dst[dstIdx + c] = acc;
      }
    }
  }
  return dst;
}

function sample2DBilinear(arr, w, h, channels, fx, fz, out) {
  const cx = clamp(fx, 0, w - 1.001);
  const cz = clamp(fz, 0, h - 1.001);
  const x0 = Math.floor(cx), z0 = Math.floor(cz);
  const x1 = Math.min(x0 + 1, w - 1), z1 = Math.min(z0 + 1, h - 1);
  const tx = cx - x0, tz = cz - z0;
  const i00 = (z0 * w + x0) * channels;
  const i10 = (z0 * w + x1) * channels;
  const i01 = (z1 * w + x0) * channels;
  const i11 = (z1 * w + x1) * channels;
  for (let c = 0; c < channels; c++) {
    const a = arr[i00 + c] + (arr[i10 + c] - arr[i00 + c]) * tx;
    const b = arr[i01 + c] + (arr[i11 + c] - arr[i01 + c]) * tx;
    out[c] = a + (b - a) * tz;
  }
}

export function bakeUnderwaterGI(stalks = [], boulders = []) {
  const t0 = performance.now();
  const sizeX = GI_BOUNDS.maxX - GI_BOUNDS.minX;
  const sizeY = GI_BOUNDS.maxY - GI_BOUNDS.minY;
  const sizeZ = GI_BOUNDS.maxZ - GI_BOUNDS.minZ;
  const dxStep = sizeX / (NX - 1);
  const dyStep = sizeY / (NY - 1);
  const dzStep = sizeZ / (NZ - 1);

  // 1. Precompute 2D seabed height, kelp canopy density, and direct floor irradiance
  const bedY2D = new Float32Array(NX * NZ);
  const canopy2D = new Float32Array(NX * NZ);
  const floorDirectRGB = new Float32Array(NX * NZ * 3);

  // Splat real giant kelp columns & floating canopy crowns into 2D density grid
  for (let s = 0; s < stalks.length; s++) {
    const st = stalks[s];
    const gx = (st.x - GI_BOUNDS.minX) / dxStep;
    const gz = (st.z - GI_BOUNDS.minZ) / dzStep;
    const rad = (2.35 * (st.scale || 1.0)) / Math.min(dxStep, dzStep);
    const rInt = Math.ceil(rad * 1.8);
    const weight = 0.24 * (0.75 + 0.25 * (st.stems || 1));
    const xMin = Math.max(0, Math.floor(gx - rInt));
    const xMax = Math.min(NX - 1, Math.ceil(gx + rInt));
    const zMin = Math.max(0, Math.floor(gz - rInt));
    const zMax = Math.min(NZ - 1, Math.ceil(gz + rInt));
    const inv2Sig2 = 1.0 / (2.0 * rad * rad * 0.48);
    for (let iz = zMin; iz <= zMax; iz++) {
      const dz = iz - gz;
      for (let ix = xMin; ix <= xMax; ix++) {
        const dx = ix - gx;
        const d2 = dx * dx + dz * dz;
        canopy2D[iz * NX + ix] += weight * Math.exp(-d2 * inv2Sig2);
      }
    }
  }

  // Smooth canopy field for broad volumetric kelp bleed & soft sky occlusion
  const canopySoft2D = blur2D(canopy2D, NX, NZ, 1, 3);

  // Precompute boulder world bounds for fast 3D AO + shadow tests
  const boulderBoxes = boulders.map((b) => {
    const by = getSeabedY(b.x, b.z) - b.sy * 0.26;
    return {
      x: b.x, y: by, z: b.z,
      rx: Math.max(0.25, b.sx),
      ry: Math.max(0.18, b.sy),
      rz: Math.max(0.25, b.sz),
      rMax: Math.max(b.sx, b.sy, b.sz) * 2.6,
    };
  });

  const sunSlopeX = SUN_DIRECTION.x / Math.max(0.25, SUN_DIRECTION.y);
  const sunSlopeZ = SUN_DIRECTION.z / Math.max(0.25, SUN_DIRECTION.y);
  const tmp1 = [0];

  // Evaluate direct sunlit seabed radiosity (warm golden sand vs mossy seagrass turf)
  for (let iz = 0; iz < NZ; iz++) {
    const wz = GI_BOUNDS.minZ + iz * dzStep;
    for (let ix = 0; ix < NX; ix++) {
      const wx = GI_BOUNDS.minX + ix * dxStep;
      const by = getSeabedY(wx, wz);
      bedY2D[iz * NX + ix] = by;

      // Project sun ray upward through kelp canopy
      const dh = Math.max(0.5, 9.2 - by);
      const sx = ((wx + sunSlopeX * dh) - GI_BOUNDS.minX) / dxStep;
      const sz = ((wz + sunSlopeZ * dh) - GI_BOUNDS.minZ) / dzStep;
      sample2DBilinear(canopy2D, NX, NZ, 1, sx, sz, tmp1);
      const canopyShadow = Math.exp(-tmp1[0] * 1.15);

      const grassMask = smoothstep(0.30, 0.58, getSeagrassPatchMask(wx, wz));
      // Warm sunlit coral sand in the corridor vs mossy-olive seagrass banks
      const sandR = 0.86, sandG = 0.77, sandB = 0.50;
      const turfR = 0.14, turfG = 0.26, turfB = 0.09;
      const albR = sandR + (turfR - sandR) * grassMask;
      const albG = sandG + (turfG - sandG) * grassMask;
      const albB = sandB + (turfB - sandB) * grassMask;

      // Direct sunlight + organic caustic energy hitting the seabed
      const sunE = (0.28 + 0.92 * canopyShadow) * (1.0 + (1.0 - grassMask) * 0.26 * canopyShadow);
      const idx3 = (iz * NX + ix) * 3;
      floorDirectRGB[idx3 + 0] = albR * sunE * 1.12;
      floorDirectRGB[idx3 + 1] = albG * sunE * 1.04;
      floorDirectRGB[idx3 + 2] = albB * sunE * 0.86;
    }
  }

  // 2. Multi-scale Gaussian radiosity bounce maps (near-bed crisp bounce + high-water wide bounce)
  const floorBounceNear = blur2D(floorDirectRGB, NX, NZ, 3, 2);
  const floorBounceWide = blur2D(floorDirectRGB, NX, NZ, 3, 5);

  // 3. Populate 3D Baked GI Volumes (48 x 12 x 56 RGBA8)
  const totalVoxels = NX * NY * NZ;
  const topData = new Uint8Array(totalVoxels * 4);
  const botData = new Uint8Array(totalVoxels * 4);

  const sigR = BEER_LAMBERT_SIGMA.x;
  const sigG = BEER_LAMBERT_SIGMA.y;
  const sigB = BEER_LAMBERT_SIGMA.z;
  const cMid = [0], cHigh = [0];

  for (let iz = 0; iz < NZ; iz++) {
    const wz = GI_BOUNDS.minZ + iz * dzStep;
    for (let iy = 0; iy < NY; iy++) {
      const wy = GI_BOUNDS.minY + iy * dyStep;
      const depthFromSurf = Math.max(0.0, SURFACE_Y - wy);
      // Depth-attenuated Caribbean turquoise-aqua overhead sky irradiance
      const skyAttR = Math.exp(-sigR * depthFromSurf * 0.72);
      const skyAttG = Math.exp(-sigG * depthFromSurf * 0.72);
      const skyAttB = Math.exp(-sigB * depthFromSurf * 0.72);

      for (let ix = 0; ix < NX; ix++) {
        const wx = GI_BOUNDS.minX + ix * dxStep;
        const cell2D = iz * NX + ix;
        const by = bedY2D[cell2D];
        const hAboveBed = Math.max(0.0, wy - by);
        const cSoft = canopySoft2D[cell2D];
        const cLocal = canopy2D[cell2D];

        // A. Directional Sun Transmittance along SUN_DIRECTION through kelp canopy & mid-columns
        const dhHigh = Math.max(0.0, 10.6 - wy);
        const dhMid  = Math.max(0.0, 6.2 - wy);
        let occSum = 0.0;
        if (dhHigh > 0.1) {
          const sxH = ((wx + sunSlopeX * dhHigh) - GI_BOUNDS.minX) / dxStep;
          const szH = ((wz + sunSlopeZ * dhHigh) - GI_BOUNDS.minZ) / dzStep;
          sample2DBilinear(canopy2D, NX, NZ, 1, sxH, szH, cHigh);
          occSum += cHigh[0] * 0.78;
        }
        if (dhMid > 0.1) {
          const sxM = ((wx + sunSlopeX * dhMid) - GI_BOUNDS.minX) / dxStep;
          const szM = ((wz + sunSlopeZ * dhMid) - GI_BOUNDS.minZ) / dzStep;
          sample2DBilinear(canopySoft2D, NX, NZ, 1, sxM, szM, cMid);
          occSum += cMid[0] * 0.52;
        }
        let sunTrans = Math.exp(-occSum * 0.92);

        // B. 3D Boulder Volumetric AO & Directional Boulder Shadowing
        let boulderAO = 1.0;
        if (hAboveBed < 3.6) {
          for (let b = 0; b < boulderBoxes.length; b++) {
            const bb = boulderBoxes[b];
            const ddx = wx - bb.x;
            const ddz = wz - bb.z;
            if (Math.abs(ddx) > bb.rMax || Math.abs(ddz) > bb.rMax) continue;
            const ddy = wy - bb.y;
            const ellDist = Math.sqrt(
              (ddx * ddx) / (bb.rx * bb.rx) +
              (ddy * ddy) / (bb.ry * bb.ry) +
              (ddz * ddz) / (bb.rz * bb.rz)
            );
            // Soft cavity AO around and underneath boulders
            if (ellDist < 2.2) {
              const aoDrop = (1.0 - smoothstep(0.85, 2.2, ellDist)) * 0.58;
              boulderAO *= (1.0 - aoDrop);
            }
            // Directional boulder sun shadow
            if (wy < bb.y + bb.ry * 1.1 && ellDist < 2.5) {
              const tRay = Math.max(0.0, (bb.y - wy) / Math.max(0.25, SUN_DIRECTION.y));
              const rx = wx + SUN_DIRECTION.x * tRay - bb.x;
              const rz = wz + SUN_DIRECTION.z * tRay - bb.z;
              const shD = Math.sqrt((rx * rx) / (bb.rx * bb.rx) + (rz * rz) / (bb.rz * bb.rz));
              if (shD < 1.35) {
                sunTrans *= (0.42 + 0.58 * smoothstep(0.65, 1.35, shD));
              }
            }
          }
        }

        // C. Volumetric Ambient Occlusion (boulders + dense kelp base/columns + seabed crease)
        const kelpAO = 1.0 - clamp(cLocal * 0.24, 0.0, 0.34) * smoothstep(7.5, 0.4, hAboveBed);
        const bedCreaseAO = 0.90 + 0.10 * smoothstep(0.0, 0.75, hAboveBed);
        const giAO = clamp(boulderAO * kelpAO * bedCreaseAO, 0.36, 1.0);

        // D. Overhead Baked GI: Balanced Caribbean Turquoise Sky + Subtle Golden Kelp Canopy Bleed
        const skyVis = Math.exp(-cSoft * 0.68 * smoothstep(11.8, 2.5, wy));
        // Clean Caribbean azure-turquoise refracted skylight (calibrated so sand & kelp keep warm sun contrast!)
        const skyR = 0.10 * skyAttR * (0.30 + 0.70 * skyVis);
        const skyG = 0.32 * skyAttG * (0.32 + 0.68 * skyVis);
        const skyB = 0.42 * skyAttB * (0.34 + 0.66 * skyVis);

        // Subtle warm golden-amber Macrocystis kelp canopy multi-scatter color bleed inside groves
        const canopyMask = clamp(cSoft * 0.85, 0.0, 1.0) * smoothstep(0.15, 3.2, hAboveBed + 0.8);
        const heightLight = 0.48 + 0.52 * smoothstep(0.5, 10.5, wy);
        const bleedR = 0.26 * canopyMask * heightLight;
        const bleedG = 0.20 * canopyMask * heightLight;
        const bleedB = 0.05 * canopyMask * heightLight;

        const topR = skyR + bleedR;
        const topG = skyG + bleedG;
        const topB = skyB + bleedB;

        // E. Upward Floor Bounce GI: Warm Sunlit Coral Sand Corridor + Mossy Seagrass Radiosity
        const idx3 = cell2D * 3;
        const hBlend = smoothstep(0.4, 5.2, hAboveBed);
        const flR = floorBounceNear[idx3 + 0] * (1.0 - hBlend) + floorBounceWide[idx3 + 0] * hBlend;
        const flG = floorBounceNear[idx3 + 1] * (1.0 - hBlend) + floorBounceWide[idx3 + 1] * hBlend;
        const flB = floorBounceNear[idx3 + 2] * (1.0 - hBlend) + floorBounceWide[idx3 + 2] * hBlend;

        const bounceFalloff = Math.exp(-hAboveBed * 0.22);
        // Deep Caribbean sapphire-teal upwelling fill blended with warm coral-sand bounce
        const botR = 0.024 + flR * 0.56 * bounceFalloff + bleedR * 0.24;
        const botG = 0.088 + flG * 0.50 * bounceFalloff + bleedG * 0.24;
        const botB = 0.128 + flB * 0.38 * bounceFalloff + bleedB * 0.20;

        // Pack into 3D texture (z-major: index = iz * (NX * NY) + iy * NX + ix)
        const vIdx = (iz * (NX * NY) + iy * NX + ix) * 4;
        topData[vIdx + 0] = Math.round(clamp(topR * 0.5, 0.0, 1.0) * 255);
        topData[vIdx + 1] = Math.round(clamp(topG * 0.5, 0.0, 1.0) * 255);
        topData[vIdx + 2] = Math.round(clamp(topB * 0.5, 0.0, 1.0) * 255);
        topData[vIdx + 3] = Math.round(clamp(giAO, 0.0, 1.0) * 255);

        botData[vIdx + 0] = Math.round(clamp(botR * 0.5, 0.0, 1.0) * 255);
        botData[vIdx + 1] = Math.round(clamp(botG * 0.5, 0.0, 1.0) * 255);
        botData[vIdx + 2] = Math.round(clamp(botB * 0.5, 0.0, 1.0) * 255);
        botData[vIdx + 3] = Math.round(clamp(sunTrans, 0.16, 1.0) * 255);
      }
    }
  }

  const texTop = new THREE.Data3DTexture(topData, NX, NY, NZ);
  texTop.format = THREE.RGBAFormat;
  texTop.type = THREE.UnsignedByteType;
  texTop.minFilter = THREE.LinearFilter;
  texTop.magFilter = THREE.LinearFilter;
  texTop.wrapS = THREE.ClampToEdgeWrapping;
  texTop.wrapT = THREE.ClampToEdgeWrapping;
  texTop.wrapR = THREE.ClampToEdgeWrapping;
  texTop.unpackAlignment = 1;
  texTop.needsUpdate = true;

  const texBot = new THREE.Data3DTexture(botData, NX, NY, NZ);
  texBot.format = THREE.RGBAFormat;
  texBot.type = THREE.UnsignedByteType;
  texBot.minFilter = THREE.LinearFilter;
  texBot.magFilter = THREE.LinearFilter;
  texBot.wrapS = THREE.ClampToEdgeWrapping;
  texBot.wrapT = THREE.ClampToEdgeWrapping;
  texBot.wrapR = THREE.ClampToEdgeWrapping;
  texBot.unpackAlignment = 1;
  texBot.needsUpdate = true;

  // Bind directly into shared KELP_UNIFORMS so every underwater shader receives live Baked GI!
  KELP_UNIFORMS.tGiTop.value = texTop;
  KELP_UNIFORMS.tGiBot.value = texBot;

  const bakeMs = +(performance.now() - t0).toFixed(2);
  return { texTop, texBot, bakeMs, voxels: totalVoxels, vramKB: Math.round((totalVoxels * 8) / 1024) };
}
