import type { IslandId } from '../../game/archipelago';

/**
 * Where the islands sit on the archipelago (design/screens/02-archipelago-map.html): boxes in % of the 880:720 sea (600 until step 214),
 * the organic outline (--dq-island-shape-n), and the trail from Base Camp's centre to each island's.
 */
export const SEA = { width: 880, height: 720 };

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
  basecamp: { left: 36.36, top: 30, width: 28.41, height: 34, shape: 1 },
  // Top and bottom centre, above and below Base Camp.
  linux: { left: 35, top: 2, width: 30, height: 22, shape: 4 },
  'ml-engineer': { left: 35, top: 74, width: 30, height: 23, shape: 3 },
  // The left edge: four, since the AI path joined in step 225.
  devops: { left: 3.5, top: 2, width: 30, height: 21.5, shape: 2 },
  devsecops: { left: 3.5, top: 26.5, width: 30, height: 21.5, shape: 5 },
  cloud: { left: 3.5, top: 51, width: 30, height: 21.5, shape: 4 },
  'ai-engineer': { left: 3.5, top: 75.5, width: 30, height: 21.5, shape: 1 },
  // The right edge: four, since OpenShift joined in step 214.
  sre: { left: 66.5, top: 2, width: 30, height: 21.5, shape: 3 },
  dbre: { left: 66.5, top: 26.5, width: 30, height: 21.5, shape: 1 },
  platform: { left: 66.5, top: 51, width: 30, height: 21.5, shape: 5 },
  openshift: { left: 66.5, top: 75.5, width: 30, height: 21.5, shape: 2 },
};

/** The centre of an island, in sea units (the SVG's viewBox). */
export function centre(p: IslandPlace): { x: number; y: number } {
  return { x: ((p.left + p.width / 2) / 100) * SEA.width, y: ((p.top + p.height / 2) / 100) * SEA.height };
}

/** An island in the lower half opens its popovers upwards, so they stay on the sea. */
export const isLow = (p: IslandPlace) => p.top + p.height / 2 > 50;
