import { createShell } from '../sim/core';
import type { Shell } from '../sim/shell/shell';
import type { RunResult } from '../sim/shell/types';
import { buildInitialState } from './initialState';
import { walkthroughOffered } from './walkthrough';
import type { Hint, Mission } from './types';
import { brokenGuards, CheckResult, validate, ValidationContext, ValidationResult } from './validators';

export type SessionEvent =
  | { type: 'passed' }
  | { type: 'guardBroken'; result: CheckResult }
  /** One of the mission's checks now holds (the mission as a whole is not done yet). `index` counts from 0. */
  | { type: 'objective'; index: number; result: CheckResult };

export interface SessionStats {
  commands: number;
  par: number;
  hintsUsed: number;
  hintXpCost: number;
  /** Manual "Check" presses that failed. */
  failedChecks: number;
  /** Guards broken (destructive mistakes). */
  mistakes: number;
  /** The worked solution was shown: no bonus XP, the mission counts as assisted. */
  walkthrough?: boolean;
}

/**
 * One attempt at one mission: owns the simulated machine, counts commands,
 * hints and mistakes, and validates the result. Scoring (XP, hearts) builds on
 * the stats exposed here.
 */
export class MissionSession {
  readonly shell: Shell;
  status: 'active' | 'passed' | 'failed' = 'active';
  hintsRevealed = 0;
  failedChecks = 0;
  walkthroughShown = false;
  commands = 0;
  readonly brokenGuardList: CheckResult[] = [];
  lastValidation: ValidationResult | null = null;
  /** The mission's checks as they stand after the last command: the objectives list (never costs a heart). */
  objectives: CheckResult[];
  /** Commands in a row that failed (non-zero exit): three of them offer the stuck panel. */
  failedRuns = 0;
  /** The learner said they are stuck: the walkthrough is offered at once. */
  stuckAsked = false;
  private readonly outputs: string[] = [];
  private readonly brokenGuardIdx = new Set<string>();

  /** Where the learner's own commands start in the shell history (after any setup). */
  private readonly historyStart: number;

  /** Checks (by index) that already held on the untouched machine; exams give no credit for them alone. */
  readonly heldAtStart: number[];

  constructor(readonly mission: Mission) {
    this.shell = createShell(buildInitialState(mission.initialState));
    this.historyStart = this.shell.state.history.length;
    this.objectives = validate(mission.validator, this.ctx()).results;
    this.heldAtStart = this.objectives.flatMap((r, i) => (r.passed ? [i] : []));
  }

  /** The command lines the learner typed in this attempt (for "Report a mistake", when the learner includes them). */
  typedCommands(): string[] {
    return this.shell.state.history.slice(this.historyStart);
  }

  /** What validators look at: the machine and what the learner saw. */
  context(): ValidationContext {
    return this.ctx();
  }

  private ctx(): ValidationContext {
    return { state: this.shell.state, outputs: this.outputs };
  }

  /** Run a command line in the mission's machine and re-evaluate the mission. */
  run(line: string): { result: RunResult; events: SessionEvent[] } {
    const result = this.shell.run(line);
    const events: SessionEvent[] = [];
    if (!line.trim()) return { result, events };
    this.outputs.push(result.output.filter((c) => c.stream === 'stdout').map((c) => c.text).join(''));
    if (this.status !== 'active') return { result, events };
    this.commands++;
    this.failedRuns = result.exitCode === 0 ? 0 : this.failedRuns + 1;
    return { result, events: this.evaluate() };
  }

  /** Re-check the mission without a command (e.g. after saving a file in the editor). */
  reevaluate(): SessionEvent[] {
    return this.status === 'active' ? this.evaluate() : [];
  }

  private evaluate(): SessionEvent[] {
    const events: SessionEvent[] = [];
    const broken = brokenGuards(this.mission.validator, this.ctx());
    for (const g of broken) {
      const key = JSON.stringify(g.check);
      if (this.brokenGuardIdx.has(key)) continue;
      this.brokenGuardIdx.add(key);
      this.brokenGuardList.push(g);
      events.push({ type: 'guardBroken', result: g });
    }
    // A broken guard (e.g. the web server you were told to keep) blocks success until reset.
    const v = validate(this.mission.validator, this.ctx());
    const before = this.objectives;
    this.objectives = v.results;
    if (!v.passed) {
      v.results.forEach((r, index) => {
        if (r.passed && !before[index]?.passed) events.push({ type: 'objective', index, result: r });
      });
    }
    if (v.passed && broken.length === 0) {
      this.status = 'passed';
      this.lastValidation = v;
      events.push({ type: 'passed' });
    }
    return events;
  }

  /** Explicit "Check" button: a failed check counts as a mistake. Broken guards are reported too. */
  check(): ValidationResult {
    const base = validate(this.mission.validator, this.ctx());
    const broken = brokenGuards(this.mission.validator, this.ctx());
    const v: ValidationResult = { passed: base.passed && broken.length === 0, results: [...base.results, ...broken] };
    if (this.status !== 'active') return v; // finished attempts don't change any more
    this.objectives = base.results;
    this.lastValidation = v;
    if (v.passed) this.status = 'passed';
    else this.failedChecks++;
    return v;
  }

  /** End the attempt without success (e.g. out of hearts). */
  fail(): void {
    if (this.status === 'active') this.status = 'failed';
  }

  get revealedHints(): Hint[] {
    return this.mission.hints.slice(0, this.hintsRevealed);
  }

  get hasMoreHints(): boolean {
    return this.status === 'active' && this.hintsRevealed < this.mission.hints.length;
  }

  revealHint(): Hint | undefined {
    if (!this.hasMoreHints) return undefined;
    return this.mission.hints[this.hintsRevealed++];
  }

  /**
   * The walkthrough (the reference solution, step by step) is offered to a learner who is stuck: on a
   * guided mission once every hint is used, otherwise after two failed checks or twice the par in commands.
   */
  get walkthroughAvailable(): boolean {
    return walkthroughOffered({
      active: this.status === 'active' && this.mission.type !== 'quiz',
      shown: this.walkthroughShown,
      hasSolution: !!this.mission.solution?.length,
      hintsTotal: this.mission.hints.length,
      hintsRevealed: this.hintsRevealed,
      failedChecks: this.failedChecks,
      commands: this.commands,
      par: this.mission.par,
      asked: this.stuckAsked,
    });
  }

  /** "I'm stuck": the walkthrough is offered from now on (it still costs the bonus XP). */
  askStuck(): void {
    if (this.status === 'active') this.stuckAsked = true;
  }

  showWalkthrough(): string[] {
    if (this.walkthroughAvailable) this.walkthroughShown = true;
    return this.walkthroughShown ? this.mission.solution ?? [] : [];
  }

  get stats(): SessionStats {
    return {
      commands: this.commands,
      par: this.mission.par,
      hintsUsed: this.hintsRevealed,
      hintXpCost: this.revealedHints.reduce((s, h) => s + h.cost, 0),
      failedChecks: this.failedChecks,
      mistakes: this.brokenGuardList.length,
      ...(this.walkthroughShown ? { walkthrough: true } : {}),
    };
  }
}
