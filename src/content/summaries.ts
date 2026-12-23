/**
 * The capstones' and exam simulators' one-line summaries and the capstones' stage titles, by id. Only the list pages show them, so they
 * live in a module of their own instead of the first-load catalog (step 185).
 */
import summaries, { stages } from 'virtual:extras-summaries';

export const extraSummary = (id: string): string => summaries[id] ?? '';

export const stageTitles = (id: string): string[] => stages[id] ?? [];
