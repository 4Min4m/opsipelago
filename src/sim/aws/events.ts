/**
 * Amazon EventBridge scheduled rules on the default event bus: `rate(...)` and `cron(...)` schedules
 * fire their targets (Lambda functions, SNS topics) as simulated time passes (monitor.ts calls
 * `runSchedules` at each minute). A Lambda target needs a resource policy allowing events.amazonaws.com.
 */
import type { SimState } from '../state';
import { ACCOUNT, AwsError, authorize, type Caller } from './api';
import { uuidOf } from './ids';
import { invokeAs } from './lambda';
import { record } from './metrics';
import { parseSchedule } from './schedule';
import { deliver } from './sns';
import type { AwsState } from './types';

export interface Target {
  id: string;
  arn: string;
  input?: string;
}

export interface Rule {
  name: string;
  arn: string;
  region: string;
  schedule?: string;
  state: 'ENABLED' | 'DISABLED';
  description?: string;
  targets: Target[];
  created: number;
  tags: Record<string, string>;
  fired: number;
  failed: number;
  lastFired?: number;
}

export interface EventsState {
  rules: Rule[];
  /** The last minute schedules were evaluated. */
  clock?: number;
}

export { parseSchedule };

export const eventsOf = (aws: AwsState): EventsState => (aws.events ??= { rules: [] });

const MINUTE = 60_000;
export function ruleOf(c: Caller, name: string, op: string): Rule {
  const r = eventsOf(c.aws).rules.find((x) => x.region === c.region && x.name === name);
  if (!r) throw new AwsError('ResourceNotFoundException', `Rule ${name} does not exist on EventBus default.`, op);
  return r;
}

export interface PutRule {
  name: string;
  schedule?: string;
  pattern?: string;
  state?: string;
  description?: string;
  tags?: Record<string, string>;
}

export function putRule(c: Caller, o: PutRule): Rule {
  const op = 'PutRule';
  authorize(c, 'events:PutRule', op);
  if (!/^[\w.-]{1,64}$/.test(o.name)) throw new AwsError('ValidationException', `1 validation error detected: Value '${o.name}' at 'name' failed to satisfy constraint: Member must satisfy regular expression pattern: [\\.\\-_A-Za-z0-9]+`, op);
  if (o.pattern !== undefined) throw new AwsError('ValidationException', 'opsipelago: event patterns are not simulated; use --schedule-expression', op);
  if (!o.schedule) throw new AwsError('ValidationException', 'Parameter(s) ScheduleExpression or EventPattern must be specified.', op);
  if (!parseSchedule(o.schedule)) throw new AwsError('ValidationException', 'Parameter ScheduleExpression is not valid.', op);
  if (o.state && o.state !== 'ENABLED' && o.state !== 'DISABLED') throw new AwsError('ValidationException', `1 validation error detected: Value '${o.state}' at 'state' failed to satisfy constraint: Member must satisfy enum value set: [ENABLED, DISABLED]`, op);
  const s = eventsOf(c.aws);
  const existing = s.rules.find((x) => x.region === c.region && x.name === o.name);
  if (existing) {
    existing.schedule = o.schedule;
    existing.state = (o.state as Rule['state']) ?? 'ENABLED';
    if (o.description !== undefined) existing.description = o.description;
    existing.created = c.state.clock;
    return existing;
  }
  const r: Rule = { name: o.name, arn: `arn:aws:events:${c.region}:${ACCOUNT}:rule/${o.name}`, region: c.region, schedule: o.schedule, state: (o.state as Rule['state']) ?? 'ENABLED', description: o.description, targets: [], created: c.state.clock, tags: o.tags ?? {}, fired: 0, failed: 0 };
  s.rules.push(r);
  return r;
}

export function putTargets(c: Caller, name: string, targets: Target[]): { FailedEntryCount: number; FailedEntries: unknown[] } {
  const op = 'PutTargets';
  authorize(c, 'events:PutTargets', op);
  const r = ruleOf(c, name, op);
  const failed: unknown[] = [];
  for (const t of targets) {
    if (!t.id || !t.arn) throw new AwsError('ValidationException', 'Parameter Targets must contain Id and Arn.', op);
    if (!/^arn:aws:(lambda|sns):/.test(t.arn)) {
      failed.push({ TargetId: t.id, ErrorCode: 'ValidationException', ErrorMessage: 'opsipelago: only Lambda function and SNS topic targets are simulated' });
      continue;
    }
    if (t.input !== undefined) {
      try {
        JSON.parse(t.input);
      } catch {
        throw new AwsError('ValidationException', 'Input is not valid JSON.', op);
      }
    }
    const i = r.targets.findIndex((x) => x.id === t.id);
    if (i >= 0) r.targets[i] = t;
    else r.targets.push(t);
  }
  if (r.targets.length > 5) throw new AwsError('LimitExceededException', 'The requested resource exceeds the maximum number allowed.', op);
  return { FailedEntryCount: failed.length, FailedEntries: failed };
}

export function removeTargets(c: Caller, name: string, ids: string[]) {
  const op = 'RemoveTargets';
  authorize(c, 'events:RemoveTargets', op);
  const r = ruleOf(c, name, op);
  r.targets = r.targets.filter((t) => !ids.includes(t.id));
  return { FailedEntryCount: 0, FailedEntries: [] };
}

export function deleteRule(c: Caller, name: string) {
  const op = 'DeleteRule';
  authorize(c, 'events:DeleteRule', op);
  const s = eventsOf(c.aws);
  const r = s.rules.find((x) => x.region === c.region && x.name === name);
  if (!r) return;
  if (r.targets.length) throw new AwsError('ValidationException', "Rule can't be deleted since it has targets.", op);
  s.rules = s.rules.filter((x) => x !== r);
}

export function setRuleState(c: Caller, name: string, state: Rule['state']) {
  const op = state === 'ENABLED' ? 'EnableRule' : 'DisableRule';
  authorize(c, `events:${op}`, op);
  ruleOf(c, name, op).state = state;
}

export const ruleShape = (r: Rule) => ({ Name: r.name, Arn: r.arn, State: r.state, ...(r.description ? { Description: r.description } : {}), ScheduleExpression: r.schedule, EventBusName: 'default' });
export const targetShape = (t: Target) => ({ Id: t.id, Arn: t.arn, ...(t.input !== undefined ? { Input: t.input } : {}) });

function due(r: Rule, m: number): boolean {
  if (r.state !== 'ENABLED' || !r.schedule) return false;
  const s = parseSchedule(r.schedule);
  if (!s) return false;
  const start = Math.floor(r.created / MINUTE) * MINUTE;
  if (m <= start) return false;
  if (s.kind === 'rate') return ((m - start) / MINUTE) % s.periodMin! === 0;
  return s.match!(new Date(m));
}

function fire(world: SimState, aws: AwsState, r: Rule, at: number): void {
  r.fired++;
  r.lastFired = at;
  record(aws, r.region, 'AWS/Events', 'TriggeredRules', { RuleName: r.name }, 1, at, 'Count');
  const event = { version: '0', id: uuidOf(aws, 'evt'), 'detail-type': 'Scheduled Event', source: 'aws.events', account: ACCOUNT, time: new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z'), region: r.region, resources: [r.arn], detail: {} };
  for (const t of r.targets) {
    const payload = t.input !== undefined ? JSON.parse(t.input) : event;
    let failure: string | null = null;
    if (t.arn.startsWith('arn:aws:lambda:')) failure = invokeAs(world, aws, t.arn, payload, 'events.amazonaws.com', r.arn, 'events');
    else if (t.arn.startsWith('arn:aws:sns:')) failure = deliver(world, aws, t.arn, JSON.stringify(payload)) === null ? 'topic not found' : null;
    record(aws, r.region, 'AWS/Events', failure ? 'FailedInvocations' : 'Invocations', { RuleName: r.name }, 1, at, 'Count');
    if (failure) r.failed++;
  }
}

/** Fire the rules due at each minute in `minutes` (once each). */
export function runSchedules(world: SimState, aws: AwsState): void {
  const s = aws.events;
  if (!s?.rules.length) return;
  const now = Math.floor(world.clock / MINUTE) * MINUTE;
  const from = s.clock === undefined ? now : Math.max(s.clock + MINUTE, now - 86400_000);
  s.clock = now;
  const saved = world.clock;
  try {
    for (let m = from; m <= now; m += MINUTE) {
      world.clock = m;
      for (const r of [...s.rules]) if (due(r, m)) fire(world, aws, r, m);
    }
  } finally {
    world.clock = saved;
  }
}
