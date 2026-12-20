import { describe, expect, it } from 'vitest';
import { routeMeta } from './meta';
import { prerenderRoutes } from './prerenderRoutes';
import { routePath } from './router';

// Step 160: LinkedIn's Post Inspector warns about descriptions under 100 characters, and the owner wants every
// title to say the site is for DevOps and more.
describe('link previews of every prerendered page', () => {
  for (const route of prerenderRoutes()) {
    it(routePath(route), () => {
      const m = routeMeta(route);
      expect(m.description.length).toBeGreaterThanOrEqual(100);
      expect(m.title).toContain('learn DevOps and more');
    });
  }
});
