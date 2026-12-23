import { describe, expect, it } from 'vitest';
import { catalog, catalogOf, findLessonMeta, lessonOfMission } from './catalog';
import { lessons } from './index';
import { cachedLesson, loadLesson, loadMissions } from './load';

describe('light catalog', () => {
  it('matches the full lessons, without their content', () => {
    expect(catalog).toEqual(
      lessons.map((l) => ({
        id: l.id,
        roadmap: l.roadmap,
        file: expect.stringMatching(new RegExp(`^\\./${l.roadmap}/\\d+-.*\\.yaml$`)),
        title: l.title,
        branch: l.branch,
        prerequisites: l.prerequisites,
        missions: l.missions.map((m) => ({ id: m.id, title: m.title, type: m.type, xp: m.xp })),
      })),
    );
    expect(JSON.stringify(catalog).length).toBeLessThan(66_000); // grows with each lesson; the first-load budget (check:bundle) is the real limit
  });

  it('finds lessons by id, roadmap and mission', () => {
    expect(catalogOf('devops')).toHaveLength(77); // 75 of its folder + first-job (step 187) + dbre-streaming (step 193)
    expect(findLessonMeta('docker-basics')?.branch).toBe('docker-basics');
    expect(lessonOfMission('crashloop')?.id).toBe('troubleshooting');
    expect(findLessonMeta('nope')).toBeUndefined();
  });
});

describe('loading lessons on demand', () => {
  it('loads, validates and caches one lesson', async () => {
    expect(cachedLesson('linux-basics')).toBeUndefined();
    const lesson = await loadLesson('linux-basics');
    expect(lesson).toEqual(lessons.find((l) => l.id === 'linux-basics'));
    expect(cachedLesson('linux-basics')).toBe(lesson);
    expect(await loadLesson('linux-basics')).toBe(lesson);
    await expect(loadLesson('nope')).rejects.toThrow("Unknown lesson 'nope'");
  });

  it('loads missions from several lessons', async () => {
    const missions = await loadMissions(['crashloop', 'find-the-todo', 'missing']);
    expect(missions.map((m) => m.id)).toEqual(['crashloop', 'find-the-todo']);
    expect(missions[0].validator).toBeDefined();
  });
});
