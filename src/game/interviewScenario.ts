/**
 * Interview scenarios (step 164, CONTENT_ROADMAP §5): authored practical interviews. Each is a broken machine, the
 * interviewer's opening line and the task, then follow-up questions, a rubric of what a strong answer covers and a
 * debrief. The hands-on part runs as a mission (`scenarioMission` → MissionSession), so checks, guards, packs and the
 * terminal are the lessons' own. Light: no simulator imports, so the Interview page can list scenarios cheaply.
 *
 * Content: `src/content/<roadmap>/interviews/*.yaml` (validated by `assertScenario` in `content/schema.ts`; every
 * scenario is played by `content/interviews.test.ts`).
 */
import type { RoadmapId } from './roadmaps';
import type { InterviewResult } from './interview';
import type { InitialStateSpec, Mission, Question, Validator } from './types';

export interface InterviewScenario {
  id: string;
  /** Home folder (set by the loader). */
  roadmap: RoadmapId;
  title: string;
  /** The role and level the interview is for, e.g. "Junior DevOps engineer". */
  role: string;
  /** The career paths that offer it (the active path's Interview page lists these). */
  roadmaps: RoadmapId[];
  /** Time for the hands-on part; the follow-ups are not timed. */
  minutes: number;
  /** XP for a perfect score. */
  xp: number;
  /** One line for the list. */
  summary: string;
  /** What the interviewer says first (markdown, shown as a quote). */
  opening: string;
  /** The task (markdown). */
  prompt: string;
  initialState: InitialStateSpec;
  validator: Validator;
  /** Most commands the reference solution may take (it is checked against it). */
  par: number;
  solution: string[];
  /** Asked after the hands-on part, one answer each. */
  followUps: Question[];
  /** What a strong answer covers: shown at the end, for the learner to compare with what they did. */
  rubric: string[];
  /** The interviewer's debrief: what was wrong and why the fix works (markdown). */
  debrief: string;
}

/** What the list needs, from the build-time index (`virtual:interview-index`). */
export type InterviewScenarioMeta = Pick<InterviewScenario, 'id' | 'roadmap' | 'title' | 'role' | 'roadmaps' | 'minutes' | 'xp' | 'summary'> & {
  file: string;
  followUps: number;
};

/** The hands-on part as a free mission (no hints, like a boss). */
export function scenarioMission(s: InterviewScenario): Mission {
  return {
    id: `interview-${s.id}`,
    title: s.title,
    type: 'free',
    prompt: s.prompt,
    initialState: s.initialState,
    hints: [],
    validator: s.validator,
    xp: s.xp,
    par: s.par,
    solution: s.solution,
    explain: s.debrief,
  };
}

/** The scenarios a career path offers, in catalog order. */
export const scenariosOf = <S extends Pick<InterviewScenario, 'roadmaps'>>(roadmap: RoadmapId, all: S[]): S[] => all.filter((s) => s.roadmaps.includes(roadmap));

/** The order roles are listed in on the Interview page, from first job to specialist; others follow. */
export const ROLE_ORDER = ['Junior DevOps engineer', 'Kubernetes administrator', 'Site reliability engineer', 'Platform engineer', 'Cloud engineer', 'DevSecOps engineer', 'OpenShift engineer', 'AI engineer'];

/** Scenarios grouped by role, roles in `ROLE_ORDER`, scenarios in catalog order within a role. */
export function byRole<S extends Pick<InterviewScenario, 'role'>>(list: S[]): { role: string; scenarios: S[] }[] {
  const rank = (r: string) => (ROLE_ORDER.includes(r) ? ROLE_ORDER.indexOf(r) : ROLE_ORDER.length);
  const roles = [...new Set(list.map((s) => s.role))].sort((a, b) => rank(a) - rank(b));
  return roles.map((role) => ({ role, scenarios: list.filter((s) => s.role === role) }));
}

/** Weights of the score: the fix counts most, the follow-ups show you know why. */
export const HANDS_ON_SHARE = 70;
export const PASS_PERCENT = 70;

export interface ScenarioScore {
  /** 0..100 */
  percent: number;
  passed: boolean;
  /** Requirements of the fix met / in total, and what that is worth (0..1, halved by a broken guard). */
  checksPassed: number;
  checksTotal: number;
  guardsBroken: number;
  handsOn: number;
  followUpsCorrect: number;
  followUpsTotal: number;
  /** Time spent on the hands-on part. */
  elapsedMs: number;
  overTime: boolean;
  xp: number;
}

export function scoreScenario(
  s: Pick<InterviewScenario, 'xp' | 'minutes'>,
  fix: { passed: number; total: number; guardsBroken: number },
  followUpsCorrect: number,
  followUpsTotal: number,
  elapsedMs: number,
): ScenarioScore {
  const handsOn = fix.total ? (fix.passed / fix.total) * (fix.guardsBroken ? 0.5 : 1) : 0;
  const answers = followUpsTotal ? followUpsCorrect / followUpsTotal : 1;
  const percent = Math.round(handsOn * HANDS_ON_SHARE + answers * (100 - HANDS_ON_SHARE));
  return {
    percent,
    passed: percent >= PASS_PERCENT,
    checksPassed: fix.passed,
    checksTotal: fix.total,
    guardsBroken: fix.guardsBroken,
    handsOn,
    followUpsCorrect,
    followUpsTotal,
    elapsedMs,
    overTime: elapsedMs > s.minutes * 60_000,
    xp: Math.round((s.xp * percent) / 100),
  };
}

/** The same record as a random interview (attempts, passes, XP); a scenario never sets the replay's best time. */
export function scenarioResult(score: ScenarioScore): InterviewResult {
  return {
    solved: (score.handsOn === 1 ? 1 : 0) + score.followUpsCorrect,
    total: 1 + score.followUpsTotal,
    elapsedMs: score.elapsedMs,
    passed: score.passed,
    xp: score.xp,
    scenario: true,
  };
}
