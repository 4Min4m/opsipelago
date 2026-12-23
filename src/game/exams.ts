/**
 * Exam mode: timed, scored practice exams modelled on the hands-on certifications. Tasks are drawn
 * from the missions of the exam's branches (its domains): no hints, no feedback while it runs, partial
 * credit per task, and a report with the weak domains at the end. This file is light (no simulator
 * imports) so the app shell can list exams; scoring a task against its machine is in `examScore.ts`.
 */
import { missionTitle } from '../content/titles';
import { findRoadmap, RoadmapId } from './roadmaps';
import type { LessonMeta, Mission, Question } from './types';

export interface ExamDef {
  id: string;
  roadmap: RoadmapId;
  title: string;
  /** The certification it is modelled on (Opsipelago's exam is exam-style practice, not the real thing). */
  modelledOn: string;
  /** Modelled on job interviews, not a certification: no trademark line (step 162). */
  interviews?: true;
  description: string;
  /** Branches the tasks come from: the exam's domains. */
  branches: string[];
  tasks: number;
  /**
   * Multiple-choice questions added to the hands-on tasks (step 182): drawn from the knowledge checks (quiz missions)
   * of the exam's branches, web-UI lessons included, since a question needs no machine.
   */
  questions?: number;
  /**
   * Missions of web-UI lessons that are played in the terminal all the same: they join the pool although their
   * lesson is in `WEB_UI_LESSONS`.
   */
  webMissions?: string[];
  minutes: number;
  passPercent: number;
  /** XP for a perfect score; improving your best score earns the difference. */
  xp: number;
}

export const EXAMS: ExamDef[] = [
  {
    id: 'lfcs',
    roadmap: 'devops',
    title: 'Linux system administrator',
    modelledOn: 'LFCS',
    description: 'Files and permissions, processes, text processing, services, network troubleshooting, performance and disks.',
    branches: ['linux-basics', 'files-permissions', 'processes', 'text-processing', 'systemd', 'network-tools', 'performance'],
    tasks: 6,
    minutes: 35,
    passPercent: 67,
    xp: 150,
  },
  {
    id: 'cka',
    roadmap: 'devops',
    title: 'Kubernetes administrator',
    modelledOn: 'CKA',
    description: 'Running the cluster: workloads, services, troubleshooting, storage, scheduling and node maintenance, ingress and network policies, RBAC and Helm.',
    branches: ['kubernetes', 'k8s-networking', 'k8s-troubleshooting', 'k8s-storage', 'k8s-scheduling', 'k8s-traffic', 'k8s-rbac-helm'],
    tasks: 6,
    minutes: 40,
    passPercent: 66,
    xp: 200,
  },
  {
    id: 'ckad',
    roadmap: 'devops',
    title: 'Kubernetes application developer',
    modelledOn: 'CKAD',
    description: 'Shipping applications: Deployments and rollouts, configuration and Secrets, probes and debugging, Services, Ingress and network policies, deployment strategies, and the Gateway API.',
    branches: ['kubernetes', 'k8s-networking', 'k8s-troubleshooting', 'deploy-strategies', 'k8s-traffic', 'gateway-api'],
    tasks: 6,
    minutes: 40,
    passPercent: 66,
    xp: 200,
  },
  {
    id: 'cks',
    roadmap: 'devops',
    title: 'Kubernetes security specialist',
    modelledOn: 'CKS',
    description: 'Securing the cluster and its workloads: network policies, RBAC, TLS and certificates, mTLS in a service mesh, secrets management, and image and secret scanning. Pod Security Standards, AppArmor and Falco are not simulated yet.',
    branches: ['k8s-traffic', 'k8s-rbac-helm', 'cert-manager', 'service-mesh', 'secrets-vault', 'security'],
    tasks: 6,
    minutes: 45,
    passPercent: 67,
    xp: 220,
  },
  {
    id: 'terraform',
    roadmap: 'devops',
    title: 'Terraform practitioner',
    modelledOn: 'Terraform Associate',
    description: 'The core workflow, variables and outputs, modules, state and backends. Hands-on tasks only (the certification exam also has multiple-choice questions).',
    branches: ['cloud-iac', 'iac-patterns'],
    tasks: 5,
    minutes: 30,
    passPercent: 70,
    xp: 150,
  },
  {
    id: 'aws',
    roadmap: 'devops',
    title: 'AWS operations',
    modelledOn: 'AWS SAA / DevOps Engineer',
    description: 'IAM and the CLI, S3, VPC networking and EC2, plus the security tasks that touch AWS. Hands-on tasks only.',
    branches: ['cloud-aws', 'security'],
    tasks: 4,
    minutes: 25,
    passPercent: 72,
    xp: 120,
  },
  {
    id: 'sre-practice',
    roadmap: 'sre',
    title: 'Site reliability engineering',
    modelledOn: 'hands-on SRE interviews',
    interviews: true,
    description: 'Services and networks on a server, performance and scripts, Kubernetes operations, observability, SLOs and error budgets, incident response, on-call and chaos experiments. Hands-on tasks only.',
    branches: ['sre-services', 'sre-performance', 'sre-kubernetes', 'sre-observability', 'slo-error-budgets', 'sre-incidents', 'sre-oncall', 'sre-chaos'],
    tasks: 6,
    minutes: 45,
    passPercent: 66,
    xp: 200,
  },
  {
    id: 'platform-practice',
    roadmap: 'platform',
    title: 'Platform engineering',
    modelledOn: 'hands-on platform engineering interviews',
    interviews: true,
    description: 'Cluster capacity, traffic and access, CI/CD and GitOps delivery, Terraform, self-service with Crossplane, multi-tenancy and golden-path guardrails. Hands-on tasks only.',
    branches: ['pe-cluster', 'pe-access', 'pe-ci', 'pe-gitops', 'pe-iac', 'pe-selfservice', 'pe-tenancy', 'pe-golden-paths'],
    tasks: 6,
    minutes: 45,
    passPercent: 66,
    xp: 220,
  },
  {
    id: 'observability',
    roadmap: 'sre',
    title: 'Observability',
    modelledOn: 'hands-on observability interviews',
    interviews: true,
    description: 'PromQL and LogQL queries, alerting and recording rules, burn-rate alerts and error budgets, TraceQL and the OpenTelemetry Collector. Hands-on tasks and multiple-choice questions.',
    branches: ['sre-observability', 'slo-error-budgets', 'sre-tracing'],
    tasks: 5,
    questions: 10,
    webMissions: ['tr-traceql', 'tr-collector', 'tr-logs'],
    minutes: 45,
    passPercent: 66,
    xp: 200,
  },
  {
    id: 'databases',
    roadmap: 'dbre',
    title: 'Databases',
    modelledOn: 'hands-on database reliability interviews',
    interviews: true,
    description: 'PostgreSQL access, backups, replication, failover and migrations without downtime, Redis memory and persistence, Kafka topics and consumer groups. Hands-on tasks and multiple-choice questions.',
    branches: ['dbre-postgres', 'dbre-replication', 'dbre-migrations', 'dbre-cache', 'dbre-streaming'],
    tasks: 5,
    questions: 10,
    minutes: 45,
    passPercent: 66,
    xp: 220,
  },
  {
    id: 'openshift-practice',
    roadmap: 'openshift',
    title: 'OpenShift administration and apps',
    modelledOn: 'EX280 and EX288, OpenShift',
    description: 'Projects, routes and TLS, security context constraints, builds, image promotion and pipelines, users, operators, node configuration and cluster upgrades. Hands-on tasks and multiple-choice questions (EX280 and EX288 have only hands-on tasks).',
    branches: ['ocp-routes', 'ocp-scc', 'ocp-console', 'ocp-builds', 'ocp-admin'],
    tasks: 6,
    questions: 8,
    minutes: 60,
    passPercent: 70,
    xp: 240,
  },
];

/**
 * Lessons played in the 🌐 Browser. Practice exams test the command line, like the six before step 162, so their
 * missions are never exam tasks; web UIs stay in the lessons (`exams.test.ts` fails when a pooled mission points at
 * the Browser).
 */
export const WEB_UI_LESSONS = ['cl-console', 'cl-serverless', 'argocd-ui', 'prometheus-ui', 'headlamp-ui', 'vault-ui', 'loki-explore', 'github-ui', 'gitlab-ui', 'grafana-dashboards', 'grafana-alerting', 'sre-tracing', 'mlflow-ui', 'ocp-console', 'pgadmin-ui', 'alertmanager-ui', 'dbre-streaming'];

/** The practice exams a roadmap shows: its own, then the ones it borrows (`Roadmap.exams`). */
export const examsOf = (roadmap: RoadmapId): ExamDef[] => {
  const borrowed = findRoadmap(roadmap).exams ?? [];
  return [...EXAMS.filter((e) => e.roadmap === roadmap), ...borrowed.map((id) => EXAMS.find((e) => e.id === id)).filter((e): e is ExamDef => !!e)];
};
export const findExam = (id: string): ExamDef | undefined => EXAMS.find((e) => e.id === id);

export interface ExamTask {
  missionId: string;
  title: string;
  branch: string;
  /** Share of the exam score: the mission's XP (a question: `QUESTION_WEIGHT`). */
  weight: number;
  /** A multiple-choice question: its index in the quiz mission `missionId` (no machine). */
  question?: number;
}

/** A question's share of the score, against hands-on tasks worth their mission's XP (40–150). */
export const QUESTION_WEIGHT = 12;

/** The lessons of one of the exam's branches (`withWebUi`: web-UI lessons too). */
function branchLessons(def: ExamDef, b: string, lessons: LessonMeta[], withWebUi: boolean): LessonMeta[] {
  const listed = findRoadmap(def.roadmap).branches.find((x) => x.id === b)?.lessons;
  return listed
    ? lessons.filter((l) => listed.includes(l.id) && (withWebUi || !WEB_UI_LESSONS.includes(l.id)))
    : lessons.filter((l) => (l.roadmap ?? 'devops') === def.roadmap && l.branch === b);
}

/**
 * Every hands-on mission of the exam's branches. A branch that lists its lessons (a roadmap that borrows from the
 * library, step 162) gives those lessons, from any folder, minus the web-UI ones (`WEB_UI_LESSONS`); any other branch gives the lessons
 * of the exam's own folder in it. A task's branch is the exam's domain.
 */
export function examPool(def: ExamDef, lessons: LessonMeta[]): ExamTask[] {
  const web = def.webMissions ?? [];
  return def.branches.flatMap((b) =>
    branchLessons(def, b, lessons, web.length > 0).flatMap((l) =>
      l.missions
        .filter((m) => m.type !== 'quiz' && (!WEB_UI_LESSONS.includes(l.id) || web.includes(m.id)))
        .map((m) => ({ missionId: m.id, title: missionTitle(m.id), branch: b, weight: m.xp })),
    ),
  );
}

/** The knowledge checks the exam's questions come from, with their branch (the domain). */
export function quizPool(def: ExamDef, lessons: LessonMeta[]): { missionId: string; branch: string }[] {
  if (!def.questions) return [];
  return def.branches.flatMap((b) =>
    branchLessons(def, b, lessons, true).flatMap((l) => l.missions.filter((m) => m.type === 'quiz').map((m) => ({ missionId: m.id, branch: b }))),
  );
}

/** Questions an exam can ask: one right answer, or several (no typed or ordered answers). */
export const isChoice = (q: Question): q is Extract<Question, { kind: 'single' | 'multi' }> => q.kind === 'single' || q.kind === 'multi';

/** Deterministic random numbers (mulberry32), so a seed always gives the same exam. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: T[], rand: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** Draw the tasks of one sitting: spread over the domains (one from each before a second from any). */
export function pickExam(def: ExamDef, lessons: LessonMeta[], seed: number): ExamTask[] {
  const rand = rng(seed);
  return spread(def, examPool(def, lessons), def.tasks, rand);
}

/** `n` items, one from each domain (in a shuffled order) before a second from any. */
function spread(def: ExamDef, items: ExamTask[], n: number, rand: () => number): ExamTask[] {
  const byBranch = shuffle(def.branches, rand).map((b) => shuffle(items.filter((t) => t.branch === b), rand));
  const picked: ExamTask[] = [];
  for (let round = 0; picked.length < n && byBranch.some((list) => list.length > round); round++) {
    for (const list of byBranch) if (list[round] && picked.length < n) picked.push(list[round]);
  }
  return picked;
}

/**
 * Draw the questions of one sitting from the loaded quiz missions, spread over the domains like the tasks. `quizzes`
 * are the missions of `quizPool`, in its order.
 */
export function pickQuestions(def: ExamDef, pool: { missionId: string; branch: string }[], quizzes: Mission[], seed: number): ExamTask[] {
  const rand = rng(seed ^ 0x5bd1e995);
  const all = pool.flatMap((p, i) =>
    (quizzes[i]?.questions ?? []).flatMap((q, n) => (isChoice(q) ? [{ missionId: p.missionId, title: q.prompt, branch: p.branch, weight: QUESTION_WEIGHT, question: n }] : [])),
  );
  return spread(def, all, def.questions ?? 0, rand);
}

export interface TaskScore extends ExamTask {
  /** Requirements met / in total. */
  passed: number;
  total: number;
  /** Things the task said to keep that were destroyed: they halve the task's score. */
  guardsBroken: number;
  /** 0..1 */
  fraction: number;
}

export interface ExamResult {
  examId: string;
  /** 0..100, rounded. */
  percent: number;
  passed: boolean;
  elapsedMs: number;
  tasks: TaskScore[];
  /** Score per domain, in the exam's branch order. */
  domains: { branch: string; percent: number }[];
  /** Domains under the pass mark, weakest first. */
  weak: string[];
}

/** A question is right or wrong: every right option chosen and no other. `chosen` is undefined when unanswered. */
export function scoreQuestion(task: ExamTask, q: Question, chosen: number[] | undefined): TaskScore {
  const right = q.kind === 'single' ? [q.answer] : q.kind === 'multi' ? q.answers : [];
  const ok = !!chosen && chosen.length === right.length && right.every((a) => chosen.includes(a));
  return { ...task, passed: ok ? 1 : 0, total: 1, guardsBroken: 0, fraction: ok ? 1 : 0 };
}

/** A sitting's key for a task (several questions can come from one quiz mission). */
export const taskKey = (t: ExamTask): string => (t.question === undefined ? t.missionId : `${t.missionId}#${t.question}`);

const weighted = (tasks: TaskScore[]): number => {
  const total = tasks.reduce((s, t) => s + t.weight, 0);
  return total ? Math.round((tasks.reduce((s, t) => s + t.weight * t.fraction, 0) / total) * 100) : 0;
};

export function scoreExam(def: ExamDef, tasks: TaskScore[], elapsedMs: number): ExamResult {
  const percent = weighted(tasks);
  const domains = def.branches.filter((b) => tasks.some((t) => t.branch === b)).map((branch) => ({ branch, percent: weighted(tasks.filter((t) => t.branch === branch)) }));
  const weak = domains.filter((d) => d.percent < def.passPercent).sort((a, b) => a.percent - b.percent).map((d) => d.branch);
  return { examId: def.id, percent, passed: percent >= def.passPercent, elapsedMs, tasks, domains, weak };
}

// Records of results live in examRecord.ts: the app shell's store needs them without the exam definitions above.
export { HISTORY_LIMIT, recordExam, trend } from './examRecord';
export type { ExamAttempt, ExamRecord, RecordableExam, RecordableResult } from './examRecord';
