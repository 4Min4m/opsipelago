import { describe, expect, it } from 'vitest';
import { capstones, lessons } from './index';
import { stageTitles } from './summaries';
import { missionTitle } from './titles';

describe('titles kept off the first load (step 199)', () => {
  it('every mission and every capstone stage gets its own title', () => {
    for (const m of lessons.flatMap((l) => l.missions)) expect(missionTitle(m.id), m.id).toBe(m.title);
    for (const c of capstones) expect(stageTitles(c.id), c.id).toEqual(c.stages.map((s) => s.title));
  });
});
