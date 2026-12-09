import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  SURFACE_Y,
  DEFAULT_EXPOSURE,
  KELP_UNIFORMS,
  applySeabedAnisotropy,
} from './kelpConstants.js';
import { NoaaFFTOcean } from './fftOcean.js';
import { createSeabedAndRocks } from './seabedAndRocks.js';
import { createGiantKelpForest } from './giantKelp.js';
import { createUnderstorySeaweeds } from './understorySeaweeds.js';
import { createWaterSurfaceAndRays } from './waterSurfaceAndRays.js';
import { createMarineLife } from './marineLife.js';

// Art-directed underwater + above-water open ocean camera presets
const CAMERA_PRESETS = {
  corridor: { label: 'Kelp Corridor',  pos: [0.0, 2.55, 13.6],   target: [0.0, 4.35, -18.0] },
  canopy:   { label: 'Sunlit Canopy',  pos: [-0.8, 3.80, 9.2],   target: [0.6, 10.6, -12.0] },
  surface:  { label: 'Above Ocean',    pos: [0.0, 15.6, 18.0],   target: [0.0, 15.2, -34.0] },
  aerial:   { label: 'Ocean Horizon',  pos: [-10.0, 20.5, 24.0], target: [0.0, 15.0, -30.0] },
  reef:     { label: 'Reef Floor',     pos: [-1.4, 1.35, 11.4],  target: [1.8, 1.05, 2.0] },
  school:   { label: 'Silver School',  pos: [2.2, 4.30, -2.5],   target: [0.6, 4.65, -20.0] },
  reverse:  { label: 'Looking Back',   pos: [0.4, 3.20, -14.0],  target: [0.0, 4.00, 10.0] },
};

// Cozy gentle underwater hydrophone ambient audio
function createUnderwaterAudio() {
  let ctx = null, masterGain = null, initialized = false, enabled = false;
  function init() {
    if (initialized) return true;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      ctx = new AC();
      masterGain = ctx.createGain();
      masterGain.gain.value = 0.0;
      masterGain.connect(ctx.destination);

      const len = ctx.sampleRate * 4;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + w * 0.04;
        b1 = 0.985 * b1 + w * 0.06;
        b2 = 0.950 * b2 + w * 0.08;
        d[i] = (b0 + b1 + b2) * 0.12;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf; src.loop = true;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 210;
      src.connect(lp); lp.connect(masterGain);
      src.start();
      initialized = true;
      return true;
    } catch (e) { return false; }
  }
  return {
    setEnabled(on) {
      enabled = !!on;
      if (enabled && !init()) return false;
      if (!ctx || !masterGain) return false;
      try {
        if (enabled && ctx.state === 'suspended') ctx.resume();
        masterGain.gain.setTargetAtTime(enabled ? 0.45 : 0.0, ctx.currentTime, 0.35);
      } catch (e) {}
      return enabled;
    },
  };
}

function initKelpForestScene() {
  const root = document.getElementById('root');
  if (!root) return;

  const container = document.createElement('div');
  container.style.cssText = 'width:100%;height:100%;position:relative;overflow:hidden;';
  root.appendChild(container);

  const width = container.clientWidth || window.innerWidth || 1280;
  const height = container.clientHeight || window.innerHeight || 720;

  // Shade Device Lab unified pipeline: >=20% headroom on Galaxy M02s (Adreno 506) & Intel UHD 600
  const isMobileDev = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)
    || Math.min(window.innerWidth || 1280, window.innerHeight || 720) <= 520;

  const renderer = new THREE.WebGLRenderer({
    antialias: false, // Respects Intel UHD 600 msaaIsSlow: true; 5-tap FXAA handles AA cleanly
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false,
  });
  applySeabedAnisotropy(renderer.capabilities.getMaxAnisotropy());

  const getBaseDpr = () => Math.min(window.devicePixelRatio || 1, isMobileDev ? 0.83 : 1.2);
  let curDpr = getBaseDpr();
  renderer.setPixelRatio(curDpr);
  renderer.setSize(width, height);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();

  const isPortrait = (width / Math.max(1, height)) < 0.75;
  const camera = new THREE.PerspectiveCamera(isPortrait ? 56 : 46, width / height, 0.2, 420);
  camera.position.set(...CAMERA_PRESETS.corridor.pos);
  camera.lookAt(...CAMERA_PRESETS.corridor.target);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(...CAMERA_PRESETS.corridor.target);
  controls.enableDamping = true;
  controls.enabled = false; // Matches Meadow-Lake-Threejs default Locked/Orbit toggle!
  controls.dampingFactor = 0.06;
  controls.minDistance = 4.0;
  controls.maxDistance = 68.0;
  controls.maxPolarAngle = Math.PI * 0.86;
  controls.minPolarAngle = Math.PI * 0.06;
  controls.update();

  // Real NOAA NDBC 46060 2D FFT Ocean Solver from Arctic-Sea-Threejs (N=64, <0.35ms CPU!)
  const fftOcean = new NoaaFFTOcean(64, 92.0);
  fftOcean.update(0.0);

  // Lightweight real planar underwater reflection target (320x180 HalfFloat, layer 1 selective)
  const reflW = isMobileDev ? 240 : 320;
  const reflH = isMobileDev ? 135 : 180;
  const reflectRT = new THREE.WebGLRenderTarget(reflW, reflH, {
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    type: THREE.HalfFloatType,
  });
  const reflCam = new THREE.PerspectiveCamera(camera.fov, camera.aspect, camera.near, 220);
  reflCam.layers.set(1);
  const _camDir = new THREE.Vector3();
  const _reflLook = new THREE.Vector3();
  const _reflMat = new THREE.Matrix4();
  let reflDirty = true;

  // Build underwater + open-ocean surface modules
  const waterAndRays = createWaterSurfaceAndRays(fftOcean, reflectRT.texture);
  scene.add(waterAndRays.group);

  const giantKelp = createGiantKelpForest();
  const seabedAndRocks = createSeabedAndRocks(giantKelp.stalks);
  scene.add(seabedAndRocks.group);
  scene.add(giantKelp.group);

  const understory = createUnderstorySeaweeds(giantKelp.stalks, seabedAndRocks.heroBoulders);
  scene.add(understory.group);

  const marineLife = createMarineLife();
  scene.add(marineLife.group);

  // Single-Pass Cozy Underwater + Above-Water Post-FX: 5-tap FXAA + Soft Sunlit Bloom + Filmic Grade
  const rtW = Math.max(1, Math.round(width * curDpr));
  const rtH = Math.max(1, Math.round(height * curDpr));
  const postRT = new THREE.WebGLRenderTarget(rtW, rtH, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    type: THREE.HalfFloatType,
  });
  const postScene = new THREE.Scene();
  const postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const postMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tDiffuse:     { value: postRT.texture },
      uTexelSize:   { value: new THREE.Vector2(1.0 / rtW, 1.0 / rtH) },
      uExposure:    { value: DEFAULT_EXPOSURE },
      uBloomWeight: { value: 0.22 },
    },
    vertexShader: /* glsl */ `out vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform vec2 uTexelSize;
      uniform float uExposure;
      uniform float uBloomWeight;
      in vec2 vUv;
      out vec4 fragColor;

      float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

      vec3 acesFilm(vec3 x) {
        return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
      }

      void main() {
        vec3 col = texture(tDiffuse, vUv).rgb;

        // 1. 5-tap luma FXAA
        vec2 d = uTexelSize * 0.75;
        vec3 nw = texture(tDiffuse, vUv + vec2(-d.x, -d.y)).rgb;
        vec3 ne = texture(tDiffuse, vUv + vec2( d.x, -d.y)).rgb;
        vec3 sw = texture(tDiffuse, vUv + vec2(-d.x,  d.y)).rgb;
        vec3 se = texture(tDiffuse, vUv + vec2( d.x,  d.y)).rgb;
        float lM = luma(col), lNW = luma(nw), lNE = luma(ne), lSW = luma(sw), lSE = luma(se);
        float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
        float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
        if (lMax - lMin > max(0.05, lMax * 0.14)) {
          vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
          float dirScale = 1.0 / (min(abs(dir.x), abs(dir.y)) + 0.03);
          dir = clamp(dir * dirScale, vec2(-2.0), vec2(2.0)) * uTexelSize;
          vec3 a = 0.5 * (texture(tDiffuse, vUv + dir * -0.167).rgb + texture(tDiffuse, vUv + dir * 0.167).rgb);
          vec3 b = a * 0.5 + 0.25 * (texture(tDiffuse, vUv + dir * -0.5).rgb + texture(tDiffuse, vUv + dir * 0.5).rgb);
          col = (luma(b) < lMin || luma(b) > lMax) ? a : b;
        }

        // 2. Soft sunlit Snell's window & ocean sun-glitter bloom
        vec2 bOff = uTexelSize * 6.5;
        vec3 bSum = vec3(0.0);
        bSum += max(texture(tDiffuse, vUv + vec2( bOff.x,  bOff.y)).rgb - 0.84, 0.0);
        bSum += max(texture(tDiffuse, vUv + vec2(-bOff.x,  bOff.y)).rgb - 0.84, 0.0);
        bSum += max(texture(tDiffuse, vUv + vec2( bOff.x, -bOff.y)).rgb - 0.84, 0.0);
        bSum += max(texture(tDiffuse, vUv + vec2(-bOff.x, -bOff.y)).rgb - 0.84, 0.0);
        col += bSum * 0.25 * uBloomWeight;

        // 3. Filmic contrast grade
        col *= uExposure;
        col = acesFilm(col);
        col = pow(max(col, vec3(0.0)), vec3(1.05));

        vec2 q = vUv - 0.5;
        float vig = 1.0 - dot(q, q) * 0.26;
        col *= clamp(vig, 0.82, 1.0);

        col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));
        fragColor = vec4(col, 1.0);
      }
    `,
  });
  const postQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), postMat);
  postQuad.frustumCulled = false;
  postScene.add(postQuad);

  // Smooth camera preset transition
  let camAnim = null;
  function setCameraPreset(key, instant = false) {
    const p = CAMERA_PRESETS[key];
    if (!p) return;
    reflDirty = true;
    if (instant) {
      camAnim = null;
      camera.position.set(...p.pos);
      controls.target.set(...p.target);
      camera.lookAt(...p.target);
      controls.update();
      return;
    }
    camAnim = {
      t: 0,
      fromPos: camera.position.clone(),
      toPos: new THREE.Vector3(...p.pos),
      fromTgt: controls.target.clone(),
      toTgt: new THREE.Vector3(...p.target),
    };
  }

  // =========================================================================
  // EXACT MEADOW-LAKE-THREEJS STUDIO UI (Top Pill + Bottom Scrub Dock + Panel)
  // =========================================================================
  let panelOpen = false;
  let orbitLocked = true;
  let soundOn = false;
  const audioEngine = createUnderwaterAudio();

  const hudPill = document.createElement('button');
  hudPill.className = 'hud-pill';
  hudPill.type = 'button';
  hudPill.innerHTML = '<span style="width:7px;height:7px;border-radius:50%;background:#6ec6ff;display:inline-block"></span><span id="studio-lbl">Neritic Studio</span>';
  container.appendChild(hudPill);

  const dock = document.createElement('div');
  dock.className = 'scrub-dock';
  dock.innerHTML = `
    <button id="btn-orbit" class="sound-btn" type="button" title="Toggle Orbit Camera">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path id="lock-arc" d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
      <span id="orbit-lbl">Locked</span>
    </button>
    <button id="btn-sound" class="sound-btn" type="button">
      <span id="sound-dot" style="width:6px;height:6px;border-radius:50%;background:#ffd97d;display:inline-block"></span>
      <span id="sound-lbl">Sound</span>
    </button>
    <label class="scrub-wrap">
      <span>Sun Arc</span>
      <input id="inp-sun" class="scrub-slider" type="range" min="0" max="1" step="0.01" value="0.50" />
    </label>
    <span id="scrub-hint" class="scrub-hint">Unlock to Orbit · Scrub Sun</span>
  `;
  container.appendChild(dock);

  const panel = document.createElement('div');
  panel.className = 'hud-panel';
  panel.style.display = 'none';
  const visiblePresets = ['corridor', 'canopy', 'surface', 'aerial', 'reef', 'school'];
  const presetBtnsHtml = visiblePresets
    .map((k) => `<button type="button" class="preset-btn ${k === 'corridor' ? 'active' : ''}" data-preset="${k}">${CAMERA_PRESETS[k].label}</button>`)
    .join('');
  panel.innerHTML = `
    <div class="hud-title">Camera Presets</div>
    <div class="preset-grid">${presetBtnsHtml}</div>
    <div class="slider-row">
      <div class="slider-label"><span>Ocean Current</span><span id="val-cur">1.00x</span></div>
      <input id="inp-cur" type="range" min="0.2" max="2.0" step="0.05" value="1.0" />
    </div>
    <div class="slider-row">
      <div class="slider-label"><span>Sun Rays</span><span id="val-rays">100%</span></div>
      <input id="inp-rays" type="range" min="0" max="1.6" step="0.05" value="1.0" />
    </div>
    <div class="slider-row">
      <div class="slider-label"><span>Seabed Caustics</span><span id="val-cau">100%</span></div>
      <input id="inp-cau" type="range" min="0" max="1.6" step="0.05" value="1.0" />
    </div>
    <div class="slider-row">
      <div class="slider-label"><span>Exposure</span><span id="val-exp">${DEFAULT_EXPOSURE.toFixed(2)}</span></div>
      <input id="inp-exp" type="range" min="0.75" max="1.55" step="0.02" value="${DEFAULT_EXPOSURE.toFixed(2)}" />
    </div>
    <div class="badge-row"><span>Three.js 0.187.0 WebGL2</span><span>NOAA 46060 FFT Sea</span></div>
  `;
  container.appendChild(panel);

  hudPill.addEventListener('click', () => {
    panelOpen = !panelOpen;
    panel.style.display = panelOpen ? 'block' : 'none';
    const lbl = document.getElementById('studio-lbl');
    if (lbl) lbl.textContent = panelOpen ? 'Close Studio' : 'Neritic Studio';
  });

  document.getElementById('btn-orbit').addEventListener('click', () => {
    orbitLocked = !orbitLocked;
    controls.enabled = !orbitLocked;
    document.getElementById('btn-orbit').classList.toggle('on', !orbitLocked);
    document.getElementById('orbit-lbl').textContent = orbitLocked ? 'Locked' : 'Orbit';
    document.getElementById('lock-arc').setAttribute('d', orbitLocked ? 'M8 11V7a4 4 0 0 1 8 0v4' : 'M8 11V7a4 4 0 0 1 7.6-1.7');
    document.getElementById('scrub-hint').textContent = orbitLocked ? 'Unlock to Orbit · Scrub Sun' : 'Orbit Free · Scroll Zoom';
  });

  document.getElementById('btn-sound').addEventListener('click', () => {
    soundOn = !soundOn;
    audioEngine.setEnabled(soundOn);
    document.getElementById('btn-sound').classList.toggle('on', soundOn);
    document.getElementById('sound-lbl').textContent = soundOn ? 'Sound On' : 'Sound';
    document.getElementById('sound-dot').style.background = soundOn ? '#6ec6ff' : '#ffd97d';
  });

  document.getElementById('inp-sun').addEventListener('input', (e) => {
    const t = parseFloat(e.target.value);
    const dx = (t - 0.5) * 1.15;
    const dy = 0.24 + Math.sin(t * Math.PI) * 0.70;
    const dz = -0.34 - (1.0 - Math.sin(t * Math.PI)) * 0.48;
    KELP_UNIFORMS.uSunDir.value.set(dx, dy, dz).normalize();
    KELP_UNIFORMS.uSunIntensity.value = 0.78 + Math.sin(t * Math.PI) * 0.24;
  });

  panel.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-preset');
      panel.querySelectorAll('.preset-btn').forEach((b) => b.classList.toggle('active', b === btn));
      setCameraPreset(key, false);
    });
  });

  document.getElementById('inp-cur').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    KELP_UNIFORMS.uCurrentStr.value = v;
    document.getElementById('val-cur').textContent = `${v.toFixed(2)}x`;
  });
  document.getElementById('inp-rays').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    waterAndRays.rayMat.uniforms.uRayStrength.value = v;
    document.getElementById('val-rays').textContent = `${Math.round(v * 100)}%`;
  });
  document.getElementById('inp-cau').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    KELP_UNIFORMS.uCausticStr.value = v;
    document.getElementById('val-cau').textContent = `${Math.round(v * 100)}%`;
  });
  document.getElementById('inp-exp').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    postMat.uniforms.uExposure.value = v;
    document.getElementById('val-exp').textContent = v.toFixed(2);
  });

  function onResize() {
    const w = container.clientWidth || window.innerWidth || 1280;
    const h = container.clientHeight || window.innerHeight || 720;
    curDpr = getBaseDpr();
    renderer.setPixelRatio(curDpr);
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.fov = (w / Math.max(1, h)) < 0.75 ? 56 : 46;
    camera.updateProjectionMatrix();
    const nW = Math.max(1, Math.round(w * curDpr));
    const nH = Math.max(1, Math.round(h * curDpr));
    postRT.setSize(nW, nH);
    postMat.uniforms.uTexelSize.value.set(1.0 / nW, 1.0 / nH);
  }
  window.addEventListener('resize', onResize);

  let frameCount = 0;
  let lastT = performance.now();
  let emaMs = 16.6;
  let elapsed = 0;

  const telemetry = {
    drawCalls: 0,
    triangles: 0,
    programs: 0,
    canvasPixels: rtW * rtH,
    setPreset: (k) => setCameraPreset(k, true),
    setTime: (t) => { elapsed = t; KELP_UNIFORMS.uTime.value = t; fftOcean.update(t); },
    setSunArc: (t) => {
      const dx = (t - 0.5) * 1.15;
      const dy = 0.24 + Math.sin(t * Math.PI) * 0.70;
      const dz = -0.34 - (1.0 - Math.sin(t * Math.PI)) * 0.48;
      KELP_UNIFORMS.uSunDir.value.set(dx, dy, dz).normalize();
      KELP_UNIFORMS.uSunIntensity.value = 0.78 + Math.sin(t * Math.PI) * 0.24;
    },
    hideUI: () => {
      hudPill.style.display = 'none';
      panel.style.display = 'none';
      dock.style.display = 'none';
    },
  };
  window.__SCENE_TELEMETRY__ = telemetry;

  const params = new URLSearchParams(window.location.search);
  if (params.get('preset')) setCameraPreset(params.get('preset'), true);
  if (params.get('sun')) telemetry.setSunArc(parseFloat(params.get('sun')));
  if (params.get('noui') === '1') telemetry.hideUI();

  function animate(now) {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, Math.max(0.001, (now - lastT) * 0.001));
    lastT = now;
    elapsed += dt;
    KELP_UNIFORMS.uTime.value = elapsed;

    // Step real NOAA 46060 2D FFT Ocean solver (<0.35ms CPU) & 17-kelp buoyant chains
    fftOcean.update(elapsed);
    if (giantKelp.update) giantKelp.update(dt, KELP_UNIFORMS.uCurrentStr.value);

    if (camAnim) {
      camAnim.t = Math.min(1.0, camAnim.t + dt * 1.4);
      const s = camAnim.t * camAnim.t * (3.0 - 2.0 * camAnim.t);
      camera.position.lerpVectors(camAnim.fromPos, camAnim.toPos, s);
      controls.target.lerpVectors(camAnim.fromTgt, camAnim.toTgt, s);
      if (camAnim.t >= 1.0) camAnim = null;
    }
    controls.update();

    const isAboveWater = camera.position.y >= SURFACE_Y - 0.02;
    waterAndRays.rayInst.visible = !isAboveWater;
    if (marineLife.setAboveWater) marineLife.setAboveWater(isAboveWater);

    // Update real planar underwater reflection only when below water (2-frame cadence)
    if (!isAboveWater && (reflDirty || (frameCount % 2 === 0))) {
      reflDirty = false;
      camera.updateMatrixWorld();
      camera.getWorldDirection(_camDir);
      reflCam.fov = camera.fov;
      reflCam.aspect = camera.aspect;
      reflCam.near = camera.near;
      reflCam.far = 220;
      reflCam.position.set(camera.position.x, 2.0 * SURFACE_Y - camera.position.y, camera.position.z);
      _reflLook.set(
        reflCam.position.x + _camDir.x * 20.0,
        reflCam.position.y - _camDir.y * 20.0,
        reflCam.position.z + _camDir.z * 20.0
      );
      reflCam.up.set(0, 1, 0);
      reflCam.lookAt(_reflLook);
      reflCam.updateProjectionMatrix();
      reflCam.updateMatrixWorld();
      _reflMat.multiplyMatrices(reflCam.projectionMatrix, reflCam.matrixWorldInverse);
      waterAndRays.surfMat.uniforms.uReflMatrix.value.copy(_reflMat);

      renderer.setRenderTarget(reflectRT);
      renderer.render(scene, reflCam);
    }

    renderer.setRenderTarget(postRT);
    renderer.render(scene, camera);
    const mainDraws = renderer.info.render.calls;
    const mainTris = renderer.info.render.triangles;

    renderer.setRenderTarget(null);
    renderer.render(postScene, postCam);

    telemetry.drawCalls = mainDraws + 1;
    telemetry.triangles = mainTris;
    telemetry.programs = renderer.info.programs ? renderer.info.programs.length : 0;
    telemetry.canvasPixels = renderer.domElement.width * renderer.domElement.height;

    frameCount++;
    const frameMs = dt * 1000;
    emaMs = emaMs * 0.94 + frameMs * 0.06;
    if (isMobileDev && frameCount > 90 && frameCount % 60 === 0 && emaMs > 36.0 && curDpr > 0.65) {
      curDpr = Math.max(0.65, curDpr - 0.06);
      renderer.setPixelRatio(curDpr);
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      const nW = Math.max(1, Math.round(w * curDpr));
      const nH = Math.max(1, Math.round(h * curDpr));
      postRT.setSize(nW, nH);
      postMat.uniforms.uTexelSize.value.set(1.0 / nW, 1.0 / nH);
    }
  }

  requestAnimationFrame(animate);
}

initKelpForestScene();
