/** Create an object through admission for a command that generated it (or print it with --dry-run). */
import { authorize, KubectlError, type Flags, type KCtx } from '../../kube/cli/common';
import { infoOf, putObj, qualified } from '../../kube/cluster';
import { admit, AdmissionError } from '../../kube/manifest';
import { kyaml } from '../../kube/printers';
import type { J, KObj } from '../../kube/types';
import { routeController } from '../router';

export function createObject(k: KCtx, manifest: J, ns: string | undefined): KObj {
  const info = infoOf(manifest.kind);
  authorize(k, 'create', info, ns);
  try {
    const { obj } = admit(k.ks, manifest, k.now, { source: 'STDIN', mode: 'create', namespace: info.namespaced ? ns : undefined });
    putObj(k.ks, obj);
    return obj;
  } catch (e) {
    if (e instanceof AdmissionError) throw new KubectlError(e.message.replace(/error when creating "STDIN": /, ''));
    throw e;
  }
}

export function createRoute(k: KCtx, f: Flags, manifest: J, ns: string, verb: string): number {
  const dry = f.flags['dry-run'];
  if (dry && dry !== 'none') {
    if (f.flags.output === 'yaml') k.out(kyaml(manifest));
    else k.out(`${qualified(manifest.kind, manifest.metadata.name)} ${verb} (dry run)\n`);
    return 0;
  }
  createObject(k, manifest, ns);
  if (manifest.kind === 'Route') routeController(k.ks, k.now);
  if (f.flags.output === 'name') k.out(`${qualified(manifest.kind, manifest.metadata.name)}\n`);
  else k.out(`${qualified(manifest.kind, manifest.metadata.name)} ${verb}\n`);
  return 0;
}
