import type { PageId } from '../router';

/** The content pages' titles (kept apart from their texts so the footer stays small). */
export const PAGE_TITLES: Record<PageId, string> = {
  about: 'About & disclaimers',
  simulated: "What's simulated",
  privacy: 'Privacy',
  terms: 'Terms of use',
  sources: 'Sources',
  license: 'License',
};
