// Real CC0 AmbientCG PBR scans (Ground054 Sand + Rock035 Coastal Rock, 256px mobile-lean)
import { SAND_SCAN_URIS } from './sandTextures.js';
import { ROCK_COLOR_URIS } from './rockColorTextures.js';
import { ROCK_NORMAL_URI } from './rockNormalTexture.js';

export const SEABED_SCAN_URIS = {
  ...SAND_SCAN_URIS,
  ...ROCK_COLOR_URIS,
  rockNor: ROCK_NORMAL_URI,
};
