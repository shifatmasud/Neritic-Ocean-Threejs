# Neritic-Ocean-Threejs — Locked Visual & Technical Subsystems

> **DO NOT MODIFY** any locked shader block, color palette, or optical pass listed below unless the user explicitly unlocks it.

## 1. LOCKED — Water Surface & Refractive Optics (`src/waterSurfaceAndRays.js`, `src/kelpConstants.js`)
- **Status**: **LOCKED (Approved by user: "Lock water surface. It best now.")**
- **Above-Water & Backlit Waves**:
  - Radiant Caribbean turquoise-aqua shallow reef water (`#1a899e` / `#093d54` / `#4ccae0`, `BEER_LAMBERT_SIGMA = (0.095, 0.030, 0.028)`) transitioning smoothly to deep sapphire offshore swells.
  - Luminous backlit wave-face subsurface scattering (`waveSSS`) glowing where sunlight scatters through thin backlit wave faces.
  - Cohesive physical Snell-refracted, wave-distorted transparent water (`refractRT` + `copyScene` with `gl_FragDepth` + `surfScene` + 4-tap optical capillary refraction + depth-guard & horizon sky-bleed guard `downIntoWater` / `refrValid`).
  - Grazing capillary normal damping (`grazeDamp`) and translucent glassy Fresnel (`reflMix`) so the underwater kelp forest shines seamlessly through the wave surface without any opaque pasted-on look.
  - Soft coastal cumulus clouds & solar aureole in `evalCoastalDaySky`.
- **Single Unified World-Space Waterline (`src/app.js`)**:
  - Strictly ONE world-space waterline via `uInvViewProj` near-plane FFT evaluation + camera-centered ocean grid + all 5 Subsystem 11 effects active.

## 2. LOCKED — Hero Kelp, Reef & Marine Life (`src/giantKelp.js`, `src/seabedAndRocks.js`, `src/understorySeaweeds.js`, `src/marineLife.js`)
- **Status**: **LOCKED (Approved by user)**
- Corrugated *Macrocystis* blade bullations, organic serrated tapering margins, warm golden-amber backlit subsurface scattering with soft satin speculars (zero metallic glare), and sleek olive-bronze teardrop pneumatocysts (`src/giantKelp.js`).
- Encrusting pink coralline reef boulders & natural caustics (`src/seabedAndRocks.js`), current-draped seagrass (`src/understorySeaweeds.js`), shaded sardine baitballs, and soft bokeh marine snow (`src/marineLife.js`).

## 3. LOCKED — Performance & Stability Contract
- **Shade Device Lab (`profiles/phone.json`, Galaxy M02s / Adreno 506)**: Maintain `>= 20%` headroom across GPU, draw calls (`<= 120`), triangles (`<= 200,000` mobile), programs (`<= 48`), and canvas pixels, with `CONSOLE_ERRORS: 0`.
