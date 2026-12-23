/**
 * Vite plugin: `virtual:lesson-index` is the catalog without the lesson content (ids, titles,
 * and, as the named exports `capstones` and `examSims`, the same for the capstone projects in
 * `<roadmap>/capstones/` and the exam simulators in `<roadmap>/exams/`;
 * branches, prerequisites and each mission's id, title, type and XP). The app shell (skill tree,
 * profile, progress store) imports only this, so the lesson texts and the simulators can load later.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { Plugin } from 'vite';

const ID = 'virtual:lesson-index';
const RESOLVED = '\0' + ID;
/** Step 164: the interview scenarios' list, a module of its own so the first load does not carry it. */
/** Step 185: the capstones' and exam simulators' summaries, only the list pages show them (off the first load). */
const SUMMARIES = 'virtual:extras-summaries';
const RESOLVED_SUMMARIES = '\0' + SUMMARIES;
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
    resolveId: (id) => (id === ID ? RESOLVED : id === INTERVIEWS ? RESOLVED_INTERVIEWS : id === SUMMARIES ? RESOLVED_SUMMARIES : undefined),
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
      if (id === RESOLVED_SUMMARIES) {
        const summaries: Record<string, string> = {};
        for (const dir of ['capstones', 'exams'])
          for (const roadmap of readdirSync(root).filter((d) => statSync(join(root, d)).isDirectory() && existsSync(join(root, d, dir))).sort())
            for (const f of readdirSync(join(root, roadmap, dir)).filter((f) => f.endsWith('.yaml')).sort()) {
              const path = join(root, roadmap, dir, f);
              this.addWatchFile(path);
              const x = parse(readFileSync(path, 'utf8')) as { id: string; summary: string };
              summaries[x.id] = x.summary;
            }
        return `export default ${JSON.stringify(summaries)};`;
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
          missions: (l.missions ?? []).map((m) => ({ id: m.id, title: m.title, type: m.type, xp: m.xp })),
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
              const c = parse(readFileSync(path, 'utf8')) as { id: string; title: string; stages?: { id: string; title: string; xp: number }[] };
              return { id: c.id, roadmap, file: `./${roadmap}/capstones/${f}`, title: c.title, stages: (c.stages ?? []).map((s) => ({ id: s.id, title: s.title, xp: s.xp })) };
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
        groups.at(-1)![1].push([l.id, f, l.title, l.branch, l.prerequisites, l.missions.map((x) => [x.id, x.title, types.indexOf(x.type), x.xp])]);
      }
      const lessons =
        `const T = ${JSON.stringify(types)};\n` +
        `const pad = (n) => String(n).padStart(2, '0');\n` +
        `export default ${JSON.stringify(groups)}.flatMap(([roadmap, rows]) => rows.map(([id, f, title, branch, prerequisites, ms]) => ` +
        '({ id, roadmap, file: `./${roadmap}/${typeof f === "number" ? `${pad(f)}-${id}` : f}.yaml`, title, branch, prerequisites, missions: ms.map(([id, title, t, xp]) => ({ id, title, type: T[t], xp })) })));\n';
      return lessons + `export const capstones = ${JSON.stringify(capstones)};\nexport const examSims = ${JSON.stringify(examSims)};`;
    },
    handleHotUpdate({ file, server }) {
      if (!file.startsWith(root) || !file.endsWith('.yaml')) return;
      for (const r of [RESOLVED, RESOLVED_INTERVIEWS, RESOLVED_SUMMARIES]) {
        const mod = server.moduleGraph.getModuleById(r);
        if (mod) server.moduleGraph.invalidateModule(mod);
      }
    },
  };
}
