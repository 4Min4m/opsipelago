import { describe, expect, it } from 'vitest';
import { correctAnswerText, grade, QuizSession, Response } from '../game/quiz';
import { packsForMissions } from '../game/packs';
import { MissionSession } from '../game/session';
import { withOnlyPacks } from '../sim/registry';
import type { Question } from '../game/types';
import { brokenGuards, validate } from '../game/validators';
import { lessons, parseLesson } from './index';
import { lessonsOfRoadmap } from '../game/library';
import { ROADMAPS } from '../game/roadmaps';
import { assertCatalog } from './schema';

describe('lesson catalog', () => {
  it('loads the hands-on and theory lessons', () => {
    expect(lessons.map((l) => l.branch)).toEqual([
      // AI Engineer roadmap: its own lessons (step 225; they were in the ML Engineer folder)
      'model-calls', 'ai-tools', 'ai-search', 'ai-evaluation', 'ai-observability', 'ai-serving', 'ai-security',
      // Cloud Engineer roadmap: its own lessons (folder `cloud` sorts first; it borrows the rest)
      'cl-iam', 'cl-vpc', 'cl-elb', 'cl-rds', 'cl-monitoring', 'cl-console', 'cl-domain', 'cl-serverless',
      // Database Reliability Engineer roadmap: its own lessons (it borrows the rest)
      'dbre-replication', 'dbre-migrations', 'dbre-console', 'dbre-streaming',
      'linux-basics', 'files-permissions', 'processes', 'text-processing',
      'docker-basics', 'images-dockerfile', 'volumes-networks', 'compose', 'troubleshooting',
      'foundations', 'networking', 'storage-databases', 'system-design', 'sre',
      'systemd', 'network-tools', 'performance',
      'version-control', 'git-branching', 'git-remotes',
      'kubernetes', 'k8s-networking', 'k8s-troubleshooting',
      'k8s-storage', 'k8s-scheduling', 'k8s-traffic', 'k8s-rbac-helm',
      'cicd', 'cicd-gitlab', 'deploy-strategies', 'gitops',
      'cloud-aws', 'cloud-iac', 'iac-patterns', 'config-mgmt',
      'observability', 'security', 'incident-response',
      'bash-scripting', 'users-sudo', 'cron-logs',
      'web-servers', 'firewalls', 'dns-servers',
      'secrets-vault', 'database-ops', 'kafka', 'finops', 'packer', 'chaos', 'service-mesh', 'platform-crossplane', 'https-nginx', 'cert-manager', 'gateway-api', 'k8s-security', 'cluster-maintenance', 'linux-networking', 'kustomize', 'storage-lvm', 'k8s-runtime-security', 'k8s-quotas', 'grafana', 'gitops-ui', 'prometheus-ui', 'k8s-ui', 'secrets-ui', 'logs-explore', 'cicd-ui', 'grafana-alerting', 'policy-as-code', 'cicd-jenkins', 'k8s-debugging', 'alertmanager-ui', 'letsencrypt', 'redis', 'cicd-gitlab-ui',
      // DevSecOps Engineer roadmap: its own lesson (it borrows the rest from the DevOps and Cloud folders)
      'dso-ci',
      // Junior / Career changer roadmap: its orientation lesson (step 187; it borrows the rest)
      'jr-orientation',
      // Linux System Administrator roadmap: its own lesson.
      'lx-storage',
      // ML Engineer roadmap
      'python-basics', 'experiment-tracking', 'data-versioning', 'model-monitoring',
      'numpy', 'pandas', 'statistics', 'ml-concepts', 'sklearn-models', 'model-evaluation', 'feature-engineering', 'neural-networks', 'model-serving', 'llm-basics', 'experiment-tracking-ui',
      // OpenShift Engineer roadmap: its own lessons (step 214; they were in the Platform folder)
      'ocp-routes', 'ocp-scc', 'ocp-console', 'ocp-builds', 'ocp-admin',
      // Platform Engineer roadmap: its own lessons (it borrows the rest from the DevOps folder)
      'pe-tenancy', 'pe-golden-paths',
      // SRE roadmap: its own lessons (it borrows the rest from the DevOps folder)
      'slo-error-budgets', 'sre-oncall', 'sre-tracing',
    ]);
    const missions = lessons.flatMap((l) => l.missions);
    expect(missions.filter((m) => m.type === 'guided' || m.type === 'free')).toHaveLength(427); // 4 security of an LLM application (step 223) + 4 serving a model on Kubernetes (step 222) + 4 tracing & cost of an LLM application (step 221) + 6 search by meaning & evaluation (step 220) + 6 calling a model & tools (step 219) + 4 LLM application basics (steps 217, 218) + 9 ML concepts, neural networks & serving (step 216) + 4 OpenShift users, operators & upgrades (step 213) + 5 OpenShift builds & pipelines (step 212) + 4 OpenShift console (step 211) + 9 OpenShift routes & SCC (step 210) + 6 functions & schedules in the console (step 204) + 5 domain, HTTPS & encryption (step 195) + 5 GitLab UI (step 194) + 4 Kafka UI (step 193) + 6 RAID, LUKS & NFS (step 192) + 3 Redis (step 191) + 3 Let's Encrypt (step 184) + 4 Alertmanager (step 183) + 4 pgAdmin UI (step 180) + 7 DBRE replication & migrations (step 179) + 18 ML notebook missions (step 176) + 4 MLflow UI + 4 debugging + 4 tracing + 4 Jenkins + 4 security in CI + 4 policy as code + 4 Grafana alerting + 4 GitHub UI + 5 Loki Explore + 4 Vault UI + 4 Headlamp UI + 4 Prometheus UI + 5 Argo CD UI + 5 AWS Console + 5 Grafana + 5 alarms & Lambda + 5 RDS + 6 load balancing & Auto Scaling + 4 VPC design + 4 IAM least privilege + 4 golden paths + 4 multi-tenancy + 4 on call + 4 SLOs & error budgets + 4 quotas & limits + 5 runtime & supply chain + 5 disks/LVM + 4 Kustomize + 4 Linux networking + 6 cluster maintenance + 5 workload security + 3 gateway + 3 cert-manager + 3 https + 3 crossplane + 4 mesh + 3 chaos + 3 Packer + 4 FinOps + 3 Kafka + 3 PostgreSQL + 3 Vault + 4 ML notebook missions + 9 MLOps (MLflow, DVC) + 9 web servers, firewalls & DNS + 9 Linux scripting, users & cron + 8 Linux + 8 Docker + 7 services/network/performance + 13 Git + 25 Kubernetes + 12 CI/CD + 16 Cloud & IaC + 11 Observability, Security & Incidents
    expect(missions.filter((m) => m.type === 'boss')).toHaveLength(105);
    expect(missions.filter((m) => m.type === 'quiz').length).toBeGreaterThanOrEqual(20);
  });

  it('hands-on lessons build on earlier ones; theory lessons are open from the start', () => {
    // Per roadmap (in its course order, borrowed lessons included): the first hands-on lesson is open,
    // every later one builds on an earlier one. The AI path (step 225) starts in two places: the shell and Python.
    const alsoOpen: Record<string, string[]> = { 'ai-engineer': ['ml-python-basics'] };
    for (const r of ROADMAPS) {
      const roadmap = r.id;
      const handsOn = lessonsOfRoadmap(r, lessons).filter((l) => l.missions.some((m) => m.type !== 'quiz'));
      expect(handsOn[0]?.prerequisites ?? [], `${roadmap}: first lesson`).toEqual([]);
      handsOn.slice(1).forEach((l, i) => {
        const earlier = handsOn.slice(0, i + 1).map((x) => x.id);
        if (alsoOpen[roadmap]?.includes(l.id)) return expect(l.prerequisites, l.id).toEqual([]);
        expect(l.prerequisites.length, l.id).toBe(1);
        expect(earlier, l.id).toContain(l.prerequisites[0]);
      });
    }
    for (const l of lessons.filter((x) => x.missions.every((m) => m.type === 'quiz'))) {
      expect(l.prerequisites).toEqual([]);
      expect(l.sources?.length).toBeGreaterThan(0);
    }
  });

  it('gives every lesson public further reading', () => {
    for (const l of lessons) {
      expect(l.reading?.length ?? 0, l.id).toBeGreaterThan(0);
      const urls = l.reading!.map((r) => r.url);
      expect(new Set(urls).size, l.id).toBe(urls.length);
      for (const u of urls) expect(u, l.id).toMatch(/^https:\/\/[^\s]+$/);
    }
  });

  it('never addresses the owner or their private notes in learner-facing text', () => {
    for (const l of lessons) {
      const text = JSON.stringify({ theory: l.theory, learn: l.learn, missions: l.missions.map((m) => ({ ...m, solution: undefined, validator: undefined })) });
      expect(text, l.id).not.toMatch(/your notes|owner's notes|vault notes|from the vault/i);
    }
  });

  it('has unique mission ids across lessons', () => {
    const ids = lessons.flatMap((l) => l.missions.map((m) => m.id));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

/**
 * Content QA: every mission must start unsolved, and its reference solution
 * must solve it without errors, without breaking guards and within par.
 */
const terminalMissions = lessons.flatMap((l) => l.missions.filter((m) => m.type !== 'quiz' && !m.notebook).map((m) => [`${l.id} / ${m.id}`, m] as const));
const quizMissions = lessons.flatMap((l) => l.missions.filter((m) => m.type === 'quiz').map((m) => [`${l.id} / ${m.id}`, m] as const));

/** The correct response for a question, in the shape the UI submits. */
function rightAnswer(q: Question): Response {
  switch (q.kind) {
    case 'single':
      return q.answer;
    case 'multi':
      return [...q.answers];
    case 'number':
      return String(q.answer);
    case 'order':
      return q.items.map((_, i) => i);
    case 'text':
      return correctAnswerText(q);
  }
}

/** A plausible wrong response. */
function wrongAnswer(q: Question): Response {
  switch (q.kind) {
    case 'single':
      return (q.answer + 1) % q.options.length;
    case 'multi':
      return q.answers.length > 1 ? q.answers.slice(1) : [...q.answers, (q.answers[0] + 1) % q.options.length];
    case 'number':
      return String(q.answer + (q.tolerance ?? 0) + Math.max(1, Math.abs(q.answer) * 0.5));
    case 'order':
      return q.items.map((_, i) => i).reverse();
    case 'text':
      return 'definitely not the answer';
  }
}

/** Knowledge-check QA: every question is gradable, answers are unambiguous, and a clean run passes. */
describe.each(quizMissions)('knowledge check %s', (_name, mission) => {
  it('accepts the right answers and rejects wrong ones', () => {
    for (const q of mission.questions!) {
      expect(grade(q, rightAnswer(q)), q.prompt).toBe(true);
      expect(grade(q, wrongAnswer(q)), q.prompt).toBe(false);
      if (q.kind === 'single' || q.kind === 'multi') expect(new Set(q.options).size, `duplicate options: ${q.prompt}`).toBe(q.options.length);
    }
  });

  it('a perfect run passes with no mistakes, at par', () => {
    const s = new QuizSession(mission);
    for (const q of mission.questions!) {
      expect(s.answer(rightAnswer(q)).correct).toBe(true);
      s.next();
    }
    expect(s.status).toBe('passed');
    expect(s.stats).toMatchObject({ commands: mission.questions!.length, par: mission.par, failedChecks: 0 });
  });
});

/** Run a test body with only the simulator packs the app would load for the mission's lesson. */
const lessonOf = new Map(lessons.flatMap((l) => l.missions.map((m) => [m.id, l] as const)));
const likeTheApp = (missionId: string, body: () => void) => () => withOnlyPacks(packsForMissions(lessonOf.get(missionId)!.missions), body);

describe.each(terminalMissions)('mission %s', (_name, mission) => {
  it('starts unsolved with all guards intact', likeTheApp(mission.id, () => {
    const s = new MissionSession(mission);
    const ctx = { state: s.shell.state, outputs: [] };
    expect(validate(mission.validator, ctx).passed).toBe(false);
    expect(brokenGuards(mission.validator, ctx)).toEqual([]);
  }));

  it('is solved by its reference solution', likeTheApp(mission.id, () => {
    const s = new MissionSession(mission);
    for (const line of mission.solution) {
      const { result } = s.run(line);
      expect(result.exitCode, `exit code of '${line}'`).toBe(0);
      // Progress notes are fine, `docker logs` replays the container's own stderr, and
      // `cmd || true` marks a step that is expected to fail (e.g. a merge that stops on a conflict).
      // `kubectl drain` prints a real "Warning: ignoring DaemonSet-managed Pods" line on stderr.
      // Jest (npm test) reports on stderr, like the real one.
      if (/^docker( compose)? logs\b/.test(line) || /^kubectl drain\b/.test(line) || /^npm (test|t|run test)\b/.test(line) || /\|\| true$/.test(line)) continue;
      const stderr = result.output.filter((c) => c.stream === 'stderr' && !c.note).map((c) => c.text).join('');
      expect(stderr, `stderr of '${line}'`).toBe('');
    }
    expect(s.status).toBe('passed');
    expect(s.stats.mistakes).toBe(0);
    expect(mission.solution.length).toBeLessThanOrEqual(mission.par);
  // The longest solutions take ~3 s on an idle machine (dbre-backfill); a busy CI runner needs more than Vitest's 5 s.
  }), 20_000);
});

describe('schema validation', () => {
  const base = `
id: x
title: X
branch: linux-basics
prerequisites: []
theory: hi
missions:
  - id: m
    title: M
    type: guided
    prompt: do it
    hints: []
    xp: 10
    par: 1
    solution: [pwd]
    validator:
      checks:
        - type: cwd
          path: /tmp
`;

  it('accepts a minimal lesson', () => {
    expect(parseLesson(base, 'ok.yaml').missions[0].id).toBe('m');
  });

  it('reports every problem with its location', () => {
    const bad = base
      .replace('branch: linux-basics', 'branch: cooking')
      .replace('type: cwd', 'type: teleport')
      .replace('xp: 10', 'xp: -1');
    expect(() => parseLesson(bad, 'bad.yaml')).toThrowError(
      /bad.yaml: unknown branch 'cooking'[\s\S]*'xp' must be a positive number[\s\S]*unknown check type 'teleport'/,
    );
  });

  it('rejects hints on free missions and broken regexes', () => {
    const bad = base
      .replace('type: guided', 'type: free')
      .replace('hints: []', 'hints: [{text: a, cost: 1}]')
      .replace('type: cwd\n          path: /tmp', "type: fileContains\n          path: /x\n          regex: '('");
    expect(() => parseLesson(bad, 'b.yaml')).toThrowError(/free missions must not have hints[\s\S]*invalid regex/);
  });

  it('rejects unknown prerequisites', () => {
    const l = parseLesson(base.replace('prerequisites: []', 'prerequisites: [nope]'), 'p.yaml');
    expect(() => assertCatalog([l])).toThrowError(/unknown prerequisite 'nope'/);
  });
});
