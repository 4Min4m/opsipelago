/**
 * A notebook mission: Python cells instead of a terminal. Checks are Python expressions (`pyCheck`)
 * evaluated in the learner's namespace after every run — e.g. `model.score(X_test, y_test) > 0.9` or
 * `df.shape == (150, 5)`. Mirrors MissionSession (status, stats, hints, check), so XP, hearts, recall
 * challenges and the daily mission work the same way. A mission with an `initialState` has that machine and its
 * network behind the notebook (`src/sim/pyhost.ts`): cells reach its servers, and its other checks look at it.
 */
import { createShell } from '../sim/core';
import { pyCall, pyHost } from '../sim/pyhost';
import type { Shell } from '../sim/shell/shell';
import { CellResult, packagesImported, PyNamespace, python } from '../py/runtime';
import { buildInitialState } from './initialState';
import type { SessionEvent, SessionStats } from './session';
import type { Check, Hint, Mission } from './types';
import { runCheck, type CheckResult, type ValidationResult } from './validators';
import { walkthroughOffered } from './walkthrough';

export const describePyCheck = (c: Extract<Check, { type: 'pyCheck' }>): string => c.message ?? `\`${c.expr}\` should be true`;

export class NotebookSession {
  status: 'active' | 'passed' | 'failed' = 'active';
  hintsRevealed = 0;
  failedChecks = 0;
  runs = 0;
  walkthroughShown = false;
  private stuckAsked = false;
  /** The checks as they stood after the last cell: the objectives list, as in a terminal mission. */
  objectives: CheckResult[];

  private constructor(
    readonly mission: Mission,
    private readonly ns: PyNamespace,
    /** The machine the notebook runs on, when the mission has one. */
    private readonly shell: Shell | null,
  ) {
    this.objectives = this.results();
  }

  /** Start Python with the mission's packages, files and hidden setup. */
  static async create(mission: Mission, onStatus?: (line: string) => void): Promise<NotebookSession> {
    const spec = mission.notebook ?? {};
    const py = await python(spec.packages ?? [], onStatus);
    const shell = mission.initialState ? createShell(buildInitialState(mission.initialState)) : null;
    const host = shell && pyHost(shell);
    const ns = new PyNamespace(py, host && ((name, json) => pyCall(host, name, json)));
    if (spec.files) ns.writeFiles(spec.files);
    if (spec.setup) {
      const r = ns.run(spec.setup);
      if (r.error) throw new Error(`notebook setup of '${mission.id}' failed:\n${r.error}`);
    }
    return new NotebookSession(mission, ns, shell);
  }

  private results(): CheckResult[] {
    return this.mission.validator.checks.map((c) =>
      c.type === 'pyCheck' || !this.shell ? { check: c, passed: c.type === 'pyCheck' && this.ns.check(c.expr), message: c.type === 'pyCheck' ? describePyCheck(c) : (c.message ?? c.type) } : runCheck(c, { state: this.shell.state, outputs: [] }),
    );
  }

  /** Run one cell (loading the packages it imports first), then re-check the mission. */
  async run(code: string): Promise<{ result: CellResult; events: SessionEvent[] }> {
    await python(packagesImported(code));
    // A cell takes a second, like a command; what is scheduled on the machine catches up.
    if (code.trim()) this.shell?.run('');
    const result = this.ns.run(code);
    if (this.status !== 'active' || !code.trim()) return { result, events: [] };
    this.runs++;
    this.objectives = this.results();
    if (this.objectives.every((r) => r.passed)) {
      this.status = 'passed';
      return { result, events: [{ type: 'passed' }] };
    }
    return { result, events: [] };
  }

  /** The "Check" button: a failed check counts against the learner. */
  check(): ValidationResult {
    const results = this.results();
    if (this.status === 'active') this.objectives = results;
    const passed = results.every((r) => r.passed);
    if (this.status === 'active') {
      if (passed) this.status = 'passed';
      else this.failedChecks++;
    }
    return { passed, results };
  }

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

  /** Same rule as terminal missions; the solution is the reference cells. */
  get walkthroughAvailable(): boolean {
    return walkthroughOffered({
      active: this.status === 'active',
      shown: this.walkthroughShown,
      hasSolution: !!this.mission.solution?.length,
      hintsTotal: this.mission.hints.length,
      hintsRevealed: this.hintsRevealed,
      failedChecks: this.failedChecks,
      commands: this.runs,
      par: this.mission.par,
      asked: this.stuckAsked,
    });
  }

  /** After a lost boss: "Read the walkthrough" opens it at once. */
  askStuck(): void {
    this.stuckAsked = true;
  }

  showWalkthrough(): string[] {
    if (this.walkthroughAvailable) this.walkthroughShown = true;
    return this.walkthroughShown ? this.mission.solution ?? [] : [];
  }

  get stats(): SessionStats {
    return {
      commands: this.runs,
      par: this.mission.par,
      hintsUsed: this.hintsRevealed,
      hintXpCost: this.revealedHints.reduce((s, h) => s + h.cost, 0),
      failedChecks: this.failedChecks,
      mistakes: 0,
      ...(this.walkthroughShown ? { walkthrough: true } : {}),
    };
  }
}
