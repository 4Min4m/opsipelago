/**
 * systemd calendar events (systemd.time(7)), as `OnCalendar=` and `systemd-analyze calendar` read them:
 * `[weekdays] [[year-]month-day] [hour:minute[:second]]`, each field `*`, a number, a list (`1,15`), a range
 * (`1..5`) or a repetition (`0/15`, `*-*-1/2`), plus the shorthands (`daily`, `weekly`...). Times are UTC.
 */

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const LONG_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const SHORTHANDS: Record<string, string> = {
  minutely: '*-*-* *:*:00',
  hourly: '*-*-* *:00:00',
  daily: '*-*-* 00:00:00',
  monthly: '*-*-01 00:00:00',
  weekly: 'Mon *-*-* 00:00:00',
  yearly: '*-01-01 00:00:00',
  annually: '*-01-01 00:00:00',
  quarterly: '*-01,04,07,10-01 00:00:00',
  semiannually: '*-01,07-01 00:00:00',
};

/** One field: `null` = any value; otherwise its parts as written (for the normalized form) and the values. */
interface Field {
  any: boolean;
  text: string;
  values: Set<number> | null;
}

export interface CalendarSpec {
  /** Allowed weekdays (0 = Sunday); null = any. */
  weekdays: Set<number> | null;
  weekdayText: string;
  year: Field;
  month: Field;
  day: Field;
  hour: Field;
  minute: Field;
  second: Field;
}

export class CalendarError extends Error {}

function field(text: string, min: number, max: number, width: number): Field {
  if (text === '*') return { any: true, text: '*', values: null };
  const values = new Set<number>();
  const parts: string[] = [];
  for (const part of text.split(',')) {
    let m: RegExpExecArray | null;
    if ((m = /^(\*|\d+)\/(\d+)$/.exec(part))) {
      const start = m[1] === '*' ? min : Number(m[1]);
      const step = Number(m[2]);
      if (!step || start < min || start > max) throw new CalendarError(part);
      for (let v = start; v <= max; v += step) values.add(v);
      parts.push(`${String(start).padStart(width, '0')}/${step}`);
    } else if ((m = /^(\d+)\.\.(\d+)$/.exec(part))) {
      const [a, b] = [Number(m[1]), Number(m[2])];
      if (a > b || a < min || b > max) throw new CalendarError(part);
      for (let v = a; v <= b; v++) values.add(v);
      parts.push(`${String(a).padStart(width, '0')}..${String(b).padStart(width, '0')}`);
    } else if (/^\d+$/.test(part)) {
      const v = Number(part);
      if (v < min || v > max) throw new CalendarError(part);
      values.add(v);
      parts.push(String(v).padStart(width, '0'));
    } else throw new CalendarError(part);
  }
  return { any: false, text: parts.join(','), values };
}

function weekday(name: string): number {
  const n = name.toLowerCase();
  const i = LONG_DAYS.findIndex((d) => d === n || d.slice(0, 3) === n);
  if (i < 0) throw new CalendarError(name);
  return i;
}

function weekdays(text: string): { set: Set<number>; text: string } {
  const set = new Set<number>();
  for (const part of text.split(',')) {
    const r = /^([A-Za-z]+)\.\.([A-Za-z]+)$/.exec(part) ?? /^([A-Za-z]+)-([A-Za-z]+)$/.exec(part);
    if (r) {
      // Monday-first ranges, as systemd counts them (Sat..Sun wraps nowhere: Mon=1 ... Sun=7).
      const a = (weekday(r[1]) + 6) % 7;
      const b = (weekday(r[2]) + 6) % 7;
      if (a > b) throw new CalendarError(part);
      for (let v = a; v <= b; v++) set.add((v + 1) % 7);
    } else set.add(weekday(part));
  }
  // Normalized: Monday first, consecutive runs of three or more as ranges.
  const order = [1, 2, 3, 4, 5, 6, 0].filter((d) => set.has(d));
  const out: string[] = [];
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && (order[j + 1] - order[j] + 7) % 7 === 1 && order[j + 1] !== 1) j++;
    if (j - i >= 2) out.push(`${DAY_NAMES[order[i]]}..${DAY_NAMES[order[j]]}`);
    else for (let k = i; k <= j; k++) out.push(DAY_NAMES[order[k]]);
    i = j + 1;
  }
  return { set, text: out.join(',') };
}

/** Parse a calendar event; throws CalendarError on anything systemd would refuse. */
export function parseCalendar(input: string): CalendarSpec {
  let text = input.trim();
  const short = SHORTHANDS[text.toLowerCase()];
  if (short) text = short;
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length && /^(UTC|GMT|Z)$/i.test(tokens[tokens.length - 1])) tokens.pop();
  if (!tokens.length || tokens.length > 3) throw new CalendarError(input);
  let wd: { set: Set<number>; text: string } | null = null;
  if (/^[A-Za-z]/.test(tokens[0])) wd = weekdays(tokens.shift()!);
  let date = '*-*-*';
  let time = '00:00:00';
  for (const t of tokens) {
    if (t.includes(':')) time = t;
    else if (t.includes('-')) date = t;
    else throw new CalendarError(input);
  }
  if (!tokens.some((t) => t.includes(':')) && !tokens.some((t) => t.includes('-')) && !wd) throw new CalendarError(input);
  const d = date.split('-');
  if (d.length === 2) d.unshift('*');
  if (d.length !== 3) throw new CalendarError(input);
  const tm = time.split(':');
  if (tm.length === 2) tm.push('00');
  if (tm.length !== 3) throw new CalendarError(input);
  try {
    return {
      weekdays: wd?.set ?? null,
      weekdayText: wd?.text ?? '',
      year: field(d[0], 1970, 2199, 4),
      month: field(d[1], 1, 12, 2),
      day: field(d[2], 1, 31, 2),
      hour: field(tm[0], 0, 23, 2),
      minute: field(tm[1], 0, 59, 2),
      second: field(tm[2], 0, 59, 2),
    };
  } catch {
    throw new CalendarError(input);
  }
}

/** systemd's normalized form, e.g. `Mon..Fri *-*-* 09:00:00`. */
export function normalizeCalendar(s: CalendarSpec): string {
  const date = `${s.year.text}-${s.month.text}-${s.day.text}`;
  const time = `${s.hour.text}:${s.minute.text}:${s.second.text}`;
  return `${s.weekdayText ? s.weekdayText + ' ' : ''}${date} ${time}`;
}

const has = (f: Field, v: number) => f.any || f.values!.has(v);
const range = (f: Field, min: number, max: number) => (f.any ? Array.from({ length: max - min + 1 }, (_, i) => min + i) : [...f.values!].sort((a, b) => a - b));

/** The first time strictly after `after` (ms) that matches, or null within ten years. */
export function nextElapse(s: CalendarSpec, after: number): number | null {
  const start = new Date(after);
  const day0 = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
  const hours = range(s.hour, 0, 23);
  const minutes = range(s.minute, 0, 59);
  const seconds = range(s.second, 0, 59);
  for (let i = 0; i < 3660; i++) {
    const dayMs = day0 + i * 86_400_000;
    const d = new Date(dayMs);
    if (!has(s.year, d.getUTCFullYear()) || !has(s.month, d.getUTCMonth() + 1) || !has(s.day, d.getUTCDate())) continue;
    if (s.weekdays && !s.weekdays.has(d.getUTCDay())) continue;
    for (const h of hours)
      for (const m of minutes)
        for (const sec of seconds) {
          const t = dayMs + ((h * 60 + m) * 60 + sec) * 1000;
          if (t > after) return t;
        }
  }
  return null;
}

/** "Wed 2026-11-04 02:30:00 UTC" */
export function calendarStamp(ms: number): string {
  const d = new Date(ms);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())} UTC`;
}

/**
 * A time span as systemd reads it (`OnBootSec=5min`, `OnUnitActiveSec=1h 30min`, a bare number = seconds), in ms;
 * null when it does not parse.
 */
export function parseTimespan(text: string): number | null {
  const units: Record<string, number> = {
    us: 0.001, usec: 0.001, ms: 1, msec: 1, s: 1000, sec: 1000, second: 1000, seconds: 1000,
    m: 60_000, min: 60_000, minute: 60_000, minutes: 60_000, h: 3_600_000, hr: 3_600_000, hour: 3_600_000, hours: 3_600_000,
    d: 86_400_000, day: 86_400_000, days: 86_400_000, w: 604_800_000, week: 604_800_000, weeks: 604_800_000,
  };
  const t = text.trim();
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t) * 1000;
  let total = 0;
  let rest = t.replace(/\s+/g, '');
  if (!rest) return null;
  while (rest) {
    const m = /^(\d+(?:\.\d+)?)([a-z]+)/.exec(rest);
    if (!m || units[m[2]] === undefined) return null;
    total += Number(m[1]) * units[m[2]];
    rest = rest.slice(m[0].length);
  }
  return total;
}
