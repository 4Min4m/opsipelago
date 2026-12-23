/**
 * Vite plugin: `virtual:lesson-index` is the catalog without the lesson content (ids, lesson titles,
 * and, as the named exports `capstones` and `examSims`, the same for the capstone projects in
 * `<roadmap>/capstones/` and the exam simulators in `<roadmap>/exams/`;
 * branches, prerequisites and each mission's id, type and XP). The app shell (skill tree,
 * profile, progress store) imports only this, so the lesson texts and the simulators can load later.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { Plugin } from 'vite';
import { FEATURED_BOSS, FIRST_LESSONS } from '../src/ui/landing/picks';

const ID = 'virtual:lesson-index';
const RESOLVED = '\0' + ID;
/** Step 164: the interview scenarios' list, a module of its own so the first load does not carry it. */
/** Step 185: the capstones' and exam simulators' summaries, only the list pages show them (off the first load). */
const SUMMARIES = 'virtual:extras-summaries';
const RESOLVED_SUMMARIES = '\0' + SUMMARIES;
/** Step 199: every mission's title in the catalog's order, and the few the landing page shows. */
const TITLES = 'virtual:mission-titles';
const LANDING_TITLES = 'virtual:landing-titles';
const INTERVIEWS = 'virtual:interview-index';
const RESOLVED_INTERVIEWS = '\0' + INTERVIEWS;

interface RawLesson {
  id: string;
  title: string;
  branch: string;
  prerequisites?: string[];
  missions?: { id: string; title: string; type: string; xp: number }[];
}

export function lessonIndex(): Plugin {
  const root = resolve(__dirname, '../src/content');
  const files = (): { roadmap: string; path: string }[] =>
    readdirSync(root)
      .filter((d) => statSync(join(root, d)).isDirectory())
      .sort()
      .flatMap((roadmap) =>
        readdirSync(join(root, roadmap))
          .filter((f) => f.endsWith('.yaml'))
          .sort()
          .map((f) => ({ roadmap, path: join(root, roadmap, f) })),
      );
  return {
    name: 'opsipelago-lesson-index',
    resolveId: (id) => ([ID, INTERVIEWS, SUMMARIES, TITLES, LANDING_TITLES].includes(id) ? '\0' + id : undefined),
    load(id) {
      if (id === RESOLVED_INTERVIEWS) {
        const list = readdirSync(root)
          .filter((d) => statSync(join(root, d)).isDirectory() && existsSync(join(root, d, 'interviews')))
          .sort()
          .flatMap((roadmap) =>
            readdirSync(join(root, roadmap, 'interviews'))
              .filter((f) => f.endsWith('.yaml'))
              .sort()
              .map((f) => {
                const path = join(root, roadmap, 'interviews', f);
                this.addWatchFile(path);
                const s = parse(readFileSync(path, 'utf8')) as { id: string; title: string; role: string; roadmaps: string[]; minutes: number; xp: number; summary: string; followUps?: unknown[] };
                return { id: s.id, roadmap, file: `./${roadmap}/interviews/${f}`, title: s.title, role: s.role, roadmaps: s.roadmaps, minutes: s.minutes, xp: s.xp, summary: s.summary, followUps: (s.followUps ?? []).length };
              }),
          );
        return `export default ${JSON.stringify(list)};`;
      }
      if (id === '\0' + TITLES || id === '\0' + LANDING_TITLES) {
        const lessons = files().map(({ path }) => {
          this.addWatchFile(path);
          return parse(readFileSync(path, 'utf8')) as RawLesson;
        });
        if (id === '\0' + TITLES) return `export default ${JSON.stringify(lessons.flatMap((l) => (l.missions ?? []).map((m) => m.title)))};`;
        const shown = lessons.flatMap((l) => (l.missions ?? []).filter((m) => m.id === FEATURED_BOSS || ((FIRST_LESSONS as readonly string[]).includes(l.id) && m.type !== 'quiz')));
        return `export default ${JSON.stringify(Object.fromEntries(shown.map((m) => [m.id, m.title])))};`;
      }
      if (id === RESOLVED_SUMMARIES) {
        const summaries: Record<string, string> = {};
        const stages: Record<string, string[]> = {};
        for (const dir of ['capstones', 'exams'])
          for (const roadmap of readdirSync(root).filter((d) => statSync(join(root, d)).isDirectory() && existsSync(join(root, d, dir))).sort())
            for (const f of readdirSync(join(root, roadmap, dir)).filter((f) => f.endsWith('.yaml')).sort()) {
              const path = join(root, roadmap, dir, f);
              this.addWatchFile(path);
              const x = parse(readFileSync(path, 'utf8')) as { id: string; summary: string; stages?: { title: string }[] };
              summaries[x.id] = x.summary;
              if (x.stages) stages[x.id] = x.stages.map((s) => s.title);
            }
        return `export default ${JSON.stringify(summaries)};\nexport const stages = ${JSON.stringify(stages)};`;
      }
      if (id !== RESOLVED) return;
      const index = files().map(({ roadmap, path }) => {
        this.addWatchFile(path);
        const l = parse(readFileSync(path, 'utf8')) as RawLesson;
        return {
          id: l.id,
          roadmap,
          file: `./${roadmap}/${path.split('/').pop()}`,
          title: l.title,
          branch: l.branch,
          prerequisites: l.prerequisites ?? [],
          missions: (l.missions ?? []).map((m) => ({ id: m.id, type: m.type, xp: m.xp })),
        };
      });
      const capstones = readdirSync(root)
        .filter((d) => statSync(join(root, d)).isDirectory() && existsSync(join(root, d, 'capstones')))
        .sort()
        .flatMap((roadmap) =>
          readdirSync(join(root, roadmap, 'capstones'))
            .filter((f) => f.endsWith('.yaml'))
            .sort()
            .map((f) => {
              const path = join(root, roadmap, 'capstones', f);
              this.addWatchFile(path);
              const c = parse(readFileSync(path, 'utf8')) as { id: string; title: string; stages?: { id: string; xp: number }[] };
              return { id: c.id, roadmap, file: `./${roadmap}/capstones/${f}`, title: c.title, stages: (c.stages ?? []).map((s) => ({ id: s.id, xp: s.xp })) };
            }),
        );
      const examSims = readdirSync(root)
        .filter((d) => statSync(join(root, d)).isDirectory() && existsSync(join(root, d, 'exams')))
        .sort()
        .flatMap((roadmap) =>
          readdirSync(join(root, roadmap, 'exams'))
            .filter((f) => f.endsWith('.yaml'))
            .sort()
            .map((f) => {
              const path = join(root, roadmap, 'exams', f);
              this.addWatchFile(path);
              const e = parse(readFileSync(path, 'utf8')) as { id: string; title: string; modelledOn: string; minutes: number; passPercent: number; xp: number; tasks?: unknown[] };
              return { id: e.id, roadmap, file: `./${roadmap}/exams/${f}`, title: e.title, modelledOn: e.modelledOn, minutes: e.minutes, passPercent: e.passPercent, xp: e.xp, tasks: (e.tasks ?? []).length };
            }),
        );
      // Lessons and missions go out as arrays, not objects, and are rebuilt in the browser: the catalog is on the first
      // load, and the repeated keys were a third of its size (step 156).
      // Step 187: rows are grouped by folder (in order), and a file named `NN-<id>.yaml` is sent as the number NN only.
      const types = [...new Set(index.flatMap((l) => l.missions.map((m) => m.type)))];
      const groups: [string, unknown[][]][] = [];
      for (const l of index) {
        if (groups.at(-1)?.[0] !== l.roadmap) groups.push([l.roadmap, []]);
        const base = l.file.slice(l.roadmap.length + 3, -5);
        const m = /^(\d+)-(.*)$/.exec(base);
        const f = m && m[2] === l.id ? Number(m[1]) : base;
        groups.at(-1)![1].push([l.id, f, l.title, l.branch, l.prerequisites, l.missions.map((x) => [x.id, types.indexOf(x.type), x.xp])]);
      }
      const lessons =
        `const T = ${JSON.stringify(types)};\n` +
        `const pad = (n) => String(n).padStart(2, '0');\n` +
        `export default ${JSON.stringify(groups)}.flatMap(([roadmap, rows]) => rows.map(([id, f, title, branch, prerequisites, ms]) => ` +
        '({ id, roadmap, file: `./${roadmap}/${typeof f === "number" ? `${pad(f)}-${id}` : f}.yaml`, title, branch, prerequisites, missions: ms.map(([id, t, xp]) => ({ id, type: T[t], xp })) })));\n';
      return lessons + `export const capstones = ${JSON.stringify(capstones)};\nexport const examSims = ${JSON.stringify(examSims)};`;
    },
    handleHotUpdate({ file, server }) {
      if (!file.startsWith(root) || !file.endsWith('.yaml')) return;
      for (const r of [ID, INTERVIEWS, SUMMARIES, TITLES, LANDING_TITLES].map((v) => '\0' + v)) {
        const mod = server.moduleGraph.getModuleById(r);
        if (mod) server.moduleGraph.invalidateModule(mod);
      }
    },
  };
}
