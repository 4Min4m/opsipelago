import { describe, expect, it } from 'vitest';
import { ACHIEVEMENT_DISCLAIMER, SITE_URL } from '../../config/site';
import { missionsShare, pathShare, projectShare, trackShare } from './achievementCards';
import { momentCard, momentPost, momentShareable } from '../lesson/Moments';

const date = new Date('2026-12-15T10:00:00Z');
const stats = { level: 7, streak: 12, best: 20 };
const counts = { lessons: 6, missions: 30, bosses: 1 };

describe('share cards', () => {
  it('tier 2: a hands-on mission milestone', () => {
    const s = missionsShare(50, stats, date);
    expect(s.card).toMatchObject({ tier: 2, kicker: 'Mission milestone', title: '50 missions', sub: 'Hands-on missions completed in simulated labs.' });
    expect(s.card.stats).toEqual([
      { value: '50', label: 'missions' },
      { value: '12', label: 'day streak' },
      { value: '7', label: 'level' },
    ]);
    expect(s.postText).toMatch(/^I completed 50 hands-on missions in simulated labs on Opsipelago\. /);
    expect(s.url).toBe(`${SITE_URL}/achievements/missions`);
  });

  it('tier 3: a stage of a path, in its island colours', () => {
    const s = trackShare({ kind: 'track', roadmap: 'sre', roadmapTitle: 'Site Reliability Engineer', trackId: 'sre-reliability', track: 'Observability', counts }, date);
    expect(s.card).toMatchObject({ tier: 3, island: 'sre', kicker: 'Stage complete · SRE Isle', title: 'Observability' });
    expect(s.card.stats.map((x) => `${x.value} ${x.label}`)).toEqual(['6 lessons', '30 missions', '1 boss']);
    expect(s.postText).toContain('I finished “Observability”, a stage of the Site Reliability Engineer path on Opsipelago: 6 lessons and 30 missions in simulated labs.');
    expect(s.url).toBe(`${SITE_URL}/achievements/stage`);
  });

  it('tier 4: a whole path', () => {
    const s = pathShare({ kind: 'path', roadmap: 'cloud', roadmapTitle: 'Cloud Engineer', counts }, date);
    expect(s.card).toMatchObject({ tier: 4, kicker: 'Path complete', title: 'Cloud Engineer' });
    expect(s.card.island).toBeUndefined();
    expect(s.url).toBe(`${SITE_URL}/achievements/path`);
  });

  it('tier 3: a project', () => {
    const s = projectShare({ id: 'kube-platform', title: 'Kubernetes platform', stages: 6, roadmap: 'devops' }, stats, date);
    expect(s.card).toMatchObject({ tier: 3, island: 'devops', kicker: 'Project complete · DevOps Isle', title: 'Kubernetes platform' });
    expect(s.postText).toContain('I finished “Kubernetes platform”, a 6-stage project on one simulated machine, on Opsipelago.');
    expect(s.url).toBe(`${SITE_URL}/achievements/project`);
  });

  it('every post says it is practice, not a certification', () => {
    for (const s of [
      missionsShare(10, stats),
      trackShare({ kind: 'track', roadmap: 'devops', roadmapTitle: 'DevOps Engineer', trackId: 'linux', track: 'Linux', counts }),
      pathShare({ kind: 'path', roadmap: 'devops', roadmapTitle: 'DevOps Engineer', counts }),
      projectShare({ id: 'p', title: 'P', stages: 1, roadmap: 'devops' }, stats),
    ]) {
      expect(s.postText).toContain(ACHIEVEMENT_DISCLAIMER);
      expect(s.postText.toLowerCase()).not.toMatch(/certified|certificate\b/);
    }
  });

  it('a finished path is a moment with a tier 4 card', () => {
    const m = { kind: 'path' as const, path: { kind: 'path' as const, roadmap: 'devops' as const, roadmapTitle: 'DevOps Engineer', counts } };
    expect(momentShareable(m)).toBe(true);
    expect(momentCard(m, { level: 1, best: 1, badges: 0 }, date)?.tier).toBe(4);
    expect(momentPost(m)).toContain('every lesson of the DevOps Engineer path');
  });
});
