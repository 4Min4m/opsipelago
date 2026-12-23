/**
 * The capstones' and exam simulators' one-line summaries, by id. Only the list pages show them, so they
 * live in a module of their own instead of the first-load catalog (step 185).
 */
import summaries from 'virtual:extras-summaries';

export const extraSummary = (id: string): string => summaries[id] ?? '';
