import { describe, expect, it } from 'vitest';
import { examSims, guides, lessons } from '../../content/index';
import { EXAMS } from '../../game/exams';
import { ROADMAPS } from '../../game/roadmaps';
import { featuredBoss, firstSteps, landingNumbers, pathChips } from './facts';
import { FIRST_LESSONS } from './picks';

describe('landing facts (computed, never typed in)', () => {
  it('the numbers are the content counted from the full lessons', () => {
    const all = lessons.flatMap((l) => l.missions);
    expect(landingNumbers()).toEqual({
      missions: all.filter((m) => m.type === 'guided' || m.type === 'free').length,
      bosses: all.filter((m) => m.type === 'boss').length,
      lessons: lessons.length,
      checks: all.filter((m) => m.type === 'quiz').length,
      paths: ROADMAPS.length,
      examSims: examSims.length,
      practiceExams: EXAMS.length,
    });
  });

  it('"Your first 30 minutes" is the start of the DevOps guide\'s first path, with its real missions', () => {
    const guide = guides.find((g) => (g.roadmap ?? 'devops') === 'devops')!;
    const first = guide.paths[0].steps.filter((s) => 'lesson' in s).slice(0, FIRST_LESSONS.length);
    expect(first.map((s) => ('lesson' in s ? s.lesson : ''))).toEqual([...FIRST_LESSONS]);
    for (const step of firstSteps()) {
      const lesson = lessons.find((l) => l.id === step.lessonId)!;
      expect(step.title).toBe(lesson.title);
      expect(step.missions).toEqual(lesson.missions.filter((m) => m.type !== 'quiz').map((m) => m.title));
    }
  });

  it('every career path has a chip under the headline', () => {
    expect(pathChips().map((c) => c.id).sort()).toEqual(ROADMAPS.map((r) => r.id).sort());
  });

  it('the featured boss is a real boss fight', () => {
    const b = featuredBoss();
    const mission = lessons.flatMap((l) => l.missions).find((m) => m.id === b.id)!;
    expect(mission.type).toBe('boss');
    expect(mission.title).toContain(b.title);
  });
});
