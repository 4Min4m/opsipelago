/**
 * The lessons and the boss the landing page names. A file of its own because the build reads it too: it sends the
 * landing just these missions' titles (`virtual:landing-titles`), not every title (step 199).
 */

/**
 * "Your first 30 minutes": the first three lessons of the DevOps guide's first path ("Your first DevOps job").
 * `facts.test.ts` keeps this list equal to the guide.
 */
export const FIRST_LESSONS = ['linux-basics', 'files-permissions', 'processes'] as const;

/** The boss shown on the landing page: a real one, linked by its id. */
export const FEATURED_BOSS = 'boss-oncall-night';
