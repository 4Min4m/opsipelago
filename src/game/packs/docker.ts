/** Docker pack: the docker command, its checks, and the registry and forge settings of a starting state. */
import './git';
import '../../sim/packs/docker';
import { forgeRepo, registryPush } from '../../sim/forge';
import { blobSha } from '../../sim/git/objects';
import { describeDocker, DockerCheck, evaluateDocker } from '../dockerChecks';
import { registerSeeder } from '../initialState';
import { SEED_KEYS } from '../packTable';
import { registerChecks } from '../validators';

registerChecks('docker', { describe: (c) => describeDocker(c as DockerCheck), evaluate: (c, state) => evaluateDocker(c as DockerCheck, state) });

registerSeeder('docker', {
  keys: SEED_KEYS.docker,
  before(state, spec) {
    for (const [url, f] of Object.entries(spec.forge ?? {})) {
      const repo = forgeRepo(state, url);
      for (const [k, v] of Object.entries(f.secrets ?? {})) repo.secrets[k] = { value: v, updatedAt: state.clock - 86400_000 };
      for (const [k, v] of Object.entries(f.variables ?? {})) repo.variables[k] = typeof v === 'string' ? { value: v, updatedAt: state.clock - 86400_000 } : { ...v, updatedAt: state.clock - 86400_000 };
      for (const [env, e] of Object.entries(f.environments ?? {})) {
        repo.environments[env] = { secrets: Object.fromEntries(Object.entries(e.secrets ?? {}).map(([k, v]) => [k, { value: v, updatedAt: state.clock - 86400_000 }])) };
      }
      if (f.runnerTags) repo.runnerTags = [...f.runnerTags];
      if (f.protectedBranches) repo.protectedBranches = [...f.protectedBranches];
      if (f.mergeSettings) repo.mergeSettings = { ...f.mergeSettings };
    }
    for (const ref of spec.registryImages ?? []) registryPush(state, ref, blobSha(ref) + blobSha(ref + '!').slice(0, 24));
  },
});
