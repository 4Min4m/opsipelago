import { describe, expect, it } from 'vitest';
import { lessons } from '../content/index';
import { archipelago, baseCampIds, islandOf, clearsFogOf, currentWaypoint, summitsInSight, trailWindow, Waypoint } from './archipelago';
import { lessonsOfRoadmap } from './library';
import { initialProgress, ProgressState } from './progress';
import { findRoadmap, ROADMAPS, RoadmapId } from './roadmaps';

const of = (r: RoadmapId) => lessonsOfRoadmap(findRoadmap(r), lessons);
const map = (p: ProgressState) => archipelago(p, lessons, of);
const finish = (p: ProgressState, ...ids: string[]): ProgressState => {
  const missions = { ...p.missions };
  for (const id of ids) for (const m of lessons.find((l) => l.id === id)!.missions) missions[m.id] = { bestXp: 1, completions: 1, firstCompletedAt: '2026-01-01T00:00:00Z', noHints: true, onPar: true } as never;
  return { ...p, missions };
};

describe('the archipelago (D2)', () => {
  it('Base Camp is the lessons at least five paths share; no Base Camp lesson is repeated on an island', () => {
    // Step 163: the Linux path made networking, performance and bash-scripting shared by four paths.
    // Step 167: the DevSecOps path made the first five Kubernetes lessons, AWS fundamentals, observability and security shared by four.
    // Step 179: the Database Reliability path made incident-response shared by four.
    // Step 214: with OpenShift there are nine islands, and the threshold went from four to five, so Base Camp stayed the same.
    // Step 225: the AI path made images-dockerfile, k8s-ingress-netpol and k8s-rbac-helm shared by five.
    // Step 187: the orientation lesson first-job is on every infrastructure path; the Junior path doesn't count.
    expect(baseCampIds(of)).toEqual([
      'first-job', 'foundations', 'networking', 'system-design', 'linux-basics', 'files-permissions', 'processes', 'text-processing', 'systemd', 'network-tools', 'performance', 'bash-scripting', 'docker-basics', 'images-dockerfile',
      'k8s-workloads', 'k8s-services-config', 'k8s-troubleshooting', 'k8s-storage', 'k8s-scheduling', 'k8s-ingress-netpol', 'k8s-rbac-helm', 'aws-fundamentals', 'observability', 'security', 'incident-response',
    ]);
    const m = map(initialProgress());
    const camp = new Set(m.baseCamp.lessons.map((w) => w.lessonId));
    for (const i of m.islands) expect(i.lessons.filter((w) => camp.has(w.lessonId))).toEqual([]);
    expect(m.islands.map((i) => i.id)).toEqual(ROADMAPS.filter((r) => r.island !== false).map((r) => r.id));
  });

  it('the Junior path (step 187) has no island: its lessons are exactly Base Camp, and it is "here" on Base Camp', () => {
    const m0 = () => map(initialProgress());
    expect(m0().islands.some((i) => i.id === 'junior')).toBe(false);
    // The Junior path holds every Base Camp lesson plus the Git lessons (step 189), and doesn't change Base Camp.
    const git = ['git-basics', 'git-branching', 'git-remotes'];
    expect([...of('junior').map((l) => l.id)].sort()).toEqual([...baseCampIds(of), ...git].sort());
    for (const id of git) expect(baseCampIds(of), id).not.toContain(id);
    expect(currentWaypoint(m0(), 'junior')!.lessonId).toBe('linux-basics');
  });

  it('a first visit: Base Camp is open, the first hands-on lesson available, the rest locked behind their prerequisite', () => {
    const m = map(initialProgress());
    expect(m.baseCamp.state).toBe('available');
    expect(m.baseCamp.trail[0]).toMatchObject({ lessonId: 'linux-basics', state: 'available', next: 0 });
    expect(m.baseCamp.trail[1]).toMatchObject({ lessonId: 'files-permissions', state: 'locked', opensAfter: { lessonId: 'linux-basics' } });
    // Theory lessons stay off the trail (open any time) but count on the island.
    expect(m.baseCamp.trail.some((w) => w.lessonId === 'foundations')).toBe(false);
    expect(m.baseCamp.lessons.find((w) => w.lessonId === 'foundations')!.state).toBe('available');
    expect(currentWaypoint(m, 'devops')!.lessonId).toBe('linux-basics');
  });

  it('every island in the fog names the lesson that clears it', () => {
    const m = map(initialProgress());
    for (const i of m.islands.filter((x) => x.state === 'fog')) expect(i.clearsAfter, i.id).toBeDefined();
  });

  it('progress moves the waypoints and the islands: in progress, done, exploring, summit', () => {
    let p = finish(initialProgress(), 'linux-basics');
    const first = lessons.find((l) => l.id === 'files-permissions')!;
    p = { ...p, missions: { ...p.missions, [first.missions[0].id]: { bestXp: 1, completions: 1, firstCompletedAt: '2026-01-01T00:00:00Z', noHints: true, onPar: true } as never } };
    let m = map(p);
    expect(m.baseCamp.state).toBe('exploring');
    expect(m.baseCamp.trail[0].state).toBe('done');
    expect(m.baseCamp.trail[1]).toMatchObject({ state: 'in-progress', next: 1 });
    expect(currentWaypoint(m, 'devops')!.lessonId).toBe('files-permissions');
    p = finish(p, ...m.baseCamp.lessons.map((w) => w.lessonId));
    m = map(p);
    expect(m.baseCamp.state).toBe('summit');
    expect(m.baseCamp.percent).toBe(100);
  });

  it('a fogged island clears when its gate lesson is done', () => {
    const m = map(initialProgress());
    const fogged = m.islands.find((i) => i.state === 'fog' && i.clearsAfter)!;
    expect(clearsFogOf(m, fogged.clearsAfter!.lessonId).map((i) => i.id)).toContain(fogged.id);
  });

  it('the window shows five waypoints around the first one not done', () => {
    const trail = Array.from({ length: 12 }, (_, i) => ({ lessonId: `l${i}`, state: i < 6 ? 'done' : 'locked' }) as Waypoint);
    expect(trailWindow(trail).map((w) => w.lessonId)).toEqual(['l4', 'l5', 'l6', 'l7', 'l8']);
    expect(trailWindow(trail.slice(0, 3)).length).toBe(3);
    // An open lesson after locked ones (branches) is the one shown.
    const branched = trail.map((w, i) => (i === 10 ? { ...w, state: 'available' as const } : w));
    expect(trailWindow(branched).map((w) => w.lessonId)).toEqual(['l7', 'l8', 'l9', 'l10', 'l11']);
    expect(trailWindow(trail.map((w) => ({ ...w, state: 'done' as const }))).map((w) => w.lessonId)).toEqual(['l7', 'l8', 'l9', 'l10', 'l11']);
  });

  it('summits in sight are real boss fights of open lessons', () => {
    const p = finish(initialProgress(), 'linux-basics', 'files-permissions', 'processes', 'text-processing');
    const s = summitsInSight(map(p), lessons, p, 'devops');
    expect(s.length).toBeGreaterThan(0);
    for (const b of s) expect(lessons.flatMap((l) => l.missions).find((m) => m.id === b.missionId)!.type).toBe('boss');
  });

  it('names the island of a lesson for the active path', () => {
    expect(islandOf('processes', 'sre', of)).toBe('basecamp');
    expect(islandOf('sre-slos', 'sre', of)).toBe('sre');
  });
});
