/**
 * Timer units as time passes: after every command, each active timer whose elapse time has come starts its
 * unit with the clock set to that moment (like the cron daemon), then the clock goes back. Also
 * `systemd-analyze calendar`, the way to try an OnCalendar= expression before writing it.
 */
import type { CommandDef, ShellLike } from '../shell/types';
import type { SimState } from '../state';
import { calendarStamp, CalendarError, nextElapse, normalizeCalendar, parseCalendar } from './calendar';
import { relative } from './commands';
import { Systemd } from './manager';

const running = new WeakSet<object>();

export function timerTick(state: SimState, _spawn: (s: SimState) => ShellLike): void {
  if (state.context || !state.systemd || running.has(state.fs)) return;
  const due = Object.entries(state.systemd.units).some(([n, rt]) => n.endsWith('.timer') && rt.active === 'active' && rt.nextElapse != null && rt.nextElapse <= state.clock);
  if (!due) return;
  running.add(state.fs);
  const saved = { lastExit: state.lastExit, history: state.history.length, log: state.commandLog.length };
  try {
    new Systemd(state).runTimers();
  } finally {
    state.lastExit = saved.lastExit;
    state.history.length = saved.history;
    state.commandLog.length = saved.log;
    running.delete(state.fs);
  }
}

/** `systemd-analyze calendar EXPR... [--iterations=N]` (other verbs say they are not simulated). */
export const systemdAnalyze: CommandDef = {
  name: 'systemd-analyze',
  summary: 'check calendar expressions (systemd-analyze calendar)',
  run(ctx) {
    const [verb, ...rest] = ctx.args;
    if (verb !== 'calendar') {
      ctx.err(`opsipelago: 'systemd-analyze ${verb ?? ''}' is not simulated (supported: calendar)\n`);
      return 1;
    }
    let iterations = 1;
    const exprs: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (a.startsWith('--iterations=')) iterations = Number(a.slice(13));
      else if (a === '--iterations') iterations = Number(rest[++i]);
      else exprs.push(a);
    }
    if (!exprs.length) {
      ctx.err('Too few arguments.\n');
      return 1;
    }
    let code = 0;
    exprs.forEach((e, idx) => {
      let spec;
      try {
        spec = parseCalendar(e);
      } catch (err) {
        if (!(err instanceof CalendarError)) throw err;
        ctx.err(`Failed to parse calendar specification '${e}': Invalid argument\n`);
        code = 1;
        return;
      }
      if (idx) ctx.out('\n');
      ctx.out(`  Original form: ${e}\nNormalized form: ${normalizeCalendar(spec)}\n`);
      let t = ctx.state.clock;
      for (let i = 0; i < Math.max(1, iterations); i++) {
        const n = nextElapse(spec, t);
        if (n === null) {
          ctx.out(`    Next elapse: never\n`);
          break;
        }
        ctx.out(`${i ? `       Iter. #${i + 1}` : '    Next elapse'}: ${calendarStamp(n)}\n`);
        if (!i) ctx.out(`       From now: ${relative(n - ctx.state.clock)} left\n`);
        t = n;
      }
    });
    return code;
  },
};
