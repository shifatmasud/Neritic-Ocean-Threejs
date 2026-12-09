import * as THREE from 'three';
import { createRng } from './kelpConstants.js';

// =========================================================================
// PROCEDURAL BOTANICAL TEXTURE ATLASES — V6 RICH GOLDEN-OCHRE & NATURAL OLIVE
// 1. Rich warm golden-ochre / amber-olive Macrocystis kelp blade (deeply ruffled!)
// 2. Lush rose/magenta/burgundy leafy marine macroalgae for foreground corners
// 3. Natural desaturated coastal olive-green fine feathery eelgrass (NO Kelly green!)
// 4. Slender curling translucent dark plum-purple seaweed ribbon
// =========================================================================

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function toTexture(canvas, isColor = true) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// 1. RICH GOLDEN-OCHRE CORRUGATED RUFFLED MACROCYSTIS KELP BLADE (256x512)
function buildKelpBladeTexture() {
  const w = 256, h = 512;
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  const cx = w * 0.5;
  const steps = 140;
  const leftPts = [], rightPts = [];

  for (let i = 0; i <= steps; i++) {
    const v = i / steps;
    const y = h * (1.0 - v);
    const leafEnv = Math.sin(Math.pow(v, 0.58) * Math.PI) * (1.0 - 0.12 * v);
    const petioleEnv = 0.13 * Math.max(0.0, 1.0 - v * 3.5);
    const baseEnv = Math.max(leafEnv, petioleEnv);
    const leftRuf = 1.0 + 0.18 * Math.sin(v * 22.0 + 0.4) + 0.07 * Math.sin(v * 48.0);
    const rightRuf = 1.0 + 0.18 * Math.sin(v * 20.5 + 2.2) + 0.07 * Math.sin(v * 44.0);
    const halfWL = (w * 0.36) * baseEnv * leftRuf;
    const halfWR = (w * 0.36) * baseEnv * rightRuf;
    const sway = Math.sin(v * Math.PI * 1.7) * 14.0;
    leftPts.push([cx - halfWL + sway, y]);
    rightPts.push([cx + halfWR + sway, y]);
  }

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(leftPts[0][0], leftPts[0][1]);
  for (let i = 1; i <= steps; i++) ctx.lineTo(leftPts[i][0], leftPts[i][1]);
  for (let i = steps; i >= 0; i--) ctx.lineTo(rightPts[i][0], rightPts[i][1]);
  ctx.closePath();
  ctx.clip();

  // Rich warm golden-ochre / amber-brown Macrocystis pigmentation (NO pale beige-green!)
  const grad = ctx.createLinearGradient(0, h, 0, 0);
  grad.addColorStop(0.0, '#4a3f0c');
  grad.addColorStop(0.25, '#7c6814');
  grad.addColorStop(0.68, '#b09420');
  grad.addColorStop(1.0, '#d4b630');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Deeply corrugated bullate wrinkles
  for (let i = 0; i < 76; i++) {
    const y = (i / 76) * h;
    ctx.strokeStyle = i % 2 === 0 ? 'rgba(38, 32, 4, 0.40)' : 'rgba(248, 220, 74, 0.28)';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(w * 0.30, y - 8, w * 0.70, y + 8, w, y);
    ctx.stroke();
  }

  const midGrad = ctx.createLinearGradient(cx - 9, 0, cx + 9, 0);
  midGrad.addColorStop(0, 'rgba(34, 28, 4, 0)');
  midGrad.addColorStop(0.5, 'rgba(34, 28, 4, 0.32)');
  midGrad.addColorStop(1, 'rgba(34, 28, 4, 0)');
  ctx.fillStyle = midGrad;
  ctx.fillRect(cx - 9, 0, 18, h);

  ctx.strokeStyle = 'rgba(248, 224, 86, 0.52)';
  ctx.lineWidth = 4.2;
  ctx.beginPath();
  ctx.moveTo(leftPts[0][0], leftPts[0][1]);
  for (let i = 1; i <= steps; i++) ctx.lineTo(leftPts[i][0], leftPts[i][1]);
  for (let i = steps; i >= 0; i--) ctx.lineTo(rightPts[i][0], rightPts[i][1]);
  ctx.stroke();

  ctx.restore();
  return toTexture(c, true);
}

// 2. LUSH MAGENTA / CRIMSON / ROSE LEAFY ALGAE (512x512)
function buildRedAlgaeTexture() {
  const w = 512, h = 512;
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  const rng = createRng(90421);

  function drawBranch(x, y, ang, len, width, depth) {
    if (depth <= 0 || len < 10) return;
    const ex = x + Math.sin(ang) * len;
    const ey = y - Math.cos(ang) * len;
    const mx = (x + ex) * 0.5 + Math.cos(ang) * (rng() - 0.5) * len * 0.30;
    const my = (y + ey) * 0.5 + Math.sin(ang) * (rng() - 0.5) * len * 0.30;

    ctx.strokeStyle = depth > 2 ? '#340b1c' : '#581632';
    ctx.lineWidth = Math.max(1.6, width * 0.26);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(mx, my, ex, ey);
    ctx.stroke();

    const leafCount = depth === 1 ? 6 : 3;
    for (let i = 1; i <= leafCount; i++) {
      const t = i / (leafCount + 0.15);
      const lx = (1 - t) * (1 - t) * x + 2 * (1 - t) * t * mx + t * t * ex;
      const ly = (1 - t) * (1 - t) * y + 2 * (1 - t) * t * my + t * t * ey;
      const side = (i % 2 === 0 ? 1 : -1);
      const lAng = ang + side * (0.48 + rng() * 0.58);
      const lLen = width * (1.28 + rng() * 0.82);
      const lWid = lLen * (0.48 + rng() * 0.22);

      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(lAng);
      const g = ctx.createLinearGradient(0, 0, 0, -lLen);
      const shade = rng();
      if (shade < 0.36) {
        g.addColorStop(0, '#440e24');
        g.addColorStop(0.55, '#962852');
        g.addColorStop(1, '#ce5882');
      } else if (shade < 0.72) {
        g.addColorStop(0, '#360e2a');
        g.addColorStop(0.55, '#802660');
        g.addColorStop(1, '#b85094');
      } else {
        g.addColorStop(0, '#4c121e');
        g.addColorStop(0.55, '#a43040');
        g.addColorStop(1, '#d6626e');
      }
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(-lWid, -lLen * 0.32, -lWid * 0.88, -lLen * 0.90, 0, -lLen);
      ctx.bezierCurveTo(lWid * 0.88, -lLen * 0.90, lWid, -lLen * 0.32, 0, 0);
      ctx.fill();
      ctx.restore();
    }

    const branches = depth > 2 ? 3 : 2;
    for (let b = 0; b < branches; b++) {
      const spread = (b - (branches - 1) * 0.5) * 0.68 + (rng() - 0.5) * 0.24;
      drawBranch(ex, ey, ang + spread, len * (0.65 + rng() * 0.16), width * 0.78, depth - 1);
    }
  }

  for (let s = 0; s < 5; s++) {
    const startX = w * 0.5 + (s - 2) * 32 + (rng() - 0.5) * 16;
    const baseAng = (s - 2) * 0.34 + (rng() - 0.5) * 0.14;
    drawBranch(startX, h - 8, baseAng, 120 + rng() * 34, 25 + rng() * 6, 3);
  }
  return toTexture(c, true);
}

// 3. NATURAL DESATURATED OLIVE-SAGE FINE FEATHERY SEAGRASS (NO neon Kelly green!)
function buildSeagrassTexture() {
  const w = 512, h = 512;
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  const rng = createRng(314159);

  for (let i = 0; i < 30; i++) {
    const frac = i / 29;
    const baseX = w * (0.08 + frac * 0.84) + (rng() - 0.5) * 28;
    const bladeH = h * (0.34 + Math.sin(frac * Math.PI) * 0.44 + rng() * 0.18);
    const lean = (frac - 0.5) * 215 + (rng() - 0.5) * 105;
    const midLean = lean * 0.34 + (rng() - 0.5) * 40;
    const bw = 4.5 + rng() * 6.5;

    const grad = ctx.createLinearGradient(baseX, h, baseX + lean, h - bladeH);
    const warm = rng();
    // Natural muted coastal olive-moss palette (blends organically into sunlit sand!)
    grad.addColorStop(0.0, '#182410');
    grad.addColorStop(0.32, warm > 0.5 ? '#344620' : '#2a3e1c');
    grad.addColorStop(0.72, warm > 0.5 ? '#526630' : '#44582a');
    grad.addColorStop(1.0, '#708440');

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(baseX - bw * 0.5, h);
    ctx.quadraticCurveTo(baseX + midLean - bw * 0.36, h - bladeH * 0.54, baseX + lean, h - bladeH);
    ctx.quadraticCurveTo(baseX + midLean + bw * 0.36, h - bladeH * 0.54, baseX + bw * 0.5, h);
    ctx.closePath();
    ctx.fill();
  }
  return toTexture(c, true);
}

// 4. SLENDER CURLING TRANSLUCENT DARK PLUM-PURPLE RIBBON SEAWEED (256x512)
function buildPurpleRibbonTexture() {
  const w = 256, h = 512;
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  const cx = w * 0.5;
  const steps = 120;
  const leftPts = [], rightPts = [];
  for (let i = 0; i <= steps; i++) {
    const v = i / steps;
    const y = h * (1.0 - v);
    const env = Math.sin(Math.pow(v, 0.52) * Math.PI) * (1.0 - 0.12 * v);
    const ruffle = 1.0 + 0.16 * Math.sin(v * 16.0);
    const halfW = w * 0.27 * env * ruffle;
    const sCurve = Math.sin(v * Math.PI * 1.9) * 32.0;
    leftPts.push([cx - halfW + sCurve, y]);
    rightPts.push([cx + halfW + sCurve, y]);
  }

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(leftPts[0][0], leftPts[0][1]);
  for (let i = 1; i <= steps; i++) ctx.lineTo(leftPts[i][0], leftPts[i][1]);
  for (let i = steps; i >= 0; i--) ctx.lineTo(rightPts[i][0], rightPts[i][1]);
  ctx.closePath();
  ctx.clip();

  const grad = ctx.createLinearGradient(0, h, 0, 0);
  grad.addColorStop(0.0, '#160a1c');
  grad.addColorStop(0.35, '#34163c');
  grad.addColorStop(0.75, '#52225a');
  grad.addColorStop(1.0, '#6e3274');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  const edgeGrad = ctx.createLinearGradient(cx - 64, 0, cx + 64, 0);
  edgeGrad.addColorStop(0.0, 'rgba(176, 86, 160, 0.42)');
  edgeGrad.addColorStop(0.5, 'rgba(18, 8, 24, 0.24)');
  edgeGrad.addColorStop(1.0, 'rgba(176, 86, 160, 0.42)');
  ctx.fillStyle = edgeGrad;
  ctx.fillRect(0, 0, w, h);

  ctx.restore();
  return toTexture(c, true);
}

let _cached = null;
export function getBotanicalTextures() {
  if (!_cached) {
    _cached = {
      kelpBlade: buildKelpBladeTexture(),
      redAlgae: buildRedAlgaeTexture(),
      seagrass: buildSeagrassTexture(),
      purpleRibbon: buildPurpleRibbonTexture(),
    };
  }
  return _cached;
}
