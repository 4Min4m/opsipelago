/**
 * EventBridge schedule expressions, `rate(...)` and `cron(...)`: parsing and the next run times. No other imports, so
 * the console's rule form can show the next runs while the learner types.
 */
const MINUTE = 60_000;
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

type Field = (n: number) => boolean;

function cronField(spec: string, min: number, max: number, names?: string[], base = 0): Field | null {
  if (spec === '*' || spec === '?') return () => true;
  const parts = spec.split(',');
  const tests: Field[] = [];
  const val = (s: string) => {
    const i = names?.indexOf(s.toUpperCase()) ?? -1;
    const n = i >= 0 ? i + base : Number(s);
    return Number.isInteger(n) && n >= min && n <= max ? n : NaN;
  };
  for (const p of parts) {
    const m = /^(\*|[A-Za-z0-9]+)(?:-([A-Za-z0-9]+))?(?:\/(\d+))?$/.exec(p);
    if (!m) return null;
    const from = m[1] === '*' ? min : val(m[1]);
    const to = m[2] !== undefined ? val(m[2]) : m[3] !== undefined || m[1] === '*' ? max : from;
    const step = m[3] !== undefined ? Number(m[3]) : 1;
    if (Number.isNaN(from) || Number.isNaN(to) || step < 1) return null;
    tests.push((n) => n >= from && n <= to && (n - from) % step === 0);
  }
  return (n) => tests.some((t) => t(n));
}

export interface Schedule {
  kind: 'rate' | 'cron';
  periodMin?: number;
  match?: (d: Date) => boolean;
}

/** Parse `rate(5 minutes)` or `cron(0 12 * * ? *)` (AWS's six fields); null when invalid. */
export function parseSchedule(expr: string): Schedule | null {
  const r = /^rate\((\d+) (minute|minutes|hour|hours|day|days)\)$/.exec(expr.trim());
  if (r) {
    const n = Number(r[1]);
    if (n < 1 || (n === 1) !== !r[2].endsWith('s')) return null;
    const unit = r[2].startsWith('minute') ? 1 : r[2].startsWith('hour') ? 60 : 1440;
    return { kind: 'rate', periodMin: n * unit };
  }
  const c = /^cron\((.+)\)$/.exec(expr.trim());
  if (!c) return null;
  const f = c[1].trim().split(/\s+/);
  if (f.length !== 6) return null;
  const [mi, h, dom, mon, dow, yr] = f;
  if ((dom === '?') === (dow === '?')) return null;
  const fields = [cronField(mi, 0, 59), cronField(h, 0, 23), cronField(dom, 1, 31), cronField(mon, 1, 12, MONTHS, 1), cronField(dow, 1, 7, DAYS, 1), cronField(yr, 1970, 2199)];
  if (fields.some((x) => !x)) return null;
  const [fm, fh, fd, fmo, fw, fy] = fields as Field[];
  return {
    kind: 'cron',
    match: (d) => fm(d.getUTCMinutes()) && fh(d.getUTCHours()) && fd(d.getUTCDate()) && fmo(d.getUTCMonth() + 1) && fw(d.getUTCDay() + 1) && fy(d.getUTCFullYear()),
  };
}

/** The next `n` run times (ms) after `from`; a rate counts from the moment the rule is saved (`from`). */
export function nextRuns(expr: string, from: number, n = 10): number[] {
  const s = parseSchedule(expr);
  if (!s) return [];
  const start = Math.floor(from / MINUTE) * MINUTE;
  if (s.kind === 'rate') return Array.from({ length: n }, (_, i) => start + (i + 1) * s.periodMin! * MINUTE);
  const out: number[] = [];
  // A cron that runs less than n times in the next 60 days shows fewer dates.
  for (let m = start + MINUTE; out.length < n && m < start + 60 * 1440 * MINUTE; m += MINUTE) if (s.match!(new Date(m))) out.push(m);
  return out;
}
