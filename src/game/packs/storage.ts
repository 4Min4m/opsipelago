/** Storage pack: disks, partitions, filesystems, LVM and swap; checks and starting state. */
import '../../sim/packs/storage';
import { seedStorage } from '../../sim/storage/seed';
import { registerSeeder } from '../initialState';
import { SEED_KEYS } from '../packTable';
import { describeStorage, evaluateStorage, StorageCheck } from '../storageChecks';
import { registerChecks } from '../validators';

registerChecks('storage', { describe: (c) => describeStorage(c as StorageCheck), evaluate: (c, state) => evaluateStorage(c as StorageCheck, state) });

registerSeeder('storage', {
  keys: SEED_KEYS.storage,
  before(state, spec) {
    // Called twice: first for the workstation, then again once the other machines exist.
    if (spec.storage && !state.storage) seedStorage(state, spec.storage.disks);
    for (const m of spec.machines ?? []) {
      const ms = state.machines?.[m.hostname];
      if (m.storage && ms && !ms.storage) seedStorage(ms, m.storage.disks);
    }
  },
});
