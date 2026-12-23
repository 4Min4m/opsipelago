import type { IslandId } from '../../game/archipelago';

/**
 * Where the islands sit on the archipelago (design/screens/02-archipelago-map.html): boxes in % of the 880:600 sea,
 * the organic outline (--dq-island-shape-n), and the trail from Base Camp's centre to each island's.
 */
export const SEA = { width: 880, height: 600 };

export interface IslandPlace {
  left: number;
  top: number;
  width: number;
  height: number;
  shape: 1 | 2 | 3 | 4 | 5;
}

/** Islands drawn on the sea: the Junior path (step 187, `island: false`) has none; Base Camp is its island. */
export type SeaIslandId = Exclude<IslandId, 'junior'>;

export const ISLAND_PLACES: Record<SeaIslandId, IslandPlace> = {
  basecamp: { left: 36.36, top: 30, width: 28.41, height: 38.33, shape: 1 },
  devops: { left: 3.5, top: 4, width: 30.5, height: 33, shape: 2 },
  sre: { left: 66.5, top: 4, width: 30, height: 33, shape: 3 },
  cloud: { left: 3.5, top: 63, width: 30.5, height: 33, shape: 4 },
  platform: { left: 66.5, top: 63, width: 30, height: 33, shape: 5 },
  'ml-engineer': { left: 35.5, top: 71.5, width: 29, height: 26, shape: 3 },
  // Step 163: the top centre, between DevOps and SRE, above Base Camp.
  linux: { left: 36.5, top: 2, width: 27, height: 25, shape: 4 },
  // Step 167: the middle of the left edge, between DevOps and Cloud, beside Base Camp.
  devsecops: { left: 3.5, top: 39, width: 30, height: 22, shape: 5 },
  // Step 179: the middle of the right edge, between SRE and Platform, opposite DevSecOps.
  dbre: { left: 66.5, top: 39, width: 30, height: 22, shape: 1 },
};

/** The centre of an island, in sea units (the SVG's viewBox). */
export function centre(p: IslandPlace): { x: number; y: number } {
  return { x: ((p.left + p.width / 2) / 100) * SEA.width, y: ((p.top + p.height / 2) / 100) * SEA.height };
}

/** An island in the lower half opens its popovers upwards, so they stay on the sea. */
export const isLow = (p: IslandPlace) => p.top + p.height / 2 > 50;
