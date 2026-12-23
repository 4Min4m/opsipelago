import { describe, expect, it } from 'vitest';
import { ROADMAPS } from '../../game/roadmaps';
import { centre, ISLAND_PLACES, isLow } from './layout';

describe('archipelago layout (step 124b)', () => {
  it('places Base Camp and every career path, inside the sea, without overlaps', () => {
    expect(Object.keys(ISLAND_PLACES).sort()).toEqual(['basecamp', ...ROADMAPS.filter((r) => r.island !== false).map((r) => r.id)].sort());
    const boxes = Object.entries(ISLAND_PLACES);
    for (const [id, p] of boxes) {
      expect(p.left, id).toBeGreaterThanOrEqual(0);
      expect(p.top, id).toBeGreaterThanOrEqual(0);
      expect(p.left + p.width, id).toBeLessThanOrEqual(100);
      expect(p.top + p.height, id).toBeLessThanOrEqual(100);
    }
    for (const [a, p] of boxes)
      for (const [b, q] of boxes) {
        if (a >= b) continue;
        const apart = p.left + p.width <= q.left || q.left + q.width <= p.left || p.top + p.height <= q.top || q.top + q.height <= p.top;
        expect(apart, `${a} / ${b}`).toBe(true);
      }
  });

  it('centres are in sea units; the lower islands open popovers upwards', () => {
    expect(centre({ left: 0, top: 0, width: 100, height: 100, shape: 1 })).toEqual({ x: 440, y: 360 });
    expect(isLow(ISLAND_PLACES.devops)).toBe(false);
    expect(isLow(ISLAND_PLACES.cloud)).toBe(true);
  });
});
