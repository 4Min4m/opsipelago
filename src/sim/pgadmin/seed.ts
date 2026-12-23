/** `initialState.pgadmin`: pgAdmin 4 already installed in web mode on the workstation, as setup-web.sh leaves it. */
import { aptInstall } from '../machines/apt';
import type { SimState } from '../state';
import { configureApache, createConfigDb } from './setup';
import { DEFAULT_PREFS } from './types';

export interface PgAdminSeed {
  email: string;
  password: string;
  servers?: { name: string; host: string; port?: number; db?: string; username: string; password?: string }[];
  prefs?: { autoCommit?: boolean; autoRollback?: boolean };
}

export function seedPgadmin(state: SimState, seed: PgAdminSeed): void {
  const lists = state.aptLists;
  state.aptLists = true;
  const r = aptInstall(state, ['pgadmin4-web'], { assumeYes: true });
  state.aptLists = lists;
  if (r.code !== 0) throw new Error(`pgadmin seed: ${r.err.join('\n')}`);
  const pa = createConfigDb(state, seed.email, seed.password);
  configureApache(state);
  for (const s of seed.servers ?? []) {
    pa.servers.push({ id: pa.nextId++, name: s.name, group: 'Servers', host: s.host, port: s.port ?? 5432, db: s.db ?? 'postgres', username: s.username, owner: seed.email, ...(s.password !== undefined ? { password: s.password } : {}) });
  }
  if (seed.prefs) pa.prefs[seed.email] = { ...DEFAULT_PREFS, ...seed.prefs };
}
