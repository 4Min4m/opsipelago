/**
 * MachineConfigs and MachineConfigPools: the kinds, the configs an installer leaves, and rendering (every config of a pool
 * merged, in name order, into one `rendered-<pool>-<hash>`).
 */
import { emit, getObj, listObjs, matches, newMeta, ownerRef, putObj, uid } from '../../kube/cluster';
import { registerKind } from '../../kube/extensions';
import { COREOS_FILES } from '../../kube/nodefs';
import type { J, KObj, KubeState } from '../../kube/types';
import { kind } from '../kinds';
import { condition, setCondition } from './operators';
import { releaseImage } from './versions';

const GROUP = 'machineconfiguration.openshift.io';
const INFOS = [kind('MachineConfig', 'machineconfigs', GROUP, false, ['mc']), kind('MachineConfigPool', 'machineconfigpools', GROUP, false, ['mcp'])];
export const MCO_CRDS = INFOS.map((i) => i.crd);
export const ROLE = `${GROUP}/role`;
const VERSION = `${GROUP}/release-image-version`;
const CONTROLLER = `${GROUP}/generated-by-controller-version`;
const IGNITION = '3.5.0';
const SUPPORTED = '3.6, 3.5, 3.4, 3.3, 3.2, 3.1, 3.0, 2.2';

export const controllerVersion = (version: string) => [0, 1].map((i) => uid(`mco-${version}-${i}`).replace(/-/g, '')).join('').slice(0, 40);
/** The release a rendered config belongs to. */
export const versionOf = (rendered: KObj | undefined) => rendered?.metadata.annotations?.[VERSION] ?? '';

// ------------------------------------------------------------------ files

export interface ConfigFile {
  path: string;
  content: string;
  mode: number;
}

const encode = (text: string) => `data:text/plain;charset=utf-8;base64,${btoa(String.fromCharCode(...new TextEncoder().encode(text)))}`;

/** The text behind a `data:` URL, as Ignition reads it (undefined = not one). */
export function dataUrl(source: string): string | undefined {
  const m = /^data:([^,]*),([\s\S]*)$/.exec(source);
  if (!m) return undefined;
  try {
    return /;base64$/.test(m[1]) ? new TextDecoder().decode(Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0))) : decodeURIComponent(m[2]);
  } catch {
    return undefined;
  }
}

/** Every file a config puts on a node: its files, and its systemd units and their drop-ins. */
export function filesOf(config: J | undefined): ConfigFile[] {
  const files: ConfigFile[] = ((config?.storage?.files ?? []) as J[]).map((f) => ({ path: String(f.path), content: dataUrl(String(f.contents?.source ?? 'data:,')) ?? '', mode: Number(f.mode ?? 420) }));
  for (const u of (config?.systemd?.units ?? []) as J[]) {
    if (u.contents) files.push({ path: `/etc/systemd/system/${u.name}`, content: String(u.contents), mode: 0o644 });
    for (const d of (u.dropins ?? []) as J[]) files.push({ path: `/etc/systemd/system/${u.name}.d/${d.name}`, content: String(d.contents ?? ''), mode: 0o644 });
  }
  return files;
}

export const sshKeys = (config: J | undefined): string[] => ((config?.passwd?.users ?? []) as J[]).filter((u) => u.name === 'core').flatMap((u) => u.sshAuthorizedKeys ?? []);

const file = (path: string, text: string) => ({ contents: { source: encode(text) }, mode: 420, overwrite: true, path });
const ignition = (rest: J = {}): J => ({ ignition: { version: IGNITION }, ...rest });

// ------------------------------------------------------------------ what a new cluster has

const POOLS = ['master', 'worker'];

export function installMachineConfigs(ks: KubeState, t0: number, version: string): void {
  for (const role of POOLS) {
    putObj(ks, {
      apiVersion: `${GROUP}/v1`,
      kind: 'MachineConfigPool',
      metadata: newMeta(ks, t0, role, undefined, { generation: 1, labels: { 'machineconfiguration.openshift.io/mco-built-in': '', [`pools.operator.machineconfiguration.openshift.io/${role}`]: '' } }),
      spec: { machineConfigSelector: { matchLabels: { [ROLE]: role } }, nodeSelector: { matchLabels: { [`node-role.kubernetes.io/${role}`]: '' } }, paused: false },
      status: {},
    });
    const add = (name: string, config: J, generated = true) =>
      putObj(ks, {
        apiVersion: `${GROUP}/v1`,
        kind: 'MachineConfig',
        metadata: newMeta(ks, t0, name, undefined, { labels: { [ROLE]: role }, ...(generated ? { annotations: { [CONTROLLER]: controllerVersion(version) } } : {}) }),
        spec: { ...(name.startsWith('00-') ? {} : { baseOSExtensionsContainerImage: '' }), config, extensions: null, fips: false, kernelArguments: null, kernelType: '', osImageURL: '' },
      });
    add(`00-${role}`, ignition({ storage: { files: [file('/etc/NetworkManager/conf.d/99-keyfiles.conf', '[keyfile]\npath=/etc/NetworkManager/system-connections-merged,/etc/NetworkManager/system-connections\n')] } }));
    add(`01-${role}-container-runtime`, ignition({ storage: { files: [file('/etc/crio/crio.conf.d/00-default', COREOS_FILES.crio())] } }));
    add(`01-${role}-kubelet`, ignition({ storage: { files: [file('/etc/kubernetes/kubelet.conf', COREOS_FILES.kubelet())] } }));
    add(`99-${role}-generated-registries`, ignition({ storage: { files: [file('/etc/containers/registries.conf', COREOS_FILES.registries())] } }));
    add(`99-${role}-ssh`, ignition({ passwd: { users: [{ name: 'core', sshAuthorizedKeys: ['ssh-ed25519 AAAAexampleKeyOfTheInstaller admin@workstation'] }] } }), false);
  }
}

/** The operator of another release generates its configs again. */
export function regenerate(ks: KubeState, version: string): void {
  for (const mc of listObjs(ks, 'MachineConfig')) if (mc.metadata.annotations?.[CONTROLLER] && !mc.metadata.name.startsWith('rendered-')) mc.metadata.annotations[CONTROLLER] = controllerVersion(version);
}

// ------------------------------------------------------------------ rendering

/** Why a config can't be rendered. */
function problem(mc: KObj): string | undefined {
  const v = mc.spec?.config?.ignition?.version;
  if (mc.spec?.config && !v) return `parsing Ignition config failed: invalid version. Supported spec versions: ${SUPPORTED}`;
  if (v && !SUPPORTED.split(', ').some((s) => v === `${s}.0`)) return `parsing Ignition config failed: unknown version. Supported spec versions: ${SUPPORTED}`;
  return undefined;
}

function merge(configs: KObj[], version: string): J {
  const files = new Map<string, J>();
  const units = new Map<string, J>();
  const keys: string[] = [];
  const args: string[] = [];
  const extensions = new Set<string>();
  let kernelType = 'default';
  let fips = false;
  for (const mc of configs) {
    const c = mc.spec?.config ?? {};
    for (const f of (c.storage?.files ?? []) as J[]) files.set(f.path, f);
    for (const u of (c.systemd?.units ?? []) as J[]) units.set(u.name, { ...(units.get(u.name) ?? {}), ...u });
    keys.push(...sshKeys(c).filter((k) => !keys.includes(k)));
    args.push(...(mc.spec?.kernelArguments ?? []));
    for (const e of (mc.spec?.extensions ?? []) as string[]) extensions.add(e);
    if (mc.spec?.kernelType) kernelType = mc.spec.kernelType;
    fips ||= !!mc.spec?.fips;
  }
  const by = (k: string) => (a: J, b: J) => (a[k] < b[k] ? -1 : 1);
  return {
    config: ignition({ passwd: { users: [{ name: 'core', sshAuthorizedKeys: keys }] }, storage: { files: [...files.values()].sort(by('path')) }, systemd: { units: [...units.values()].sort(by('name')) } }),
    extensions: [...extensions],
    fips,
    kernelArguments: args,
    kernelType,
    osImageURL: releaseImage(version).replace('ocp-release', 'ocp-v4.0-art-dev'),
  };
}

/** The configs a pool picks, in name order. */
export const configsOf = (ks: KubeState, pool: KObj): KObj[] => listObjs(ks, 'MachineConfig').filter((m) => !m.metadata.name.startsWith('rendered-') && matches(m.metadata.labels, pool.spec.machineConfigSelector));

/** Render the pool's config when something in it changed; the pool's `spec.configuration` names the result. */
export function render(ks: KubeState, pool: KObj, now: number): void {
  const mco = ks.openshift!.mco!;
  const name = pool.metadata.name;
  const all = configsOf(ks, pool);
  const key = `${mco.version} ${all.map((m) => `${m.metadata.name}@${m.metadata.resourceVersion}`).join(' ')}`;
  if (mco.rendered[name] === key) return;
  mco.rendered[name] = key;
  const bad = all.map((m) => [m, problem(m)] as const).find(([, p]) => p);
  if (bad || !all.length) {
    setCondition(pool, now, 'RenderDegraded', true, '', `Failed to render configuration for pool ${name}: ${bad ? bad[1] : `no MachineConfigs found matching selector ${Object.entries(pool.spec.machineConfigSelector?.matchLabels ?? {}).map(([k, v]) => `${k}=${v}`).join(',')}`}`);
    return;
  }
  const spec = merge(all, mco.version);
  const hash = uid(JSON.stringify([name, spec, mco.version, controllerVersion(mco.version)])).replace(/-/g, '');
  const rendered = `rendered-${name}-${hash}`;
  setCondition(pool, now, 'RenderDegraded', false);
  if (!getObj(ks, 'MachineConfig', undefined, rendered)) {
    putObj(ks, { apiVersion: `${GROUP}/v1`, kind: 'MachineConfig', metadata: newMeta(ks, now, rendered, undefined, { annotations: { [CONTROLLER]: controllerVersion(mco.version), [VERSION]: mco.version }, ownerReferences: [ownerRef(pool)] }), spec });
    emit(ks, now, pool, 'Normal', 'RenderedConfigGenerated', `${rendered} successfully generated (release version: ${mco.version}, controller version: ${controllerVersion(mco.version)})`, 'machineconfigcontroller-rendercontroller');
  }
  if (pool.spec.configuration?.name !== rendered) {
    pool.spec.configuration = { name: rendered, source: all.map((m) => ({ apiVersion: `${GROUP}/v1`, kind: 'MachineConfig', name: m.metadata.name })) };
    pool.metadata.generation = (pool.metadata.generation ?? 1) + 1;
  }
}

// ------------------------------------------------------------------ kinds

/** `mode: 0644` is octal for kubectl's YAML reader; ours reads the digits. */
const OCTAL = /^[0-7]{3}$/;

function validateConfig(o: J): string[] {
  const errs: string[] = [];
  for (const [i, f] of ((o.spec?.config?.storage?.files ?? []) as J[]).entries()) {
    if (OCTAL.test(String(f.mode)) && [400, 440, 444, 600, 640, 644, 700, 750, 755].includes(Number(f.mode))) f.mode = parseInt(String(f.mode), 8);
    if (f.contents?.source !== undefined && dataUrl(String(f.contents.source)) === undefined) errs.push(`spec.config.storage.files[${i}].contents.source: opsipelago: only data: URLs are simulated (data:text/plain;charset=utf-8;base64,… or data:,…)`);
  }
  return errs;
}

function validatePool(o: J): string[] {
  o.spec ??= {};
  o.spec.paused ??= false;
  return o.spec.nodeSelector && o.spec.machineConfigSelector ? [] : ['spec: opsipelago: a pool needs a machineConfigSelector and a nodeSelector'];
}

export function registerMachineConfigKinds(): void {
  registerKind({
    info: INFOS[0],
    validate: validateConfig,
    columns: (objs, age) => ({ head: ['NAME', 'GENERATEDBYCONTROLLER', 'IGNITIONVERSION', 'AGE'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, o.metadata.annotations?.[CONTROLLER] ?? '', o.spec?.config?.ignition?.version ?? '', age(o)] })) }),
  });
  registerKind({
    info: INFOS[1],
    validate: validatePool,
    columns: (objs, age) => ({
      head: ['NAME', 'CONFIG', 'UPDATED', 'UPDATING', 'DEGRADED', 'MACHINECOUNT', 'READYMACHINECOUNT', 'UPDATEDMACHINECOUNT', 'DEGRADEDMACHINECOUNT', 'AGE'],
      rows: objs.map((o) => {
        const n = (k: string) => String(o.status?.[k] ?? 0);
        return { obj: o, cells: [o.metadata.name, o.status?.configuration?.name ?? '', ...['Updated', 'Updating', 'Degraded'].map((t) => condition(o, t)?.status ?? ''), n('machineCount'), n('readyMachineCount'), n('updatedMachineCount'), n('degradedMachineCount'), age(o)] };
      }),
    }),
  });
}
