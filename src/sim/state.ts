import { sysctlTree } from './sysctlDefaults';
import type { DockerState } from './docker/types';
import type { NetState } from './netsim/types';
import type { GitState } from './git/types';
import type { KubeState } from './kube/types';
import type { ForgeState, ProjectSpec, RegistryState } from './forge/types';
import type { SystemdState } from './systemd/types';
import { makeDir, makeFile } from './vfs/vfs';
import type { DirNode, FsNode } from './vfs/types';
import { DEFAULT_SUDOERS } from './users/defaults';

/**
 * The entire simulated machine as plain serializable data.
 * Missions build one of these (possibly broken on purpose) as their starting point,
 * and validators inspect it afterwards.
 */
export interface SimState {
  hostname: string;
  user: string;
  cwd: string;
  /** Previous directory, for `cd -`. */
  oldCwd?: string;
  fs: DirNode;
  /** Shell variables. Only names in `exported` are visible to `env`. */
  vars: Record<string, string>;
  /** Shell arrays (indexed and associative), apart from scalar `vars`. */
  arrays?: Record<string, ShellArray>;
  exported: string[];
  /** The last minute (clock / 60000) the cron daemon looked at its tables. */
  cronMinute?: number;
  /** Shell functions by name (each one is the parsed body, plain data). */
  functions?: Record<string, unknown>;
  /** The shell's file-creation mask (`umask`); 022 when unset. */
  umask?: number;
  /** Shell aliases (`alias ll='ls -l'`): expanded at the interactive prompt only. */
  aliases?: Record<string, string>;
  users: UserEntry[];
  groups: GroupEntry[];
  processes: Process[];
  nextPid: number;
  disks: Disk[];
  /** Mocked HTTP endpoints for `curl`, keyed by URL without trailing slash. */
  network: Record<string, HttpResponse>;
  lastExit: number;
  /** Raw input lines as typed. */
  history: string[];
  /** Every simple command actually executed (after expansion), for validators. */
  commandLog: CommandLogEntry[];
  /** Fixed clock for deterministic output (ms since epoch). Advances 1s per command line. */
  clock: number;
  /** The simulated Docker engine (absent inside containers). */
  docker?: DockerState;
  /** systemd units, journal and program behaviour (absent inside containers). */
  systemd?: SystemdState;
  /** Network around the machine: DNS data and remote hosts. */
  net?: NetState;
  /** Load, memory and CPU figures for top/free/uptime/vmstat. */
  perf?: PerfState;
  /** The Kubernetes cluster kubectl talks to (created on first use). */
  kube?: KubeState;
  /** Other clusters in the kubeconfig, by context name (`kube` is the active one). */
  kubeClusters?: Record<string, KubeState>;
  /** Git repositories on this machine and the simulated remotes it can reach. */
  git?: GitState;
  /** Resource limits (ulimit). */
  limits?: { nofileSoft: number; nofileHard: number };
  /** GitHub / GitLab around the hosted remotes: settings, CI runs, caches. */
  forge?: ForgeState;
  /** The container registry `docker push` writes to (ghcr.io, docker.io, registry.gitlab.com). */
  registry?: RegistryState;
  /** How each project's simulated toolchain behaves, by package name. */
  projects?: Record<string, ProjectSpec>;
  /** Set on CI runner machines. */
  runner?: { kind: 'github' | 'gitlab' | 'jenkins'; job: string; host: SimState; /** A self-hosted runner: the job runs on the host itself, so `localhost` is the host's. */ selfHosted?: boolean };
  /** Registry logins on this machine (docker login): registry → user. */
  dockerAuths?: Record<string, string>;
  /** Packages installed with apt (name → version); undefined = the base image's defaults. */
  packages?: Record<string, string>;
  /** False until `apt update` has fetched package lists (fresh cloud images); undefined = fetched. */
  aptLists?: boolean;
  /**
   * Extra apt repositories (pkgs.k8s.io on cluster nodes): the versions `apt-get install name=version`
   * can choose, by package, oldest first; `url` is the repository shown by apt-cache.
   */
  aptVersions?: Record<string, { versions: string[]; url: string }>;
  /** Packages marked with `apt-mark hold`. */
  aptHolds?: string[];
  /** AppArmor profiles loaded into the kernel (cluster nodes). */
  apparmor?: string[];
  /** Observability: metric/log models, Prometheus rules and Alertmanager silences. */
  obs?: import('./obs/types').ObsState;
  /** The in-app browser's cookies (logged-in web UIs). */
  browser?: import('./browser').BrowserState;
  /** Grafana's database on this machine (users, data sources, dashboards), created at its first start. */
  grafana?: import('./grafana/types').GrafanaState;
  /** pgAdmin 4's configuration database on this machine (users, registered servers, open connections), from setup-web.sh. */
  pgadmin?: import('./pgadmin/types').PgAdminState;
  /** The mock AWS account (aws CLI, Terraform's aws provider). */
  aws?: import('./aws/types').AwsState;
  /** Ansible runs from this workstation (newest last), for validators. */
  ansible?: { runs: { playbook: string; check: boolean; at: number; recap: Record<string, { ok: number; changed: number; unreachable: number; failed: number; skipped: number }> }[] };
  /** Other machines on the network (servers managed with ssh / Ansible, EC2 instances), by hostname. */
  machines?: Record<string, SimState>;
  /** MLflow tracking stores (local ./mlruns and servers on the network). */
  ml?: import('./ml/types').MlState;
  /** Apache Kafka clusters whose brokers run on the machines. */
  kafka?: import('./kafka/cluster').KafkaState;
  /** Kafbat UI on this machine: its configuration as read at the last start. */
  kafkaUi?: import('./kafka/ui/service').KafkaUiState;
  /** A Jenkins controller (`initialState.jenkins`). */
  jenkins?: import('./ci/jenkins/types').JenkinsState;
  /** PostgreSQL cluster on this machine (created when the server first starts). */
  pg?: import('./pg/types').PgCluster;
  /** Redis on this machine (created when the server first starts). */
  redis?: import('./redis/types').RedisServer;
  /** HashiCorp Vault servers on the network (the vault CLI and curl talk to them). */
  vault?: import('./vault/types').VaultState;
  /** Set on a managed machine: what reaches it and how. */
  machine?: { ip: string; publicIp?: string; up: boolean; sshUsers: string[]; ec2?: string; rds?: string; keyFile?: string; kubeletVersion?: string };
  /** Falco's loaded rules and outputs while the falco service runs (cluster nodes). */
  falco?: import('./falco/engine').FalcoRuntime;
  /** Runtime handlers containerd loaded from /etc/containerd/config.toml when it last started (cluster nodes). */
  containerdRuntimes?: string[];
  /** Block storage: disks, partitions, filesystems, LVM, mounts and swap (the storage pack). */
  storage?: import('./storage/types').StorageState;
  /** The NFS server's export table (what the kernel serves; /etc/exports is only read by exportfs). */
  nfs?: { table: import('./storage/nfs').NfsExport[] };
  /** Set when this state is a container's view of the world (docker exec). */
  context?: ContainerContext;
}

export interface ContainerContext {
  containerId: string;
  containerName: string;
  /** `bash` → `root@abc123:/# `, `sh` → `/ # ` */
  promptStyle: 'bash' | 'sh';
  /** The host machine, for resolving container networking. */
  host: SimState;
  /** Commands this container's image doesn't ship. */
  lacks: string[];
  /** Set when this is a Kubernetes pod (kubectl exec / run): enables cluster DNS. */
  kubePod?: { namespace: string; name: string };
}

export interface UserEntry {
  name: string;
  uid: number;
  gid: number;
  home: string;
  shell: string;
  /** The comment field of /etc/passwd (full name). */
  gecos?: string;
  /** `usermod -L` / `passwd -l`: the account cannot log in. */
  locked?: boolean;
}

export interface GroupEntry {
  name: string;
  gid: number;
  members: string[];
}

/** A bash array: keys are indexes ("0", "1"...) or, with `assoc`, any string. */
export interface ShellArray {
  assoc?: boolean;
  items: Record<string, string>;
}

export interface Process {
  pid: number;
  ppid: number;
  user: string;
  command: string;
  tty: string;
  stat: string;
  cpu: number;
  mem: number;
  vsz: number;
  rss: number;
  start: string;
  time: string;
  /** If true, SIGTERM/SIGINT/SIGHUP are ignored — only SIGKILL works. */
  ignoresTerm?: boolean;
  /** TCP ports this process listens on (for ss/netstat/lsof/curl). */
  ports?: number[];
  /** Addresses a port is bound to (default 0.0.0.0, every interface), e.g. { 5432: ['127.0.0.1'] }. */
  bind?: Record<number, string[]>;
  /** Extra open files shown by lsof -p. */
  files?: string[];
  /** systemd unit that started it. */
  unit?: string;
  /** Certificate (PEM) a TLS server loaded at start. */
  tls?: string;
  /** TLS per port (nginx `listen ... ssl`): port → server name ('' = default) → certificate PEM. */
  tlsPorts?: Record<string, Record<string, string>>;
}

export interface PerfState {
  cpus: number;
  /** Load averages over 1, 5 and 15 minutes. */
  load: [number, number, number];
  uptimeSec: number;
  memTotalKb: number;
  memUsedKb: number;
  memBuffCacheKb: number;
  swapTotalKb: number;
  swapUsedKb: number;
  /** % of CPU time: user, system, idle, iowait. */
  cpu: { us: number; sy: number; id: number; wa: number };
}

export interface Disk {
  filesystem: string;
  mount: string;
  /** Sizes in 1K blocks. */
  size: number;
  /** Used 1K blocks outside the simulated files (the files' own sizes are added on top). */
  used: number;
  /** Total inodes, and inodes used outside the simulated files. */
  inodes?: number;
  inodesUsed?: number;
  /** Filesystem type for mount/df -T (default ext4, tmpfs for tmpfs). */
  fstype?: string;
}

export interface HttpResponse {
  status: number;
  body: string;
  headers?: Record<string, string>;
  /** Extra network latency on the way (Chaos Mesh delay), for curl's timing and -m timeouts. */
  latencyMs?: number;
  /** Server-sent events: the first one leaves after this long, the rest arrive evenly until `latencyMs`. */
  firstMs?: number;
}

export interface CommandLogEntry {
  argv: string[];
  exitCode: number;
  /** Name of the container the command ran in (docker exec), if any. */
  container?: string;
}

export const DEFAULT_CLOCK = Date.UTC(2026, 10, 3, 9, 0, 0);

export type TreeSpec = { [name: string]: string | TreeSpec };

/** Build a directory tree from a compact spec: strings are files, objects are dirs. */
export function buildTree(spec: TreeSpec, owner: string, group: string, mtime: number): DirNode {
  const dir = makeDir(owner, group, mtime);
  for (const [name, value] of Object.entries(spec)) {
    dir.children[name] =
      typeof value === 'string'
        ? makeFile(value, owner, group, mtime)
        : buildTree(value, owner, group, mtime);
  }
  return dir;
}

function setOwner(node: FsNode, owner: string, group: string): void {
  node.owner = owner;
  node.group = group;
  if (node.type === 'dir') for (const c of Object.values(node.children)) setOwner(c, owner, group);
}

export function createDefaultFs(clock = DEFAULT_CLOCK): DirNode {
  const root = buildTree(
    {
      bin: {},
      etc: {
        hostname: 'opsipelago\n',
        'sysctl.conf':
          '#\n# /etc/sysctl.conf - Configuration file for setting system variables\n# See /etc/sysctl.d/ for additional system variables.\n# See sysctl.conf (5) for information.\n#\n\n#kernel.domainname = example.com\n\n# Uncomment the next line to enable packet forwarding for IPv4\n#net.ipv4.ip_forward=1\n\n# Uncomment the next line to enable packet forwarding for IPv6\n#net.ipv6.conf.all.forwarding=1\n',
        'sysctl.d': {
          'README.sysctl':
            'Kernel system variables configuration files\n\nFiles found under the /etc/sysctl.d directory that end with .conf are\nparsed within sysctl(8) at boot time.  If you want to set kernel variables\nyou can either edit /etc/sysctl.conf or make a new file.\n',
        },
        passwd:
          'root:x:0:0:root:/root:/bin/bash\n' +
          'student:x:1000:1000:Student:/home/student:/bin/bash\n' +
          'www-data:x:33:33:www-data:/var/www:/usr/sbin/nologin\n',
        group: 'root:x:0:\nsudo:x:27:student\nwww-data:x:33:\ncrontab:x:101:\ndocker:x:999:student\nstudent:x:1000:\n',
        'os-release': 'NAME="Opsipelago Linux"\nID=opsipelago\nVERSION_ID="1.0"\n',
        hosts: '127.0.0.1\tlocalhost\n127.0.1.1\topsipelago\n::1\tlocalhost ip6-localhost ip6-loopback\n',
        'resolv.conf': '# This is /run/systemd/resolve/stub-resolv.conf managed by systemd-resolved\nnameserver 127.0.0.53\noptions edns0 trust-ad\nsearch .\n',
        sudoers: DEFAULT_SUDOERS,
        'sudoers.d': { README: '# Files in this directory are read by sudo after /etc/sudoers.\n# Names with a dot or ending in ~ are ignored. Always check with: visudo -c\n' },
        systemd: { system: {} },
        security: { 'limits.conf': '# /etc/security/limits.conf\n#<domain>  <type>  <item>  <value>\n' },
      },
      lib: {
        systemd: {
          system: {
            'ssh.service':
              '[Unit]\nDescription=OpenBSD Secure Shell server\nAfter=network.target\n\n[Service]\nExecStart=/usr/sbin/sshd -D\nRestart=on-failure\n\n[Install]\nWantedBy=multi-user.target\n',
            'cron.service':
              '[Unit]\nDescription=Regular background program processing daemon\n\n[Service]\nExecStart=/usr/sbin/cron -f\nRestart=on-failure\n\n[Install]\nWantedBy=multi-user.target\n',
          },
        },
      },
      proc: { sys: sysctlTree() },
      home: {
        student: {
          'notes.txt': 'Welcome to Opsipelago!\nType `help` to list available commands.\n',
          '.gitconfig': '[user]\n\tname = Student\n\temail = student@opsipelago.local\n[init]\n\tdefaultBranch = main\n',
          projects: {},
        },
      },
      root: {},
      tmp: {},
      usr: { bin: {}, sbin: { sshd: '\u007fELF', cron: '\u007fELF' }, local: { bin: {} } },
      var: {
        log: {
          syslog:
            'Nov  3 08:59:01 opsipelago systemd[1]: Started Daily apt download activities.\n' +
            'Nov  3 08:59:30 opsipelago CRON[412]: (root) CMD (run-parts /etc/cron.hourly)\n' +
            'Nov  3 09:00:00 opsipelago sshd[655]: Server listening on 0.0.0.0 port 22.\n',
        },
        www: {},
      },
    },
    'root',
    'root',
    clock,
  );
  const home = (root.children.home as DirNode).children.student;
  setOwner(home, 'student', 'student');
  (root.children.tmp as DirNode).mode = 0o1777;
  (root.children.root as DirNode).mode = 0o700;
  const syslog = ((root.children.var as DirNode).children.log as DirNode).children.syslog;
  syslog.mode = 0o640;
  const etc = root.children.etc as DirNode;
  etc.children.sudoers.mode = 0o440;
  etc.children['sudoers.d'].mode = 0o750;
  (etc.children['sudoers.d'] as DirNode).children.README.mode = 0o440;
  const sbin = (root.children.usr as DirNode).children.sbin as DirNode;
  for (const f of Object.values(sbin.children)) f.mode = 0o755;
  return root;
}

export function createInitialState(overrides: Partial<SimState> = {}): SimState {
  const clock = overrides.clock ?? DEFAULT_CLOCK;
  const base: SimState = {
    hostname: 'opsipelago',
    user: 'student',
    cwd: '/home/student',
    fs: createDefaultFs(clock),
    vars: {
      HOME: '/home/student',
      USER: 'student',
      LOGNAME: 'student',
      SHELL: '/bin/bash',
      PATH: '/usr/local/bin:/usr/bin:/bin',
      PWD: '/home/student',
      LANG: 'C.UTF-8',
      TERM: 'xterm-256color',
      HOSTNAME: 'opsipelago',
    },
    exported: ['HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'PWD', 'LANG', 'TERM'],
    users: [
      { name: 'root', uid: 0, gid: 0, home: '/root', shell: '/bin/bash' },
      { name: 'student', uid: 1000, gid: 1000, home: '/home/student', shell: '/bin/bash' },
      { name: 'www-data', uid: 33, gid: 33, home: '/var/www', shell: '/usr/sbin/nologin' },
    ],
    groups: [
      { name: 'root', gid: 0, members: [] },
      { name: 'sudo', gid: 27, members: ['student'] },
      { name: 'www-data', gid: 33, members: [] },
      { name: 'crontab', gid: 101, members: [] },
      { name: 'docker', gid: 999, members: ['student'] },
      { name: 'student', gid: 1000, members: [] },
    ],
    processes: [
      proc(1, 0, 'root', '/sbin/init', '?', 'Ss', 0.0, 0.1, 167000, 11800, '08:58', '0:01'),
      { ...proc(412, 1, 'root', '/usr/sbin/cron -f', '?', 'Ss', 0.0, 0.0, 6700, 2600, '08:58', '0:00'), unit: 'cron.service' },
      { ...proc(655, 1, 'root', 'sshd: /usr/sbin/sshd -D', '?', 'Ss', 0.0, 0.1, 15400, 9100, '08:58', '0:00'), ports: [22], unit: 'ssh.service' },
      proc(1001, 1, 'student', '-bash', 'pts/0', 'Ss', 0.0, 0.1, 8300, 5200, '09:00', '0:00'),
    ],
    nextPid: 1200,
    disks: [
      { filesystem: '/dev/sda1', mount: '/', size: 20511312, used: 6123448, inodes: 1310720, inodesUsed: 187034 },
      { filesystem: 'tmpfs', mount: '/tmp', size: 1012848, used: 0, inodes: 253212, inodesUsed: 1 },
    ],
    network: {
      'http://example.com': {
        status: 200,
        body: '<!doctype html>\n<html><body><h1>Example Domain</h1></body></html>\n',
        headers: { 'Content-Type': 'text/html; charset=UTF-8' },
      },
    },
    lastExit: 0,
    history: [],
    commandLog: [],
    clock,
    docker: createDockerState(clock),
    systemd: createSystemdState(clock),
    net: createNetState(),
    git: { repos: {}, remotes: {} },
    perf: {
      cpus: 2,
      load: [0.15, 0.1, 0.05],
      uptimeSec: 10 * 86400 + 2 * 3600 + 13 * 60,
      memTotalKb: 4028488,
      memUsedKb: 812344,
      memBuffCacheKb: 1923112,
      swapTotalKb: 2097148,
      swapUsedKb: 0,
      cpu: { us: 3.1, sy: 1.2, id: 95.6, wa: 0.1 },
    },
    limits: { nofileSoft: 1024, nofileHard: 1048576 },
  };
  const state = { ...base, ...overrides };
  refreshProc(state);
  return state;
}

/** systemd with the units the default machine runs (ssh, cron). */
export function createSystemdState(clock = DEFAULT_CLOCK): SystemdState {
  const boot = clock - 120_000;
  const unit = (name: string, pid: number) => ({
    name,
    active: 'active' as const,
    sub: 'running',
    enabled: true,
    mainPid: pid,
    since: boot,
    result: 'success',
    loadedSource: null,
    restarts: 0,
  });
  return {
    units: {
      'ssh.service': unit('ssh.service', 655),
      'cron.service': unit('cron.service', 412),
    },
    journal: [
      { time: boot, ident: 'systemd', pid: 1, unit: 'cron.service', message: 'Started cron.service - Regular background program processing daemon.', priority: 6 },
      { time: boot, ident: 'sshd', pid: 655, unit: 'ssh.service', message: 'Server listening on 0.0.0.0 port 22.', priority: 6 },
      { time: boot, ident: 'systemd', pid: 1, unit: 'ssh.service', message: 'Started ssh.service - OpenBSD Secure Shell server.', priority: 6 },
    ],
    binaries: {
      '/usr/sbin/sshd': { name: 'sshd', listen: 22 },
      '/usr/sbin/cron': { name: 'cron' },
    },
  };
}

/** A small office network: the machine, its gateway and example.com out on the internet. */
export function createNetState(): NetState {
  return {
    interfaces: [
      { name: 'lo', ip: '127.0.0.1', prefix: 8 },
      { name: 'eth0', ip: '10.0.1.15', prefix: 24, mac: '02:42:0a:00:01:0f' },
    ],
    gateway: '10.0.1.1',
    resolver: '127.0.0.53',
    nameservers: ['127.0.0.53', '8.8.8.8', '1.1.1.1'],
    records: [
      { name: 'example.com', type: 'A', value: '93.184.216.34', ttl: 3600 },
      { name: 'example.com', type: 'AAAA', value: '2606:2800:220:1:248:1893:25c8:1946', ttl: 3600 },
      { name: 'www.example.com', type: 'CNAME', value: 'example.com', ttl: 3600 },
      { name: 'example.com', type: 'MX', value: '0 .', ttl: 3600 },
      { name: 'example.com', type: 'TXT', value: '"v=spf1 -all"', ttl: 3600 },
      { name: 'example.com', type: 'NS', value: 'a.iana-servers.net', ttl: 86400 },
      { name: '34.216.184.93.in-addr.arpa', type: 'PTR', value: 'example.com', ttl: 3600 },
    ],
    remotes: [
      { ip: '10.0.1.1', name: '_gateway', up: true, latency: 0.4, services: {} },
      {
        ip: '93.184.216.34',
        name: 'example.com',
        up: true,
        latency: 12.4,
        hops: ['_gateway (10.0.1.1)', '100.64.0.1', 'ae-1.edge1.ams.example-transit.net (72.14.215.85)'],
        services: {
          80: { kind: 'http', body: '<!doctype html>\n<html><body><h1>Example Domain</h1></body></html>\n', headers: { 'Content-Type': 'text/html; charset=UTF-8' } },
          443: { kind: 'tcp' },
        },
      },
    ],
  };
}

/** Regenerate /proc files from the perf figures (call after changing state.perf). */
export function refreshProc(state: SimState): void {
  const p = state.perf;
  const proc = state.fs.children.proc;
  if (!p || !proc || proc.type !== 'dir') return;
  const f = (content: string) => makeFile(content, 'root', 'root', state.clock, 0o444);
  const avail = p.memTotalKb - p.memUsedKb;
  const free = avail - p.memBuffCacheKb;
  const kb = (label: string, v: number) => `${(label + ':').padEnd(16)}${String(v).padStart(8)} kB\n`;
  proc.children.meminfo = f(
    kb('MemTotal', p.memTotalKb) +
      kb('MemFree', Math.max(0, free)) +
      kb('MemAvailable', avail) +
      kb('Buffers', Math.round(p.memBuffCacheKb * 0.05)) +
      kb('Cached', Math.round(p.memBuffCacheKb * 0.95)) +
      kb('SwapTotal', p.swapTotalKb) +
      kb('SwapFree', p.swapTotalKb - p.swapUsedKb),
  );
  const running = state.processes.filter((x) => x.stat.startsWith('R')).length + 1;
  proc.children.loadavg = f(`${p.load.map((l) => l.toFixed(2)).join(' ')} ${running}/${state.processes.length + 60} ${state.nextPid}\n`);
  proc.children.uptime = f(`${p.uptimeSec.toFixed(2)} ${(p.uptimeSec * p.cpus * 0.95).toFixed(2)}\n`);
  proc.children.cpuinfo = f(
    Array.from({ length: p.cpus }, (_, i) => `processor\t: ${i}\nmodel name\t: Opsipelago Virtual CPU @ 2.40GHz\ncpu cores\t: ${p.cpus}\n`).join('\n'),
  );
}

function proc(
  pid: number,
  ppid: number,
  user: string,
  command: string,
  tty: string,
  stat: string,
  cpu: number,
  mem: number,
  vsz: number,
  rss: number,
  start: string,
  time: string,
): Process {
  return { pid, ppid, user, command, tty, stat, cpu, mem, vsz, rss, start, time };
}

/** Deep copy, e.g. to snapshot a mission's initial state. */
export function cloneState(state: SimState): SimState {
  return structuredClone(state);
}

/** A Docker engine with no images or containers, just the built-in networks. */
export function createDockerState(clock = DEFAULT_CLOCK): DockerState {
  const net = (name: string, driver: 'bridge' | 'host' | 'null', subnet: string, id: string) => ({
    id,
    name,
    driver,
    subnet,
    created: clock - 30 * 86_400_000,
    builtin: true,
  });
  return {
    daemonRunning: true,
    images: [],
    containers: [],
    volumes: [],
    networks: [
      net('bridge', 'bridge', '172.17.0', '4f1c2e8a9b7d6c5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e'),
      net('host', 'host', '', '9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b'),
      net('none', 'null', '', '1e2d3c4b5a6f7e8d9c0b1a2f3e4d5c6b7a8f9e0d1c2b3a4f5e6d7c8b9a0f1e2d'),
    ],
    seq: 0,
  };
}
