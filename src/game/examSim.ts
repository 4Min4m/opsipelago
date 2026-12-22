/**
 * Exam simulators: one machine for the whole sitting, as in the real Kubernetes exams. Several
 * clusters sit in the kubeconfig; each task names the context it is about, and its checks are
 * evaluated against that cluster. Tasks carry a weight (their share of the score, summing to 100),
 * there is no feedback while the clock runs, and the report shows every task's reference solution.
 */
import { createShell } from '../sim/core';
import { onContext } from '../sim/kubeContext';
import { findMachine, machineShell } from '../sim/machines';
import { loginAs } from '../sim/machines/ssh';
import { PACK_IDS, PackId, withRequired } from '../sim/registry';
import type { Shell } from '../sim/shell/shell';
import type { RunResult } from '../sim/shell/types';
import { decodeSnapshot, encodeSnapshot } from '../sim/snapshot';
import type { SimState } from '../sim/state';
import { packOfCheck } from './checkTypes';
import { buildInitialState } from './initialState';
import { packsInText } from './packs';
import { SEED_KEYS } from './packTable';
import type { RoadmapId } from './roadmaps';
import type { Check, InitialStateSpec, Validator } from './types';
import { brokenGuards, runCheck } from './validators';

export interface ExamSimTask {
  id: string;
  title: string;
  /** kubeconfig context the task is about (its checks run against that cluster). */
  context?: string;
  /** Or the server the task is about (`ssh <host>`): its setup lines run there, as root. */
  host?: string;
  /** Share of the exam's score (all tasks add up to 100). */
  weight: number;
  /** The exam domain (for the report), e.g. "Troubleshooting". */
  domain: string;
  /** Markdown. */
  prompt: string;
  /** Hidden commands run when the exam starts (after `kubectl config use-context <context>`). */
  setup?: string[];
  validator: Validator;
  /** Reference command lines; tested like mission solutions, and shown in the report. */
  solution: string[];
  /** Markdown shown in the report. */
  explain?: string;
}

export interface ExamSim {
  id: string;
  roadmap?: RoadmapId;
  title: string;
  modelledOn: string;
  summary: string;
  /** Markdown shown before the start: the rules and the environment. */
  intro: string;
  minutes: number;
  passPercent: number;
  /** XP for a perfect score; improving the best score earns the difference. */
  xp: number;
  initialState: InitialStateSpec;
  tasks: ExamSimTask[];
}

/** What the list page needs (built at compile time, see `scripts/lesson-index.ts`). */
export interface ExamSimMeta {
  id: string;
  roadmap?: RoadmapId;
  file?: string;
  title: string;
  modelledOn: string;
  summary: string;
  minutes: number;
  passPercent: number;
  xp: number;
  tasks: number;
}

export interface ExamSimTaskScore {
  id: string;
  title: string;
  domain: string;
  weight: number;
  passed: number;
  total: number;
  guardsBroken: number;
  /** 0..1 */
  fraction: number;
  /** weight × fraction, rounded to one decimal. */
  points: number;
}

export interface ExamSimResult {
  examId: string;
  /** 0..100, rounded. */
  percent: number;
  passed: boolean;
  elapsedMs: number;
  tasks: ExamSimTaskScore[];
  domains: { domain: string; percent: number }[];
}

/** A saved sitting (JSON-safe), so a two-hour exam survives a reload. */
export interface ExamSimSnapshot {
  v: 1;
  examId: string;
  startedAt: number;
  flagged: string[];
  notes: string;
  outputs: string[];
  /** Per task, the checks that already held when the sitting started. */
  baseline?: Record<string, number[]>;
  state: unknown;
  savedAt: string;
  /** Time on the clock so far. Saves from before the clock could pause leave it out: their time ran on the wall clock. */
  usedMs?: number;
}

/**
 * A few bytes saved every few seconds next to the (large) sitting snapshot, so the time used is known to within
 * seconds when the tab closes: the clock stops while the page is gone.
 */
export interface ExamSimClock {
  examId: string;
  startedAt: number;
  usedMs: number;
  at: number;
}

/** Time already used by a saved sitting: the newer of its snapshot and its clock record. */
export function savedUsedMs(snapshot: ExamSimSnapshot, clock: ExamSimClock | null, now = Date.now()): number {
  const fromSnapshot = snapshot.usedMs ?? now - snapshot.startedAt;
  const fromClock = clock && clock.examId === snapshot.examId && clock.startedAt === snapshot.startedAt ? clock.usedMs : 0;
  return Math.max(fromSnapshot, fromClock);
}

function collectPacks(check: Check, into: Set<PackId>): void {
  const pack = packOfCheck(check.type);
  if (pack) into.add(pack);
  if (check.type === 'anyOf') check.checks.forEach((c) => collectPacks(c, into));
  if (check.type === 'not' || check.type === 'onHost' || check.type === 'onCluster') collectPacks(check.check, into);
}

export function packsForExamSim(e: ExamSim): PackId[] {
  const packs = new Set<PackId>();
  for (const id of PACK_IDS) if (SEED_KEYS[id].some((k) => e.initialState[k] !== undefined)) packs.add(id);
  const text: string[] = [...(e.initialState.setup ?? [])];
  for (const t of e.tasks) {
    for (const check of [...t.validator.checks, ...(t.validator.guards ?? [])]) collectPacks(check, packs);
    text.push(...(t.setup ?? []), ...t.solution);
  }
  for (const id of packsInText(text.join('\n'))) packs.add(id);
  return withRequired(packs);
}

export class ExamSimSession {
  readonly shell: Shell;
  startedAt: number;
  flagged = new Set<string>();
  notes = '';
  private outputs: string[] = [];
  /** Time on the clock before `runningSince`. */
  private usedMs = 0;
  /** When the clock last started; null while the sitting is paused. */
  private runningSince: number | null;
  /**
   * Checks that already held when the sitting started (traffic that a policy must keep allowing, a
   * Deployment that must survive): they only count once the task's other requirements are met, so an
   * untouched task scores nothing.
   */
  private baseline: Record<string, number[]> = {};

  constructor(
    readonly exam: ExamSim,
    snapshot?: ExamSimSnapshot,
    now = Date.now(),
    clock: ExamSimClock | null = null,
  ) {
    this.runningSince = now;
    if (snapshot && snapshot.examId === exam.id && snapshot.v === 1) {
      this.shell = createShell(decodeSnapshot<SimState>(snapshot.state));
      this.startedAt = snapshot.startedAt;
      this.flagged = new Set(snapshot.flagged);
      this.notes = snapshot.notes;
      this.outputs = [...snapshot.outputs];
      this.baseline = snapshot.baseline ?? {};
      this.usedMs = savedUsedMs(snapshot, clock, now);
    } else {
      this.shell = createShell(buildInitialState(exam.initialState));
      this.startedAt = now;
      this.prepare();
      for (const t of exam.tasks) this.baseline[t.id] = this.checkResults(t).flatMap((ok, i) => (ok ? [i] : []));
    }
  }

  /** Run every task's hidden setup in its context, then hand over a clean terminal on the first context. */
  private prepare(): void {
    const state = this.shell.state;
    const cwd = state.cwd;
    const first = state.kube?.currentContext;
    const before = state.history.length;
    const run = (line: string, task: string) => {
      const r = this.shell.run(line);
      if (r.exitCode !== 0) throw new Error(`exam ${this.exam.id}/${task}: setup command failed (exit ${r.exitCode}): ${line}\n${r.output.map((c) => c.text).join('')}`);
    };
    for (const t of this.exam.tasks) {
      if (!t.setup?.length) continue;
      if (t.host) {
        const m = findMachine(state, t.host);
        if (!m) throw new Error(`exam ${this.exam.id}/${t.id}: no machine '${t.host}'`);
        const login = m.user;
        for (const line of t.setup) {
          const r = machineShell(loginAs(m, 'root')).run(line);
          if (r.exitCode !== 0) throw new Error(`exam ${this.exam.id}/${t.id}: setup command failed on ${t.host} (exit ${r.exitCode}): ${line}\n${r.output.map((c) => c.text).join('')}`);
        }
        loginAs(m, login);
        m.history.length = 0;
        m.commandLog = [];
        continue;
      }
      if (t.context) run(`kubectl config use-context ${t.context} > /dev/null`, t.id);
      for (const line of t.setup) run(line, t.id);
    }
    if (first) run(`kubectl config use-context ${first} > /dev/null`, 'end');
    state.history.splice(before);
    state.cwd = cwd;
    state.vars.PWD = cwd;
    state.lastExit = 0;
    state.commandLog = [];
  }

  /** Run a command line on the exam machine (no feedback: the exam is scored at the end). */
  run(line: string): RunResult {
    const result = this.shell.run(line);
    if (line.trim()) this.outputs.push(result.output.filter((c) => c.stream === 'stdout').map((c) => c.text).join(''));
    return result;
  }

  private inContext<T>(t: ExamSimTask, fn: () => T): T {
    return t.context ? onContext(this.shell.state, t.context, () => fn()) : fn();
  }

  private checkResults(t: ExamSimTask): boolean[] {
    const ctx = { state: this.shell.state, outputs: this.outputs };
    return this.inContext(t, () => t.validator.checks.map((c) => runCheck(c, ctx).passed));
  }

  /** Score one task as it stands: the share of its checks that hold, halved by a broken guard. */
  scoreTask(t: ExamSimTask): ExamSimTaskScore {
    const ctx = { state: this.shell.state, outputs: this.outputs };
    const results = this.checkResults(t);
    const free = new Set(this.baseline[t.id] ?? []);
    const earned = results.filter((ok, i) => ok && !free.has(i)).length;
    const needed = results.length - free.size;
    const passed = needed > 0 && earned < needed ? earned : results.filter(Boolean).length;
    const guardsBroken = this.inContext(t, () => brokenGuards(t.validator, ctx).length);
    const total = results.length;
    const fraction = total ? (passed / total) * (guardsBroken ? 0.5 : 1) : 0;
    return { id: t.id, title: t.title, domain: t.domain, weight: t.weight, passed, total, guardsBroken, fraction, points: Math.round(t.weight * fraction * 10) / 10 };
  }

  /** Score the whole sitting. */
  finish(now = Date.now()): ExamSimResult {
    const tasks = this.exam.tasks.map((t) => this.scoreTask(t));
    const total = tasks.reduce((s, t) => s + t.weight, 0);
    const percent = total ? Math.round((tasks.reduce((s, t) => s + t.weight * t.fraction, 0) / total) * 100) : 0;
    const domains = [...new Set(tasks.map((t) => t.domain))].map((domain) => {
      const ts = tasks.filter((t) => t.domain === domain);
      const w = ts.reduce((s, t) => s + t.weight, 0);
      return { domain, percent: w ? Math.round((ts.reduce((s, t) => s + t.weight * t.fraction, 0) / w) * 100) : 0 };
    });
    return { examId: this.exam.id, percent, passed: percent >= this.exam.passPercent, elapsedMs: Math.min(this.used(now), this.exam.minutes * 60_000), tasks, domains };
  }

  /** Milliseconds the clock has run (pauses and closed tabs excluded). */
  used(now = Date.now()): number {
    return this.usedMs + (this.runningSince === null ? 0 : Math.max(0, now - this.runningSince));
  }

  /** Milliseconds left on the clock (negative once time is up). */
  remaining(now = Date.now()): number {
    return this.exam.minutes * 60_000 - this.used(now);
  }

  get paused(): boolean {
    return this.runningSince === null;
  }

  /** Stop the clock (the learner's Pause). */
  pause(now = Date.now()): void {
    if (this.runningSince === null) return;
    this.usedMs = this.used(now);
    this.runningSince = null;
  }

  resume(now = Date.now()): void {
    if (this.runningSince === null) this.runningSince = now;
  }

  /** The small clock record saved every few seconds. */
  clock(now = Date.now()): ExamSimClock {
    return { examId: this.exam.id, startedAt: this.startedAt, usedMs: this.used(now), at: now };
  }

  snapshot(now = new Date()): ExamSimSnapshot {
    return {
      v: 1,
      examId: this.exam.id,
      startedAt: this.startedAt,
      flagged: [...this.flagged],
      notes: this.notes,
      outputs: [...this.outputs],
      baseline: this.baseline,
      state: encodeSnapshot(this.shell.state),
      savedAt: now.toISOString(),
      usedMs: this.used(now.getTime()),
    };
  }
}
