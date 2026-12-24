/**
 * Loading simulator packs on demand. A pack is a group of simulators (git, docker, kube, cloud,
 * ops) with its commands, validator checks and starting-state builders. The core (shell, Linux,
 * systemd, networking, servers) is always loaded; a lesson loads only the packs it needs.
 */
import { isPackLoaded, PACK_COMMANDS, PACK_IDS, PackId, withRequired } from '../sim/registry';
import { packOfCheck } from './checkTypes';
import { SEED_KEYS } from './packTable';
import type { Check, Mission } from './types';

const LOADERS: Record<PackId, () => Promise<unknown>> = {
  git: () => import('./packs/git'),
  docker: () => import('./packs/docker'),
  kube: () => import('./packs/kube'),
  cloud: () => import('./packs/cloud'),
  ops: () => import('./packs/ops'),
  ml: () => import('./packs/ml'),
  platform: () => import('./packs/platform'),
  storage: () => import('./packs/storage'),
};

/** Load these packs and the ones they require. Resolves at once when they are already loaded. */
export async function loadPacks(ids: Iterable<PackId>): Promise<void> {
  for (const id of withRequired(ids)) if (!isPackLoaded(id)) await LOADERS[id]();
}

export const loadAllPacks = (): Promise<void> => loadPacks(PACK_IDS);

const COMMAND_PACK = new Map(PACK_IDS.flatMap((id) => PACK_COMMANDS[id].map((name) => [name, id] as const)));

/** Programs that only run inside a container, and the pack that knows them (docker's `extraPrograms`). */
const PROGRAM_PACK: Record<string, PackId> = { vllm: 'ml' };

/** Packs whose commands appear in a piece of shell text (a typed line, a solution, a hint). */
export function packsInText(text: string): PackId[] {
  const found = new Set<PackId>();
  for (const word of text.split(/[^A-Za-z0-9_-]+/)) {
    const pack = COMMAND_PACK.get(word) ?? (Object.hasOwn(PROGRAM_PACK, word) ? PROGRAM_PACK[word] : undefined);
    if (pack) found.add(pack);
  }
  return [...found];
}

function checkPacks(check: Check, into: Set<PackId>): void {
  const pack = packOfCheck(check.type);
  if (pack) into.add(pack);
  if (check.type === 'anyOf') check.checks.forEach((c) => checkPacks(c, into));
  if (check.type === 'not' || check.type === 'onHost' || check.type === 'onCluster') checkPacks(check.check, into);
}

/** The packs a mission needs: from its checks, its starting state and the commands it uses or hints at. */
export function packsForMission(mission: Mission): PackId[] {
  const packs = new Set<PackId>();
  if (mission.type === 'quiz') return [];
  for (const c of [...mission.validator.checks, ...(mission.validator.guards ?? [])]) checkPacks(c, packs);
  const spec = mission.initialState ?? {};
  for (const id of PACK_IDS) if (SEED_KEYS[id].some((k) => spec[k] !== undefined)) packs.add(id);
  if (spec.machines?.some((m) => m.storage)) packs.add('storage');
  const text = [...(spec.setup ?? []), ...mission.solution, ...mission.hints.map((h) => h.text)].join('\n');
  for (const id of packsInText(text)) packs.add(id);
  return withRequired(packs);
}

export function packsForMissions(missions: Mission[]): PackId[] {
  return withRequired(missions.flatMap(packsForMission));
}
