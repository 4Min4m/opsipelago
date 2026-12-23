/** Parsing of systemd unit files (the subset of keys Opsipelago simulates). */
import { CalendarError, parseCalendar, parseTimespan } from './calendar';

/** A timer unit's [Timer] section. */
export interface TimerConfig {
  onCalendar: string[];
  /** Monotonic triggers, ms. */
  onBootSec?: number;
  onActiveSec?: number;
  onUnitActiveSec?: number;
  onUnitInactiveSec?: number;
  persistent: boolean;
  /** The unit it activates (default: the timer's name with .service). */
  unit: string;
}

export interface UnitConfig {
  description: string;
  after: string[];
  execStart: string;
  execReload?: string;
  execStartPre?: string;
  type: string;
  user?: string;
  group?: string;
  restart: 'no' | 'always' | 'on-failure' | 'on-abnormal' | 'on-success';
  environment: Record<string, string>;
  environmentFiles: string[];
  workingDirectory?: string;
  limitNofile?: number;
  wantedBy: string[];
  /** Type=oneshot: stay active (exited) after the program finished. */
  remainAfterExit?: boolean;
  timer?: TimerConfig;
  /** Problems systemd logs while loading ("Unknown key name ...", "Missing ExecStart="...). */
  warnings: string[];
  /** Set when systemd refuses to load the unit at all. */
  badSetting?: string;
}

const KNOWN: Record<string, string[]> = {
  Unit: ['Description', 'After', 'Before', 'Requires', 'Wants', 'Documentation'],
  Service: [
    'ExecStart', 'ExecStartPre', 'ExecReload', 'PIDFile', 'ExecStop', 'Type', 'User', 'Group', 'Restart', 'RestartSec', 'Environment',
    'EnvironmentFile', 'WorkingDirectory', 'LimitNOFILE', 'TimeoutStopSec', 'StandardOutput', 'StandardError', 'RemainAfterExit', 'RuntimeDirectory',
  ],
  Timer: ['OnCalendar', 'OnBootSec', 'OnStartupSec', 'OnActiveSec', 'OnUnitActiveSec', 'OnUnitInactiveSec', 'Persistent', 'Unit', 'AccuracySec', 'RandomizedDelaySec', 'WakeSystem', 'FixedRandomDelay'],
  Install: ['WantedBy', 'RequiredBy', 'Alias'],
};

/** Parse `Environment=A=1 "B=two words"` into pairs. */
function envPairs(value: string): [string, string][] {
  const out: [string, string][] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(value))) {
    const item = m[1] ?? m[2] ?? m[3];
    const eq = item.indexOf('=');
    if (eq > 0) out.push([item.slice(0, eq), item.slice(eq + 1)]);
  }
  return out;
}

export function parseUnit(name: string, text: string, path = `/etc/systemd/system/${name}`): UnitConfig {
  const cfg: UnitConfig = {
    description: name,
    after: [],
    execStart: '',
    type: 'simple',
    restart: 'no',
    environment: {},
    environmentFiles: [],
    wantedBy: [],
    warnings: [],
  };
  const timer: Partial<TimerConfig> = {};
  let section = '';
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) return;
    const sec = /^\[(\w+)\]$/.exec(line);
    if (sec) {
      section = sec[1];
      if (!KNOWN[section]) cfg.warnings.push(`${path}:${i + 1}: Unknown section '${section}'. Ignoring.`);
      return;
    }
    const eq = line.indexOf('=');
    if (eq < 0) {
      cfg.warnings.push(`${path}:${i + 1}: Missing '=', ignoring line.`);
      return;
    }
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (!KNOWN[section]?.includes(key)) {
      if (KNOWN[section]) cfg.warnings.push(`${path}:${i + 1}: Unknown key name '${key}' in section '${section}', ignoring.`);
      return;
    }
    switch (key) {
      case 'Description':
        cfg.description = value;
        break;
      case 'After':
        cfg.after.push(...value.split(/\s+/));
        break;
      case 'ExecStart':
        cfg.execStart = value.replace(/^[-@+!]+/, '');
        break;
      case 'ExecStartPre':
        cfg.execStartPre = value.replace(/^[-@+!]+/, '');
        break;
      case 'ExecReload':
        cfg.execReload = value;
        break;
      case 'Type':
        cfg.type = value;
        break;
      case 'User':
        cfg.user = value;
        break;
      case 'Group':
        cfg.group = value;
        break;
      case 'Restart':
        if (['no', 'always', 'on-failure', 'on-abnormal', 'on-success'].includes(value)) cfg.restart = value as UnitConfig['restart'];
        else cfg.warnings.push(`${path}:${i + 1}: Failed to parse service restart specifier, ignoring: ${value}`);
        break;
      case 'Environment':
        for (const [k, v] of envPairs(value)) cfg.environment[k] = v;
        break;
      case 'EnvironmentFile':
        cfg.environmentFiles.push(value);
        break;
      case 'WorkingDirectory':
        cfg.workingDirectory = value;
        break;
      case 'LimitNOFILE': {
        const n = value === 'infinity' ? Infinity : Number(value.split(':').pop());
        if (Number.isFinite(n) || n === Infinity) cfg.limitNofile = n;
        else cfg.warnings.push(`${path}:${i + 1}: Invalid resource value, ignoring: LimitNOFILE=${value}`);
        break;
      }
      case 'WantedBy':
        cfg.wantedBy.push(...value.split(/\s+/));
        break;
      case 'RemainAfterExit':
        cfg.remainAfterExit = /^(yes|true|on|1)$/i.test(value);
        break;
      case 'OnCalendar':
        timer.onCalendar ??= [];
        if (!value) timer.onCalendar = [];
        else {
          try {
            parseCalendar(value);
            timer.onCalendar.push(value);
          } catch (e) {
            if (!(e instanceof CalendarError)) throw e;
            cfg.warnings.push(`${path}:${i + 1}: Failed to parse calendar specification, ignoring: ${value}`);
          }
        }
        break;
      case 'OnBootSec':
      case 'OnStartupSec':
      case 'OnActiveSec':
      case 'OnUnitActiveSec':
      case 'OnUnitInactiveSec': {
        const ms = parseTimespan(value);
        if (ms === null) cfg.warnings.push(`${path}:${i + 1}: Failed to parse timer value, ignoring: ${value}`);
        else timer[key === 'OnStartupSec' ? 'onBootSec' : (`o${key.slice(1, -3)}Sec` as 'onBootSec')] = ms;
        break;
      }
      case 'Persistent':
        timer.persistent = /^(yes|true|on|1)$/i.test(value);
        break;
      case 'Unit':
        timer.unit = value;
        break;
    }
  });
  if (name.endsWith('.timer')) {
    cfg.timer = { onCalendar: timer.onCalendar ?? [], persistent: timer.persistent ?? false, unit: timer.unit ?? name.replace(/\.timer$/, '.service'), ...pick(timer) };
    if (!cfg.timer.onCalendar.length && [timer.onBootSec, timer.onActiveSec, timer.onUnitActiveSec, timer.onUnitInactiveSec].every((v) => v === undefined)) {
      cfg.badSetting = `${name}: Timer unit lacks value setting. Refusing.`;
    }
    return cfg;
  }
  if (!cfg.execStart) {
    cfg.badSetting = `${name}: Service has no ExecStart=, ExecStop=, or SuccessAction=. Refusing.`;
  } else if (!cfg.execStart.startsWith('/')) {
    cfg.badSetting = `${name}: Neither a valid executable name nor an absolute path: ${cfg.execStart.split(/\s+/)[0]}`;
  }
  return cfg;
}

function pick(t: Partial<TimerConfig>): Partial<TimerConfig> {
  const out: Partial<TimerConfig> = {};
  for (const k of ['onBootSec', 'onActiveSec', 'onUnitActiveSec', 'onUnitInactiveSec'] as const) if (t[k] !== undefined) out[k] = t[k];
  return out;
}

/** "nginx" → "nginx.service"; other suffixes are kept. */
export function unitName(n: string): string {
  // Ubuntu's nfs-kernel-server.service is an alias.
  if (/^nfs-kernel-server(\.service)?$/.test(n)) return 'nfs-server.service';
  return /\.(service|socket|timer|target|mount)$/.test(n) ? n : `${n}.service`;
}
