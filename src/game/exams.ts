/**
 * Exam mode: timed, scored practice exams modelled on the hands-on certifications. Tasks are drawn
 * from the missions of the exam's branches (its domains): no hints, no feedback while it runs, partial
 * credit per task, and a report with the weak domains at the end. This file is light (no simulator
 * imports) so the app shell can list exams; scoring a task against its machine is in `examScore.ts`.
 */
import { findRoadmap, RoadmapId } from './roadmaps';
import type { LessonMeta } from './types';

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
];

/**
 * Lessons played in the 🌐 Browser. Practice exams test the command line, like the six before step 162, so their
 * missions are never exam tasks; web UIs stay in the lessons (`exams.test.ts` fails when a pooled mission points at
 * the Browser).
 */
export const WEB_UI_LESSONS = ['cl-console', 'argocd-ui', 'prometheus-ui', 'headlamp-ui', 'vault-ui', 'loki-explore', 'github-ui', 'grafana-dashboards', 'grafana-alerting', 'sre-tracing', 'mlflow-ui', 'pgadmin-ui'];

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
  /** Share of the exam score: the mission's XP. */
  weight: number;
}

/**
 * Every hands-on mission of the exam's branches. A branch that lists its lessons (a roadmap that borrows from the
 * library, step 162) gives those lessons, from any folder, minus the web-UI ones (`WEB_UI_LESSONS`); any other branch gives the lessons
 * of the exam's own folder in it. A task's branch is the exam's domain.
 */
export function examPool(def: ExamDef, lessons: LessonMeta[]): ExamTask[] {
  const roadmap = findRoadmap(def.roadmap);
  return def.branches.flatMap((b) => {
    const listed = roadmap.branches.find((x) => x.id === b)?.lessons;
    const inBranch = listed
      ? lessons.filter((l) => listed.includes(l.id) && !WEB_UI_LESSONS.includes(l.id))
      : lessons.filter((l) => (l.roadmap ?? 'devops') === def.roadmap && l.branch === b);
    return inBranch.flatMap((l) => l.missions.filter((m) => m.type !== 'quiz').map((m) => ({ missionId: m.id, title: m.title, branch: b, weight: m.xp })));
  });
}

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
  const byBranch = shuffle(def.branches, rand).map((b) => shuffle(examPool(def, lessons).filter((t) => t.branch === b), rand));
  const picked: ExamTask[] = [];
  for (let round = 0; picked.length < def.tasks && byBranch.some((list) => list.length > round); round++) {
    for (const list of byBranch) if (list[round] && picked.length < def.tasks) picked.push(list[round]);
  }
  return picked;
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
