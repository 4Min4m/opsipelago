/**
 * The missions' titles, by id. Off the first load (step 199): the catalog the app shell carries has none, and only pages
 * loaded on demand (skill tree, map, lesson list, exams) import this file. Never import it from the shell.
 */
import titles from 'virtual:mission-titles';
import { catalog } from './catalog';

// Sent as one list in the catalog's order: the ids are in the catalog already.
const byId = new Map(catalog.flatMap((l) => l.missions).map((m, i) => [m.id, titles[i]]));

export const missionTitle = (id: string): string => byId.get(id) ?? id;
