/** Scoring one exam task against the machine the candidate left behind. */
import type { ExamTask, TaskScore } from './exams';
import type { MissionSession } from './session';
import type { Mission } from './types';
import { brokenGuards, validate } from './validators';

/**
 * How many requirements count. Those that already held at the start (`held`, by index: traffic a policy must keep
 * allowing, a row that must survive) count only once every other one is met, so an untouched task earns nothing.
 */
export function creditedChecks(results: boolean[], held: number[]): number {
  const free = new Set(held);
  const earned = results.filter((ok, i) => ok && !free.has(i)).length;
  const needed = results.length - free.size;
  return needed > 0 && earned < needed ? earned : results.filter(Boolean).length;
}

/**
 * Partial credit: the share of the task's requirements that hold at the end (see `creditedChecks`). `session` is null for
 * a task that was never opened. Broken guards (something the task said to keep) halve the score.
 */
export function scoreTask(task: ExamTask, mission: Mission, session: MissionSession | null): TaskScore {
  const total = mission.validator.checks.length;
  if (!session) return { ...task, passed: 0, total, guardsBroken: 0, fraction: 0 };
  const ctx = session.context();
  const passed = creditedChecks(
    validate(mission.validator, ctx).results.map((r) => r.passed),
    session.heldAtStart,
  );
  const guardsBroken = Math.max(brokenGuards(mission.validator, ctx).length, session.brokenGuardList.length);
  const fraction = total ? (passed / total) * (guardsBroken ? 0.5 : 1) : 0;
  return { ...task, passed, total, guardsBroken, fraction };
}
