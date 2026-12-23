/**
 * Command registry. The Linux core is always there; the bigger simulators come in packs that the
 * app loads on demand (see `src/game/packs.ts`), so a Linux lesson doesn't download Kubernetes.
 * Tests and tools import `src/sim/index.ts`, which registers every pack.
 */
import type { CommandDef, ShellLike } from './shell/types';
import type { SimState } from './state';

export type PackId = 'git' | 'docker' | 'kube' | 'cloud' | 'ops' | 'ml' | 'platform' | 'storage';

export const PACK_IDS: PackId[] = ['git', 'docker', 'kube', 'cloud', 'ops', 'ml', 'platform', 'storage'];

/** Packs a pack needs (its simulators call into theirs). */
export const PACK_REQUIRES: Record<PackId, PackId[]> = {
  git: [],
  docker: ['git'],
  kube: ['docker', 'git'],
  cloud: ['git'],
  ops: ['kube', 'docker', 'git', 'cloud'],
  ml: ['docker', 'git'],
  platform: [],
  storage: [],
};

/** The commands each pack provides: known before the pack is loaded, so typing one can load it. */
export const PACK_COMMANDS: Record<PackId, string[]> = {
  git: ['git'],
  docker: ['docker'],
  kube: ['kubectl', 'oc', 'tkn', 'htpasswd', 'chroot', 'helm', 'gh', 'glab', 'npm', 'node', 'java', 'argocd', 'istioctl', 'kustomize', 'falco', 'cmctl', 'kyverno', 'etcdctl', 'etcdutl', 'crictl', 'kubeadm', 'apparmor_parser', 'aa-status'],
  cloud: ['ansible', 'ansible-playbook', 'ansible-inventory', 'aws', 'terraform', 'packer'],
  ml: ['python3', 'mlflow', 'dvc'],
  platform: ['vault', 'psql', 'pg_dump', 'pg_restore', 'createdb', 'dropdb', 'createuser', 'pg_lsclusters', 'pg_isready', 'pg_basebackup', 'pg_ctl', 'pg_ctlcluster', 'setup-web.sh', 'kafka-topics.sh', 'kafka-console-producer.sh', 'kafka-console-consumer.sh', 'kafka-consumer-groups.sh', 'kafka-configs.sh', 'redis-cli', 'redis-server'],
  storage: ['parted', 'fdisk', 'partprobe', 'wipefs', 'mkfs', 'mkfs.ext4', 'mkfs.xfs', 'mke2fs', 'mkfs.ext2', 'mkfs.ext3', 'mkfs.btrfs', 'mkfs.vfat', 'mkswap', 'swapon', 'swapoff', 'blkid', 'resize2fs', 'e2fsck', 'xfs_growfs', 'e2label', 'fallocate', 'dd', 'umount', 'findmnt', 'mdadm', 'update-initramfs', 'cryptsetup', 'cryptdisks_start', 'cryptdisks_stop', 'exportfs', 'showmount', 'pvcreate', 'pvs', 'pvdisplay', 'pvremove', 'vgcreate', 'vgextend', 'vgs', 'vgdisplay', 'vgremove', 'lvcreate', 'lvextend', 'lvresize', 'lvreduce', 'lvs', 'lvdisplay', 'lvremove', 'vgreduce', 'pvmove', 'lvconvert', 'vgrename', 'lvrename', 'vgchange', 'lvchange'],
  ops: ['promtool', 'amtool', 'logcli', 'otelcol-contrib', 'openssl', 'update-ca-certificates', 'trivy', 'syft', 'cosign', 'gitleaks', 'ufw', 'sshd', 'crossplane', 'grafana', 'grafana-cli', 'grafana-server', 'certbot'],
};

/** Something that follows simulated time (the cron daemon): called after commands with a way to run a shell as another user. */
export type Tick = (state: SimState, spawn: (state: SimState) => ShellLike) => void;
const ticks: Tick[] = [];

export function registerTick(tick: Tick): void {
  if (!ticks.includes(tick)) ticks.push(tick);
}

export function runTicks(state: SimState, spawn: (state: SimState) => ShellLike): void {
  for (const tick of ticks) tick(state, spawn);
}

const core: CommandDef[] = [];
const packs = new Map<PackId, CommandDef[]>();
/** When set (tests), only these packs count as loaded. */
let only: Set<PackId> | null = null;

export function registerCore(defs: CommandDef[]): void {
  core.push(...defs);
}

export function registerPack(id: PackId, defs: CommandDef[]): void {
  packs.set(id, defs);
}

export function isPackLoaded(id: PackId): boolean {
  return packs.has(id) && (!only || only.has(id));
}

/** Every command available now: the core plus the loaded packs. */
export function allCommands(): CommandDef[] {
  return [...core, ...PACK_IDS.filter(isPackLoaded).flatMap((id) => packs.get(id) ?? [])];
}

export function packOfCommand(name: string): PackId | undefined {
  return PACK_IDS.find((id) => PACK_COMMANDS[id].includes(name));
}

/** `ids` plus everything they require, in load order. */
export function withRequired(ids: Iterable<PackId>): PackId[] {
  const want = new Set<PackId>();
  const add = (id: PackId) => {
    PACK_REQUIRES[id].forEach(add);
    want.add(id);
  };
  for (const id of ids) add(id);
  return PACK_IDS.filter((id) => want.has(id));
}

/** Run `fn` as if only `ids` (and what they require) were loaded. For tests of on-demand loading. */
export function withOnlyPacks<T>(ids: PackId[], fn: () => T): T {
  const before = only;
  only = new Set(withRequired(ids));
  try {
    return fn();
  } finally {
    only = before;
  }
}
