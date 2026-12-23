/** `oc set volume`, `oc set probe`, `oc extract`. */
import { authorize, findOne, KubectlError, namespaceOf, parseFlags, targets, type Flags, type KCtx } from '../../kube/cli/common';
import { changed, literalPairs, templateOf, workload } from '../../kube/cli/workloads';
import { rand5 } from '../../kube/cli/debug';
import { getObj, infoOf, qualified } from '../../kube/cluster';
import type { J, KObj } from '../../kube/types';
import { createObject } from './store';

const containersOf = (o: KObj, f: Flags): J[] => {
  const all = templateOf(o).spec.containers as J[];
  const want = f.flags.containers as string | undefined;
  if (!want || want === '*') return all;
  const re = new RegExp(`^${want.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return all.filter((c) => re.test(c.name));
};

const TYPES: Record<string, string> = { emptydir: 'emptyDir', hostpath: 'hostPath', secret: 'secret', configmap: 'configMap', persistentvolumeclaim: 'pvc', pvc: 'pvc' };
const MODES: Record<string, string> = { rwo: 'ReadWriteOnce', rwm: 'ReadWriteMany', rwx: 'ReadWriteMany', rom: 'ReadOnlyMany', rox: 'ReadOnlyMany', readwriteonce: 'ReadWriteOnce', readwritemany: 'ReadWriteMany', readonlymany: 'ReadOnlyMany' };

function sourceText(k: KCtx, o: KObj, v: J): string {
  if (v.persistentVolumeClaim) {
    const name = v.persistentVolumeClaim.claimName;
    const pvc = getObj(k.ks, 'PersistentVolumeClaim', o.metadata.namespace, name);
    const size = (q: string | undefined) => (q ? q.replace(/^(\d+)([KMGT])i$/, '$1$2iB') : 'unknown size');
    return `pvc/${name} (${!pvc ? 'does not exist' : pvc.status?.phase === 'Bound' ? `allocated ${size(pvc.status.capacity?.storage)}` : `waiting for ${size(pvc.spec.resources?.requests?.storage)} allocation`})`;
  }
  if (v.emptyDir) return 'empty directory';
  if (v.secret) return `secret/${v.secret.secretName}`;
  if (v.configMap) return `configMap/${v.configMap.name}`;
  if (v.hostPath) return `host path ${v.hostPath.path}`;
  if (v.nfs) return `NFS ${v.nfs.server}:${v.nfs.path}`;
  return 'unknown';
}

export function setVolume(k: KCtx, argv: string[]): number {
  const f = parseFlags('set volume', argv, {
    bool: ['add', 'remove', 'list', 'overwrite', 'confirm', 'all', 'read-only', 'local'],
    value: ['name', 't', 'type', 'm', 'mount-path', 'sub-path', 'path', 'secret-name', 'configmap-name', 'claim-name', 'claim-size', 'claim-mode', 'claim-class', 'default-mode', 'source', 'c', 'containers', 'l', 'selector', 'dry-run', 'o', 'output'],
    alias: { t: 'type', m: 'mount-path', c: 'containers', l: 'selector', o: 'output' },
  });
  if (f.flags.source || f.flags.output || f.flags.local) throw new KubectlError("opsipelago: 'oc set volume --source/--output/--local' is not simulated; use --type with its options");
  const ops = ['add', 'remove', 'list'].filter((x) => f.flags[x]);
  if (ops.length > 1) throw new KubectlError('error: you may only specify one operation at a time');
  const op = ops[0] ?? 'list';
  if (!f.args.length && !f.flags.selector) throw new KubectlError('error: provide one or more resources to add, list, or delete volumes on as TYPE/NAME');
  const given = f.flags.name as string | undefined;
  const mount = f.flags['mount-path'] as string | undefined;
  if (op !== 'add' && ['type', 'path', 'configmap-name', 'secret-name', 'claim-name', 'default-mode', 'overwrite'].some((x) => f.flags[x] !== undefined)) throw new KubectlError('error: --type|--path|--configmap-name|--secret-name|--claim-name|--source|--default-mode|--overwrite are only valid for --add operation');
  if (op === 'remove' && !given && !mount && !f.flags.confirm) throw new KubectlError('error: must provide --confirm for removing more than one volume');
  if (op === 'list') {
    const ns = namespaceOf(k, f);
    for (const { res, names } of targets(f.args))
      for (const n of names) {
        authorize(k, 'get', res, ns, n);
        const o = findOne(k, res, ns, n);
        const spec = templateOf(o).spec;
        k.out(`${o.kind} ${o.metadata.name}\n`);
        for (const v of (spec.volumes ?? []) as J[]) {
          if (given && v.name !== given) continue;
          k.out(`  ${sourceText(k, o, v)} as ${v.name}\n`);
          for (const c of containersOf(o, f)) for (const m of (c.volumeMounts ?? []) as J[]) if (m.name === v.name) k.out(`    mounted at ${m.mountPath}${spec.containers.length > 1 ? ` in container ${c.name}` : ''}\n`);
        }
        if (given && !(spec.volumes ?? []).some((v: J) => v.name === given)) throw new KubectlError(`error: volume "${given}" not found`);
      }
    return 0;
  }
  let type = f.flags.type ? TYPES[(f.flags.type as string).toLowerCase()] : undefined;
  if (f.flags.type && !type) throw new KubectlError('error: invalid volume type. Supported types: emptyDir, hostPath, secret, configmap, persistentVolumeClaim');
  if (op === 'add') {
    // A claim's name or size, a secret or a config map says the type by itself.
    if (!type) type = f.flags['claim-name'] || f.flags['claim-size'] ? 'pvc' : f.flags['secret-name'] ? 'secret' : f.flags['configmap-name'] ? 'configMap' : f.flags.path ? 'hostPath' : 'emptyDir';
    if (type === 'hostPath' && !f.flags.path) throw new KubectlError('error: must provide --path for --type=hostPath');
    if (type === 'secret' && !f.flags['secret-name']) throw new KubectlError('error: must provide --secret-name for --type=secret');
    if (type === 'configMap' && !f.flags['configmap-name']) throw new KubectlError('error: must provide --configmap-name for --type=configmap');
    if (type === 'pvc' && !f.flags['claim-name'] && !f.flags['claim-size']) throw new KubectlError('error: must provide --claim-name or --claim-size (to create a new claim) for --type=pvc');
    if (f.flags['claim-size'] && !/^\d+(\.\d+)?([KMGTPE]i?|[km])?$/.test(f.flags['claim-size'] as string)) throw new KubectlError("error: --claim-size is not valid: quantities must match the regular expression '^([+-]?[0-9.]+)([eEinumkKMGTP]*[-+]?[0-9]*)$'");
    if (f.flags['default-mode'] && type !== 'secret' && type !== 'configMap') throw new KubectlError('error: --default-mode is only available for secrets and configmaps');
    if (f.flags['claim-mode'] && !MODES[(f.flags['claim-mode'] as string).toLowerCase()]) throw new KubectlError('error: --claim-mode must be one of ReadWriteOnce (rwo), ReadWriteMany (rwm), or ReadOnlyMany (rom)');
  }
  for (const o of workload(k, f, 'set volume')) {
    const spec = templateOf(o).spec;
    const cs = containersOf(o, f);
    if (!cs.length) k.note(`warning: ${o.kind}/${o.metadata.name} does not have any containers matching "${f.flags.containers as string}"\n`);
    if (op === 'remove') {
      const drop = given ? [given] : mount ? [...new Set(cs.flatMap((c) => (c.volumeMounts ?? []).filter((m: J) => m.mountPath === mount).map((m: J) => m.name as string)))] : (spec.volumes ?? []).map((v: J) => v.name);
      if (given && !(spec.volumes ?? []).some((v: J) => v.name === given)) throw new KubectlError(`error: ${qualified(o.kind, o.metadata.name)} volume '${given}' not found`);
      for (const c of cs) {
        c.volumeMounts = (c.volumeMounts ?? []).filter((m: J) => !drop.includes(m.name) || (mount && m.mountPath !== mount));
        if (!c.volumeMounts.length) delete c.volumeMounts;
      }
      const used = new Set((spec.containers as J[]).flatMap((c) => (c.volumeMounts ?? []).map((m: J) => m.name)));
      spec.volumes = (spec.volumes ?? []).filter((v: J) => !drop.includes(v.name) || used.has(v.name));
      if (!spec.volumes.length) delete spec.volumes;
    } else {
      let name = given;
      if (!name && f.flags.overwrite) {
        const at = [...new Set(cs.flatMap((c) => (c.volumeMounts ?? []).filter((m: J) => m.mountPath === mount).map((m: J) => m.name as string)))];
        if (!mount) throw new KubectlError('error: ambiguous --overwrite, specify --name or --mount-path');
        if (!at.length) throw new KubectlError(`error: unable to find the volume for mount-path: ${mount}`);
        name = at[0];
      }
      if (!name) {
        name = `volume-${rand5(k, o.metadata.uid)}`;
        k.note(`info: Generated volume name: ${name}\n`);
      }
      const old = ((spec.volumes ?? []) as J[]).find((v) => v.name === name);
      if (old && !f.flags.overwrite) throw new KubectlError(`error: ${qualified(o.kind, o.metadata.name)} volume '${name}' already exists. Use --overwrite to replace`);
      if (!old && f.flags.overwrite) k.note(`warning: volume "${name}" did not previously exist and was not overwritten. A new volume with this name has been created instead.\n`);
      const clash = mount ? cs.find((c) => (c.volumeMounts ?? []).some((m: J) => m.mountPath === mount && m.name !== name)) : undefined;
      if (clash) throw new KubectlError(`error: ${qualified(o.kind, o.metadata.name)} volume mount '${mount}' already exists for container '${clash.name}'`);
      const mode = f.flags['default-mode'] ? { defaultMode: parseInt(f.flags['default-mode'] as string, 8) } : {};
      const v: J = { name };
      if (type === 'emptyDir') v.emptyDir = {};
      else if (type === 'hostPath') v.hostPath = { path: f.flags.path, type: '' };
      else if (type === 'secret') v.secret = { secretName: f.flags['secret-name'], ...mode };
      else if (type === 'configMap') v.configMap = { name: f.flags['configmap-name'], ...mode };
      else {
        const claim = (f.flags['claim-name'] as string | undefined) ?? `pvc-${rand5(k, `${o.metadata.uid}${name}`)}`;
        if (f.flags['claim-size']) createObject(k, { apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { name: claim }, spec: { accessModes: [MODES[((f.flags['claim-mode'] as string | undefined) ?? 'rwo').toLowerCase()]], ...(f.flags['claim-class'] ? { storageClassName: f.flags['claim-class'] } : {}), resources: { requests: { storage: f.flags['claim-size'] } } } }, o.metadata.namespace);
        v.persistentVolumeClaim = { claimName: claim };
      }
      // Overwriting only the mount path keeps the volume's source.
      const onlyMount = old && !['type', 'claim-name', 'claim-size', 'secret-name', 'configmap-name', 'path'].some((x) => f.flags[x]);
      if (!onlyMount) spec.volumes = old ? spec.volumes.map((x: J) => (x === old ? v : x)) : [...(spec.volumes ?? []), v];
      if (mount)
        for (const c of cs) {
          const m = { mountPath: mount, name, ...(f.flags['read-only'] ? { readOnly: true } : {}), ...(f.flags['sub-path'] ? { subPath: f.flags['sub-path'] } : {}) };
          const had = (c.volumeMounts ?? []).find((x: J) => x.name === name);
          c.volumeMounts = had ? c.volumeMounts.map((x: J) => (x === had ? m : x)) : [...(c.volumeMounts ?? []), m];
        }
    }
    if (o.kind !== 'Pod') changed(o);
    k.out(`${qualified(o.kind, o.metadata.name)} volume updated\n`);
  }
  return 0;
}

const PROBES = { readiness: 'readinessProbe', liveness: 'livenessProbe', startup: 'startupProbe' } as const;
const TIMES = { 'initial-delay-seconds': 'initialDelaySeconds', 'timeout-seconds': 'timeoutSeconds', 'period-seconds': 'periodSeconds', 'success-threshold': 'successThreshold', 'failure-threshold': 'failureThreshold' } as const;

export function setProbe(k: KCtx, argv: string[]): number {
  const f = parseFlags('set probe', argv, { bool: ['readiness', 'liveness', 'startup', 'remove', 'all', 'local'], value: ['c', 'containers', 'l', 'selector', 'get-url', 'open-tcp', ...Object.keys(TIMES), 'dry-run', 'o', 'output'], alias: { c: 'containers', l: 'selector', o: 'output' } });
  if (!f.args.length && !f.flags.selector) throw new KubectlError("error: one or more resources must be specified as <resource> <name> or <resource>/<name>\nSee 'oc set probe -h' for help and examples");
  const kinds = (Object.keys(PROBES) as (keyof typeof PROBES)[]).filter((p) => f.flags[p]);
  if (!kinds.length) throw new KubectlError('error: you must specify at least one of --readiness, --liveness, --startup');
  const actions = [f.flags['get-url'], f.flags['open-tcp'], f.rest?.length ? 'cmd' : undefined].filter(Boolean);
  if (f.flags.remove && (actions.length || Object.keys(TIMES).some((t) => f.flags[t]))) throw new KubectlError('error: --remove may not be used with any flag except --readiness or --liveness');
  if (actions.length > 1) throw new KubectlError('error: you may only set one of --get-url, --open-tcp, or command');
  const tcp = f.flags['open-tcp'] as string | undefined;
  if (tcp && /^\d+$/.test(tcp) && (Number(tcp) < 1 || Number(tcp) > 65535)) throw new KubectlError('error: --open-tcp must be a port number between 1 and 65535 or an IANA port name');
  let handler: J | undefined;
  if (tcp) handler = { tcpSocket: { port: /^\d+$/.test(tcp) ? Number(tcp) : tcp } };
  else if (f.rest?.length) handler = { exec: { command: f.rest } };
  else if (f.flags['get-url']) {
    const m = /^(https?):\/\/([^:/]*)(?::(\w+))?(\/.*)?$/.exec(f.flags['get-url'] as string);
    if (!m) throw new KubectlError(`error: --get-url could not be parsed as a valid URL: ${f.flags['get-url'] as string}`);
    if (!m[3]) throw new KubectlError('error: port must be specified as part of a url');
    handler = { httpGet: { ...(m[2] ? { host: m[2] } : {}), path: m[4] ?? '', port: /^\d+$/.test(m[3]) ? Number(m[3]) : m[3], ...(m[1] === 'https' ? { scheme: 'HTTPS' } : {}) } };
  }
  for (const o of workload(k, f, 'set probe')) {
    const cs = containersOf(o, f);
    if (!cs.length) k.note(`warning: ${qualified(o.kind, o.metadata.name)} does not have any containers matching "${f.flags.containers as string}"\n`);
    for (const c of cs)
      for (const p of kinds) {
        const key = PROBES[p];
        if (f.flags.remove) {
          delete c[key];
          continue;
        }
        const old: J = c[key] ?? {};
        const { httpGet, tcpSocket, exec, ...keep } = old;
        const next: J = { ...keep, ...(handler ?? { ...(httpGet ? { httpGet } : {}), ...(tcpSocket ? { tcpSocket } : {}), ...(exec ? { exec } : {}) }) };
        for (const [flag, field] of Object.entries(TIMES)) if (f.flags[flag] !== undefined) next[field] = Number(f.flags[flag]);
        if (!next.httpGet && !next.tcpSocket && !next.exec) throw new KubectlError(`The ${o.kind} "${o.metadata.name}" is invalid: spec.template.spec.containers[0].${key}: Required value: must specify a handler type`);
        c[key] = { failureThreshold: 3, periodSeconds: 10, successThreshold: 1, timeoutSeconds: 1, ...next };
      }
    if (o.kind !== 'Pod') changed(o);
    k.out(`${qualified(o.kind, o.metadata.name)} probes updated\n`);
  }
  return 0;
}

export function setServiceAccount(k: KCtx, argv: string[]): number {
  const f = parseFlags('set serviceaccount', argv, { bool: ['all', 'local', 'record'], value: ['l', 'selector', 'dry-run', 'o', 'output'], alias: { l: 'selector', o: 'output' } });
  if (!f.args.length) throw new KubectlError("error: serviceaccount is required\nSee 'oc set serviceaccount -h' for help and examples");
  const sa = f.args.pop()!;
  if (!f.args.length) throw new KubectlError('error: resource(s) must be provided');
  for (const o of workload(k, f, 'set serviceaccount')) {
    if (o.kind === 'Pod') throw new KubectlError(`error: failed to patch ServiceAccountName Pod "${o.metadata.name}" is invalid: spec: Forbidden: pod updates may not change fields other than \`spec.containers[*].image\`,\`spec.initContainers[*].image\`,\`spec.activeDeadlineSeconds\`,\`spec.tolerations\` (only additions to existing tolerations),\`spec.terminationGracePeriodSeconds\` (allow it to be set to 1 if it was previously negative)`);
    const spec = templateOf(o).spec;
    spec.serviceAccountName = sa;
    spec.serviceAccount = sa;
    changed(o);
    k.out(`${qualified(o.kind, o.metadata.name)} serviceaccount updated\n`);
  }
  return 0;
}

/** `oc set data secret/x KEY=VALUE KEY- --from-file=…`: keys of a secret or config map. */
export function setData(k: KCtx, argv: string[]): number {
  const f = parseFlags('set data', argv, { bool: ['all', 'local'], value: ['from-literal', 'from-file', 'l', 'selector', 'dry-run', 'o', 'output'], alias: { l: 'selector', o: 'output' } });
  const literal = f.args.filter((a) => a.includes('='));
  const removals = f.args.filter((a) => a.endsWith('-') && !a.includes('=')).map((a) => a.slice(0, -1));
  const refs = f.args.filter((a) => !literal.includes(a) && !a.endsWith('-'));
  if (!refs.length) throw new KubectlError("error: one or more resources must be specified as <resource> <name> or <resource>/<name>\nSee 'oc set data -h' for help and examples");
  const fromFlags = literalPairs(k, f, false);
  const add: Record<string, string> = { ...fromFlags };
  for (const l of literal) {
    const key = l.slice(0, l.indexOf('='));
    if (key in fromFlags) throw new KubectlError(`error: cannot set key "${key}" in both argument and flag`);
    add[key] = l.slice(l.indexOf('=') + 1);
  }
  if (!Object.keys(add).length && !removals.length) throw new KubectlError('error: must add, update, or remove at least one key from this object');
  const both = removals.find((r) => r in add);
  if (both) throw new KubectlError(`error: you may not remove and set the key "${both}" in the same invocation`);
  const ns = namespaceOf(k, f);
  for (const { res, names } of targets(refs))
    for (const n of names) {
      if (res.kind !== 'Secret' && res.kind !== 'ConfigMap') throw new KubectlError(`error: ${res.plural}/${n} the object is not a config map or secret and cannot have data updated: *v1.${res.kind}`);
      authorize(k, 'get', res, ns, n);
      const o = findOne(k, res, ns, n);
      authorize(k, 'patch', res, ns, n);
      const before = JSON.stringify(o.data ?? {});
      const data = { ...((o.data ?? {}) as unknown as Record<string, string>) };
      const encode = (v: string) => (res.kind === 'Secret' ? btoa(String.fromCharCode(...new TextEncoder().encode(v))) : v);
      for (const [key, v] of Object.entries(add)) data[key] = encode(v);
      for (const r of removals) delete data[r];
      if (JSON.stringify(data) === before) {
        k.note(`info: ${n} was not changed\n`);
        continue;
      }
      (o as J).data = data;
      o.metadata.resourceVersion = String(Number(o.metadata.resourceVersion ?? 0) + 1);
      k.out(`${qualified(o.kind, n)} data updated\n`);
    }
  return 0;
}

export function extract(k: KCtx, argv: string[]): number {
  const f = parseFlags('extract', argv, { bool: ['confirm'], value: ['to', 'keys', 'f', 'filename'], alias: { f: 'filename' } });
  if (f.flags.filename) throw new KubectlError("opsipelago: 'oc extract -f' is not simulated; name the secret or config map");
  if (!f.args.length) throw new KubectlError("error: you must specify at least one resource to extract\nSee 'oc extract -h' for help and examples");
  const to = (f.flags.to as string | undefined) ?? '.';
  const keys = (f.multi.keys ?? []).flatMap((x) => x.split(','));
  const ns = namespaceOf(k, f);
  let code = 0;
  for (const { res, names } of targets(f.args))
    for (const n of names) {
      if (res.kind !== 'Secret' && res.kind !== 'ConfigMap') throw new KubectlError(`error: ${res.plural} "${n}" cannot be extracted: only config maps and secrets hold files`);
      authorize(k, 'get', infoOf(res.kind), ns, n);
      const o = findOne(k, res, ns, n);
      const data = Object.entries((o.data ?? {}) as unknown as Record<string, string>).sort(([a], [b]) => (a < b ? -1 : 1));
      for (const [key, raw] of data) {
        if (keys.length && !keys.includes(key)) continue;
        const text = res.kind === 'Secret' ? new TextDecoder().decode(Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))) : raw;
        if (to === '-') {
          k.note(`# ${key}\n`);
          k.out(text.endsWith('\n') ? text : `${text}\n`);
          continue;
        }
        const path = k.ctx.resolve(`${to}/${key}`);
        const shown = to === '.' ? key : `${to.replace(/\/$/, '')}/${key}`;
        if (!k.ctx.vfs.isDir(k.ctx.resolve(to))) throw new KubectlError(`error: stat ${to}: no such file or directory`);
        if (k.ctx.vfs.exists(path) && !f.flags.confirm) {
          k.err(`error: open ${shown}: file exists, pass --confirm to overwrite\n`);
          code = 1;
          continue;
        }
        k.ctx.vfs.writeFile(path, text);
        k.out(`${shown}\n`);
      }
    }
  return code;
}
