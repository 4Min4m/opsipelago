/**
 * The cron daemon. Simulated time only moves when commands run, so cron catches up: whenever the
 * clock has crossed into a new minute, every job that was due since the last look is run, in order,
 * with the clock set to the moment it would have fired. Jobs come from the users' crontabs
 * (`/var/spool/cron/crontabs/<user>`), `/etc/crontab` and `/etc/cron.d/*`.
 */
import type { ShellLike } from '../shell/types';
import type { SimState } from '../state';
import { Vfs } from '../vfs/vfs';
import { asUser } from '../commands/linux/sudo';
import { fires, parseSchedule, Schedule } from './expr';

export const SPOOL = '/var/spool/cron/crontabs';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Minutes cron will replay after a long jump of the clock (a week, so weekly jobs show up after `sleep 7d`). */
const MAX_CATCH_UP = 10080;

export interface CronJob {
  user: string;
  schedule: Schedule;
  command: string;
  env: Record<string, string>;
}

export interface TabError {
  line: number;
  message: string;
}

/**
 * Parse a crontab. `system` tabs (/etc/crontab, /etc/cron.d) have a user field before the command.
 * Returns the jobs and the lines crontab would reject.
 */
export function parseCrontab(text: string, owner: string | null): { jobs: CronJob[]; errors: TabError[] } {
  const jobs: CronJob[] = [];
  const errors: TabError[] = [];
  const env: Record<string, string> = {};
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const assignment = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (assignment && !/^[\d*@]/.test(line)) {
      env[assignment[1]] = assignment[2].replace(/^(['"])(.*)\1$/, '$2');
      return;
    }
    const parsed = parseSchedule(line);
    if ('error' in parsed) return void errors.push({ line: i + 1, message: parsed.error });
    let command = parsed.rest.trim();
    let user = owner;
    if (owner === null) {
      const m = /^(\S+)\s+(.+)$/.exec(command);
      if (!m) return void errors.push({ line: i + 1, message: 'bad username' });
      [user, command] = [m[1], m[2]];
    }
    if (!command) return void errors.push({ line: i + 1, message: 'bad command' });
    jobs.push({ user: user as string, schedule: parsed.schedule, command, env: { ...env } });
  });
  return { jobs, errors };
}

/** Every job on the machine. Files that do not parse are skipped, as cron does (it logs and ignores them). */
export function allJobs(state: SimState): CronJob[] {
  const vfs = new Vfs(state.fs, { name: 'root', groups: ['root'] }, () => state.clock);
  const jobs: CronJob[] = [];
  const read = (path: string, owner: string | null) => {
    try {
      const parsed = parseCrontab(vfs.readFile(path), owner);
      if (!parsed.errors.length) jobs.push(...parsed.jobs.filter((j) => state.users.some((u) => u.name === j.user)));
    } catch {
      /* unreadable: ignored */
    }
  };
  if (vfs.exists(SPOOL) && vfs.isDir(SPOOL)) for (const user of vfs.readdir(SPOOL).sort()) read(`${SPOOL}/${user}`, user);
  if (vfs.exists('/etc/crontab')) read('/etc/crontab', null);
  if (vfs.exists('/etc/cron.d') && vfs.isDir('/etc/cron.d')) for (const f of vfs.readdir('/etc/cron.d').sort()) if (!f.includes('.')) read(`/etc/cron.d/${f}`, null);
  return jobs;
}

const stamp = (ms: number): string => {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, ' ')} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
};

function log(state: SimState, time: number, pid: number, message: string): void {
  const vfs = new Vfs(state.fs, { name: 'root', groups: ['root'] }, () => time);
  try {
    vfs.writeFile('/var/log/syslog', `${stamp(time)} ${state.hostname} CRON[${pid}]: ${message}\n`, { append: true });
  } catch {
    /* a full disk loses log lines, like the real thing */
  }
  state.systemd?.journal.push({ time, ident: 'CRON', pid, unit: 'cron.service', message, priority: 6 });
}

const running = new WeakSet<object>();

/** Is the cron daemon up? (No systemd, as in a container, means no cron.) */
export function cronActive(state: SimState): boolean {
  return state.systemd?.units['cron.service']?.active === 'active';
}

/**
 * Run the jobs that became due. `spawn` gives a shell for another user of the same machine.
 * Called by the shell after commands; cheap when the minute has not changed.
 */
export function cronTick(state: SimState, spawn: (s: SimState) => ShellLike): void {
  if (state.context || running.has(state.fs)) return;
  const minute = Math.floor(state.clock / 60000);
  const last = state.cronMinute;
  if (last === undefined || !cronActive(state)) {
    // First look, or cron is stopped: nothing is replayed later for the time it was down.
    state.cronMinute = minute;
    return;
  }
  if (minute <= last) return;
  state.cronMinute = minute;
  const jobs = allJobs(state);
  if (!jobs.length) return;
  running.add(state.fs);
  const now = state.clock;
  const saved = { lastExit: state.lastExit, history: state.history.length, log: state.commandLog.length };
  try {
    for (let m = Math.max(last + 1, minute - MAX_CATCH_UP + 1); m <= minute; m++) {
      const due = jobs.filter((j) => fires(j.schedule, new Date(m * 60000)));
      for (const job of due) {
        const at = m * 60000 + 1000;
        state.clock = at;
        const pid = state.nextPid++;
        log(state, at, pid, `(${job.user}) CMD (${job.command})`);
        const as = asUser(state, job.user);
        as.cwd = as.vars.HOME;
        Object.assign(as.vars, { SHELL: '/bin/sh', PATH: '/usr/bin:/bin', ...job.env });
        const r = spawn(as).run(job.command);
        if (r.output.some((c) => c.text.trim())) log(state, at, pid, '(CRON) info (No MTA installed, discarding output)');
      }
    }
  } finally {
    // Cron's own commands are not the learner's: restore the clock and what validators count.
    state.clock = now;
    state.lastExit = saved.lastExit;
    state.history.length = saved.history;
    state.commandLog.length = saved.log;
    running.delete(state.fs);
  }
}
