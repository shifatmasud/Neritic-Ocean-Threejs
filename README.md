# Neritic Ocean Threejs

Interactive sunlit underwater coastal kelp forest built with Three.js 0.187.0 WebGL2.

## Highlights
- **Real NOAA NDBC 46060 2D FFT Sea Surface (Viewed from Below):** 3-cascade Radix-2 2D IFFT ocean (`92.0 m @ 0°`, `53.7 m @ +37°`, `14.8 m @ -23°`) + capillary cascade with 3D trochoidal vertex swells, Snell's window transmission, and TIR kelp reflections.
- **Giant Kelp (*Macrocystis pyrifera*) & Understory Seaweeds:** Corrugated golden-ochre kelp plumes with pyriform pneumatocysts, warm amber backlit SSS, curling aubergine ribbon seaweeds, and branching crimson/rose macroalgae.
- **3D Modeled Seagrass & 1:1 Green Floor Matching:** Dual-strand blade-splitting 3D seagrass matched seamlessly to the mottled coastal olive-green seabed turf underneath.
- **Real CC0 AmbientCG PBR Scans:** Embedded mobile-lean 256px `Ground054` (sand) and `Rock035` (coastal granite) PBR maps with smooth organic domain-warped caustics.
- **Cohesive 3D Curvy-Loop Fish School & Refractive Micro-Bubbles:** 1,150 GPU-driven pyramid fish banking together along a closed 3D figure-8 loop, plus 210 refractive micro-bubbles drifting with the underwater current.
- **Shade Device Lab Headroom:** 19 draw calls, 194.7k tris (22%+ headroom under Galaxy M02s 250k budget), 15 shader programs, 0 console errors.
