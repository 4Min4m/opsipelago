/** `crontab` (install, list, edit, remove a user's crontab) and `date`. */
import { findUser } from '../shell/identity';
import type { CommandContext, CommandDef } from '../shell/types';
import { errText } from '../commands/linux/util';
import { Vfs } from '../vfs/vfs';
import { parseCrontab, SPOOL } from './engine';

const TEMPLATE =
  '# Edit this file to introduce tasks to be run by cron.\n#\n' +
  '# m h  dom mon dow   command\n';

/** Install `text` as `user`'s crontab; returns crontab's error output, or null when it was installed. */
function install(ctx: CommandContext, user: string, text: string, source: string): string | null {
  const { errors } = parseCrontab(text, user);
  if (errors.length) return errors.map((e) => `"${source}":${e.line}: ${e.message}\n`).join('') + "errors in crontab file, can't install.\n";
  // The spool belongs to root; crontab itself is setgid, so users can install their own table.
  const vfs = new Vfs(ctx.state.fs, { name: 'root', groups: ['root'] }, () => ctx.state.clock);
  vfs.mkdir(SPOOL, { parents: true });
  vfs.writeFile(`${SPOOL}/${user}`, text.endsWith('\n') || text === '' ? text : text + '\n');
  vfs.chown(`${SPOOL}/${user}`, user, 'crontab');
  vfs.chmod(`${SPOOL}/${user}`, 0o600);
  return null;
}

export const crontab: CommandDef = {
  name: 'crontab',
  summary: "maintain a user's scheduled jobs (-l list, -e edit, -r remove, FILE or - to install)",
  run(ctx) {
    let user = ctx.state.user;
    let action: 'list' | 'edit' | 'remove' | 'install' = 'install';
    let file: string | undefined;
    for (let i = 0; i < ctx.args.length; i++) {
      const a = ctx.args[i];
      if (a === '-u') {
        const name = ctx.args[++i] ?? '';
        if (ctx.state.user !== 'root' && name !== ctx.state.user) {
          ctx.err('must be privileged to use -u\n');
          return 1;
        }
        if (!findUser(ctx.state, name)) {
          ctx.err(`crontab:  user \`${name}' unknown\n`);
          return 1;
        }
        user = name;
      } else if (a === '-l') action = 'list';
      else if (a === '-e') action = 'edit';
      else if (a === '-r') action = 'remove';
      else if (a.startsWith('-') && a !== '-') {
        ctx.err(`crontab: invalid option -- '${a.slice(1)}'\ncrontab: usage error: unrecognized option\nusage:\tcrontab [-u user] file\n\tcrontab [ -u user ] [ -i ] { -e | -l | -r }\n`);
        return 1;
      } else file = a;
    }
    const root = new Vfs(ctx.state.fs, { name: 'root', groups: ['root'] }, () => ctx.state.clock);
    const path = `${SPOOL}/${user}`;
    const current = root.exists(path) ? root.readFile(path) : null;

    if (action === 'list') {
      if (current === null) {
        ctx.err(`no crontab for ${user}\n`);
        return 1;
      }
      ctx.out(current);
      return 0;
    }
    if (action === 'remove') {
      if (current === null) {
        ctx.err(`no crontab for ${user}\n`);
        return 1;
      }
      root.remove(path);
      return 0;
    }
    if (action === 'edit') {
      if (current === null) ctx.note(`no crontab for ${user} - using an empty one\n`);
      ctx.shell.edit({
        display: `crontab (${user})`,
        content: current ?? TEMPLATE,
        editor: 'crontab',
        save: (text) => {
          const problem = install(ctx, user, text, '/tmp/crontab.edit');
          return problem ? problem.trim().split('\n')[0] + " — not installed (fix the line and save again)" : null;
        },
      });
      return 0;
    }
    if (file === undefined) {
      ctx.err('crontab: usage error: file name must be specified for replace\nusage:\tcrontab [-u user] file\n\tcrontab [ -u user ] [ -i ] { -e | -l | -r }\n');
      return 1;
    }
    let text: string;
    if (file === '-') text = ctx.stdin;
    else {
      try {
        text = ctx.vfs.readFile(ctx.resolve(file));
      } catch (e) {
        ctx.err(`${file}: ${errText(e)}\n`);
        return 1;
      }
    }
    const problem = install(ctx, user, text, file === '-' ? '-' : file);
    if (problem) {
      ctx.err(problem);
      return 1;
    }
    return 0;
  },
};

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');

/** strftime, for the conversions scripts actually use. Unknown ones are left as they are. */
export function strftime(format: string, d: Date): string {
  const conv: Record<string, () => string> = {
    Y: () => String(d.getUTCFullYear()),
    y: () => two(d.getUTCFullYear() % 100),
    m: () => two(d.getUTCMonth() + 1),
    d: () => two(d.getUTCDate()),
    e: () => String(d.getUTCDate()).padStart(2, ' '),
    H: () => two(d.getUTCHours()),
    M: () => two(d.getUTCMinutes()),
    S: () => two(d.getUTCSeconds()),
    F: () => `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`,
    T: () => `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`,
    R: () => `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`,
    s: () => String(Math.floor(d.getTime() / 1000)),
    a: () => DAYS[d.getUTCDay()],
    A: () => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getUTCDay()],
    b: () => MONTHS[d.getUTCMonth()],
    u: () => String(d.getUTCDay() || 7),
    w: () => String(d.getUTCDay()),
    j: () => String(Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / 86400000)).padStart(3, '0'),
    Z: () => 'UTC',
    z: () => '+0000',
    n: () => '\n',
    t: () => '\t',
    '%': () => '%',
  };
  return format.replace(/%([A-Za-z%])/g, (whole, c: string) => (conv[c] ? conv[c]() : whole));
}

const UNIT_MS: Record<string, number> = { second: 1000, sec: 1000, minute: 60_000, min: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 };

/** GNU date's relative items: "-1 hour", "+30 minutes", "10 minutes ago", "2 days" (from now). */
function relative(value: string, now: number): number | undefined {
  const m = /^\s*([+-]?\d+)\s*(second|sec|minute|min|hour|day|week)s?(\s+ago)?\s*$/i.exec(value);
  if (!m) return undefined;
  const n = Number(m[1]) * UNIT_MS[m[2].toLowerCase()] * (m[3] ? -1 : 1);
  return now + n;
}

export const date: CommandDef = {
  name: 'date',
  summary: 'print the (simulated) date and time: date, date +%F, date -u, date -d @SECONDS',
  run(ctx) {
    let when = new Date(ctx.state.clock);
    let format = '%a %b %e %T %Z %Y';
    for (let i = 0; i < ctx.args.length; i++) {
      const a = ctx.args[i];
      if (a === '-u' || a === '--utc' || a === '--universal') continue;
      if (a === '-d' || a === '--date' || a.startsWith('--date=')) {
        const value = a.startsWith('--date=') ? a.slice(7) : ctx.args[++i] ?? '';
        const epoch = /^@(-?\d+)$/.exec(value);
        const parsed = epoch ? Number(epoch[1]) * 1000 : relative(value, ctx.state.clock) ?? (value === 'now' ? ctx.state.clock : value === 'yesterday' ? ctx.state.clock - 86400000 : value === 'tomorrow' ? ctx.state.clock + 86400000 : Date.parse(/\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value));
        if (Number.isNaN(parsed)) {
          ctx.err(`date: invalid date ‘${value}’\n`);
          return 1;
        }
        when = new Date(parsed);
      } else if (a === '-I' || a === '--iso-8601') format = '%F';
      else if (/^(-I|--iso-8601=)s(econds)?$/.test(a)) format = '%FT%T+00:00';
      else if (a === '-R') format = '%a, %d %b %Y %T %z';
      else if (a.startsWith('+')) format = a.slice(1);
      else if (a.startsWith('-')) {
        ctx.err(`date: invalid option -- '${a.replace(/^-+/, '')}'\nTry 'date --help' for more information.\n(opsipelago supports: +FORMAT, -u, -d @SECONDS|DATE|yesterday|tomorrow, -I, -Is, -R)\n`);
        return 1;
      } else {
        ctx.err(`date: invalid date ‘${a}’\n`);
        return 1;
      }
    }
    ctx.out(strftime(format, when) + '\n');
    return 0;
  },
};
