/**
 * Capstone projects: one machine carried through several stages. Each stage has its own task and
 * validator, but they all look at the same evolving `SimState`: the image built in stage 1 is the one
 * the pipeline publishes in stage 2 and the cluster runs in stage 4. The session can be saved and
 * restored (see `capstoneStore.ts`), so a project can be continued another day.
 */
import { createShell } from '../sim/core';
import { PACK_IDS, PackId, withRequired } from '../sim/registry';
import type { Shell } from '../sim/shell/shell';
import type { RunResult } from '../sim/shell/types';
import { decodeSnapshot, encodeSnapshot } from '../sim/snapshot';
import type { SimState } from '../sim/state';
import { packOfCheck } from './checkTypes';
import { buildInitialState, seedPostgres } from './initialState';
import { packsInText } from './packs';
import { SEED_KEYS } from './packTable';
import type { RoadmapId } from './roadmaps';
import type { Check, InitialStateSpec, Validator } from './types';
import { brokenGuards, CheckResult, validate, ValidationResult } from './validators';
import { walkthroughOffered } from './walkthrough';

export interface CapstoneStage {
  id: string;
  title: string;
  /** Markdown: what to achieve in this stage. */
  prompt: string;
  /** Free hints, revealed one by one. */
  hints: string[];
  validator: Validator;
  xp: number;
  /** Hidden commands run when the stage starts (a colleague's push, an outage...). */
  setup?: string[];
  /** SQL and client sessions that appear when the stage starts (as `initialState.postgres`): SQL before `setup`, sessions after it. */
  postgres?: InitialStateSpec['postgres'];
  /** Reference command lines; tested like mission solutions. */
  solution: string[];
  /** Shown once the stage is done. */
  explain?: string;
}

export interface Capstone {
  id: string;
  roadmap?: RoadmapId;
  title: string;
  /** One or two sentences for the list. */
  summary: string;
  /** Markdown shown before the first stage: the scenario. */
  intro: string;
  initialState: InitialStateSpec;
  stages: CapstoneStage[];
}

/** What the list page needs (built at compile time, see `scripts/lesson-index.ts`). */
export interface CapstoneMeta {
  id: string;
  roadmap?: RoadmapId;
  file?: string;
  title: string;
  /** The titles: `stageTitles` in `content/summaries.ts`. */
  stages: { id: string; xp: number }[];
}

/** A saved project: JSON-safe. */
export interface CapstoneSnapshot {
  v: 1;
  capstoneId: string;
  /** Index of the current stage; equals the number of stages once the project is finished. */
  stage: number;
  /** The current stage is solved and waiting for "next stage". */
  stagePassed: boolean;
  hintsRevealed: number;
  /** Failed "Check" presses and whether the walkthrough was opened, for the current stage (absent in older saves). */
  failedChecks?: number;
  walkthroughShown?: boolean;
  outputs: string[];
  state: unknown;
  savedAt: string;
}

function collectPacks(check: Check, into: Set<PackId>): void {
  const pack = packOfCheck(check.type);
  if (pack) into.add(pack);
  if (check.type === 'anyOf') check.checks.forEach((c) => collectPacks(c, into));
  if (check.type === 'not' || check.type === 'onHost' || check.type === 'onCluster') collectPacks(check.check, into);
}

/** Every simulator pack a capstone needs, over all its stages. */
export function packsForCapstone(c: Capstone): PackId[] {
  const packs = new Set<PackId>();
  for (const id of PACK_IDS) if (SEED_KEYS[id].some((k) => c.initialState[k] !== undefined)) packs.add(id);
  const text: string[] = [...(c.initialState.setup ?? [])];
  for (const s of c.stages) {
    if (s.postgres) packs.add('platform');
    for (const check of [...s.validator.checks, ...(s.validator.guards ?? [])]) collectPacks(check, packs);
    text.push(...(s.setup ?? []), ...s.solution, ...s.hints);
  }
  for (const id of packsInText(text.join('\n'))) packs.add(id);
  return withRequired(packs);
}

export type CapstoneEvent = { type: 'stagePassed'; stage: number } | { type: 'guardBroken'; result: CheckResult };

export class CapstoneSession {
  readonly shell: Shell;
  /** Index of the current stage (`stages.length` when everything is done). */
  stage = 0;
  stagePassed = false;
  hintsRevealed = 0;
  failedChecks = 0;
  walkthroughShown = false;
  private outputs: string[] = [];
  private reportedGuards = new Set<string>();

  constructor(
    readonly capstone: Capstone,
    snapshot?: CapstoneSnapshot,
  ) {
    if (snapshot && snapshot.capstoneId === capstone.id && snapshot.v === 1) {
      this.shell = createShell(decodeSnapshot<SimState>(snapshot.state));
      this.stage = Math.min(snapshot.stage, capstone.stages.length);
      this.stagePassed = snapshot.stagePassed;
      this.hintsRevealed = snapshot.hintsRevealed;
      this.failedChecks = snapshot.failedChecks ?? 0;
      this.walkthroughShown = snapshot.walkthroughShown ?? false;
      this.outputs = [...snapshot.outputs];
    } else {
      this.shell = createShell(buildInitialState(capstone.initialState));
      this.beginStage();
    }
  }

  get finished(): boolean {
    return this.stage >= this.capstone.stages.length;
  }

  get current(): CapstoneStage | undefined {
    return this.capstone.stages[this.stage];
  }

  /** Run the stage's hidden setup; the learner starts it with a clean history. */
  private beginStage(): void {
    const stage = this.current;
    this.stagePassed = false;
    this.hintsRevealed = 0;
    this.failedChecks = 0;
    this.walkthroughShown = false;
    this.outputs = [];
    this.reportedGuards.clear();
    const state = this.shell.state;
    if (stage?.postgres) seedPostgres(state, stage.postgres, () => this.runSetup(stage));
    else if (stage) this.runSetup(stage);
    // Checks such as `commandUsed` look at this stage's commands only.
    state.commandLog = [];
  }

  private runSetup(stage: CapstoneStage): void {
    const state = this.shell.state;
    if (stage.setup?.length) {
      const cwd = state.cwd;
      for (const line of stage.setup) {
        const r = this.shell.run(line);
        if (r.exitCode !== 0) throw new Error(`capstone ${this.capstone.id}/${stage.id}: setup command failed (exit ${r.exitCode}): ${line}\n${r.output.map((c) => c.text).join('')}`);
      }
      state.history.splice(-stage.setup.length);
      state.cwd = cwd;
      state.vars.PWD = cwd;
      state.lastExit = 0;
    }
  }

  private ctx() {
    return { state: this.shell.state, outputs: this.outputs };
  }

  private evaluate(): CapstoneEvent[] {
    const stage = this.current;
    if (!stage || this.stagePassed) return [];
    const events: CapstoneEvent[] = [];
    const broken = brokenGuards(stage.validator, this.ctx());
    for (const g of broken) {
      const key = JSON.stringify(g.check);
      if (this.reportedGuards.has(key)) continue;
      this.reportedGuards.add(key);
      events.push({ type: 'guardBroken', result: g });
    }
    if (!broken.length && validate(stage.validator, this.ctx()).passed) {
      this.stagePassed = true;
      events.push({ type: 'stagePassed', stage: this.stage });
    }
    return events;
  }

  /** Run a command line on the project's machine and re-check the current stage. */
  run(line: string): { result: RunResult; events: CapstoneEvent[] } {
    const result = this.shell.run(line);
    if (!line.trim()) return { result, events: [] };
    this.outputs.push(result.output.filter((c) => c.stream === 'stdout').map((c) => c.text).join(''));
    return { result, events: this.evaluate() };
  }

  /** Re-check without a command (after saving a file in the editor). */
  reevaluate(): CapstoneEvent[] {
    return this.evaluate();
  }

  /** The "Check" button: what is met and what is not (guards included). */
  check(): ValidationResult {
    const stage = this.current;
    if (!stage) return { passed: true, results: [] };
    const base = validate(stage.validator, this.ctx());
    const broken = brokenGuards(stage.validator, this.ctx());
    const passed = base.passed && broken.length === 0;
    if (passed) this.stagePassed = true;
    else if (!this.stagePassed) this.failedChecks++;
    return { passed, results: [...base.results, ...broken] };
  }

  /** Offered once every hint is shown or after two failed checks (stages have no par). */
  get walkthroughAvailable(): boolean {
    const stage = this.current;
    return walkthroughOffered({
      active: !!stage && !this.stagePassed,
      shown: this.walkthroughShown,
      hasSolution: !!stage?.solution.length,
      hintsTotal: stage?.hints.length ?? 0,
      hintsRevealed: this.hintsRevealed,
      failedChecks: this.failedChecks,
    });
  }

  showWalkthrough(): string[] {
    if (this.walkthroughAvailable) this.walkthroughShown = true;
    return this.walkthroughShown ? this.current?.solution ?? [] : [];
  }

  revealHint(): string | undefined {
    const stage = this.current;
    if (!stage || this.hintsRevealed >= stage.hints.length) return undefined;
    return stage.hints[this.hintsRevealed++];
  }

  /** Move on once the current stage is solved. Returns false when it is not. */
  advance(): boolean {
    if (!this.stagePassed || this.finished) return false;
    this.stage++;
    if (!this.finished) this.beginStage();
    else this.stagePassed = false;
    return true;
  }

  snapshot(now = new Date()): CapstoneSnapshot {
    return {
      v: 1,
      capstoneId: this.capstone.id,
      stage: this.stage,
      stagePassed: this.stagePassed,
      hintsRevealed: this.hintsRevealed,
      ...(this.failedChecks ? { failedChecks: this.failedChecks } : {}),
      ...(this.walkthroughShown ? { walkthroughShown: true } : {}),
      outputs: [...this.outputs],
      state: encodeSnapshot(this.shell.state),
      savedAt: now.toISOString(),
    };
  }
}
