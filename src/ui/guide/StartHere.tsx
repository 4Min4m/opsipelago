import { PageLoading } from '../states/Loading';
import { useEffect, useMemo, useState } from 'react';
import { guideCatalog } from '../../content/guideCatalog';
import { cachedGuide, loadGuide } from '../../content/load';
import { Guide, GuidePath, pathView, StepView } from '../../game/guide';
import { findRoadmap, Roadmap, RoadmapId } from '../../game/roadmaps';
import { nextMissionIndex } from '../../game/progress';
import { Markdown } from '../Markdown';
import { navigate } from '../router';
import { PathPractice } from './RealPractice';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import './guide.css';
import { actions, progressStore, useProgress, useRoadmap } from '../state';

/** The path picked on each roadmap, kept in the settings of the storage layer. */
function rememberedPath(roadmap: string): string | null {
  return progressStore.getState().settings.guidePaths[roadmap] ?? null;
}

function rememberPath(roadmap: string, id: string): void {
  actions().setSetting('guidePaths', { ...progressStore.getState().settings.guidePaths, [roadmap]: id });
}

const STATUS_ICON: Record<StepView['status'], string> = { done: '✓', 'in-progress': '▶', available: '○', locked: '🔒' };
const KIND_LABEL: Record<StepView['kind'], string> = { lesson: 'Lesson', capstone: 'Project', exam: 'Practice exam', examSim: 'Exam simulator' };

/**
 * The "Start here" page: how lessons work, learning paths per goal and what to read per track. `roadmapId` = the
 * path in the address (`/paths/<roadmap>`), else the active role. A guide loaded before (the first render of a
 * prerendered page, step 133b) draws at once.
 */
export function StartHere({ roadmapId }: { roadmapId?: RoadmapId }) {
  const active = useRoadmap().roadmap;
  const roadmap = roadmapId ? findRoadmap(roadmapId) : active;
  const [guide, setGuide] = useState<Guide | null | undefined>(() => cachedGuide(roadmap.id));
  useEffect(() => {
    let live = true;
    const ready = cachedGuide(roadmap.id);
    setGuide(ready);
    if (ready === undefined) loadGuide(roadmap.id).then((g) => live && setGuide(g));
    return () => {
      live = false;
    };
  }, [roadmap.id]);
  if (guide === undefined) return <PageLoading>Loading the guide…</PageLoading>;
  if (guide === null)
    return (
      <div className="sh-page">
        <h1 className="sh-title">Start here</h1>
        <p className="sh-lead">The {roadmap.title} roadmap has no guide yet. Open the skill tree to see its curriculum.</p>
      </div>
    );
  return <GuidePage guide={guide} roadmap={roadmap} />;
}

function GuidePage({ guide, roadmap }: { guide: Guide; roadmap: Roadmap }) {
  const [pathId, setPathId] = useState(() => {
    const saved = rememberedPath(roadmap.id);
    return guide.paths.some((p) => p.id === saved) ? saved! : guide.paths[0].id;
  });
  const path = guide.paths.find((p) => p.id === pathId) ?? guide.paths[0];
  const choose = (id: string) => {
    setPathId(id);
    rememberPath(roadmap.id, id);
  };
  return (
    <div className="sh-page">
      <p className="sh-eyebrow">
        <span aria-hidden>{roadmap.icon}</span> {roadmap.title}
      </p>
      <h1 className="sh-title">{guide.title}</h1>
      <Markdown className="sh-lead" text={guide.intro} />
      <details className="sh-how" open>
        <summary>How a lesson works</summary>
        <Markdown text={guide.howItWorks} />
      </details>

      <section className="sh-section" aria-labelledby="sh-paths">
        <h2 id="sh-paths" className="sh-section__title">
          Choose a learning path
        </h2>
        <ul className="sh-paths" aria-label="Learning paths">
          {guide.paths.map((p) => (
            <li key={p.id}>
              <Card className="sh-path" selected={p.id === path.id} onClick={() => choose(p.id)}>
                <span className="sh-path__icon" aria-hidden>
                  {p.icon}
                </span>
                <span className="sh-path__title">{p.title}</span>
              </Card>
            </li>
          ))}
        </ul>
        <PathPanel path={path} roadmap={roadmap} />
      </section>

      <section className="sh-section" aria-labelledby="sh-reading">
        <h2 id="sh-reading" className="sh-section__title">
          Before each track
        </h2>
        <p className="sh-section__lead">The ideas to have in mind first, and free official documentation to read alongside. Links open in a new tab.</p>
        <ul className="sh-reading">
          {guide.reading.map((r) => (
            <li key={r.track} className="dq-card sh-reading__card">
              <h3>{roadmap.tracks.find((t) => t.id === r.track)?.title ?? r.track}</h3>
              <Markdown text={r.before} />
              <ul className="sh-reading__links">
                {r.links.map((l) => (
                  <li key={l.url}>
                    <a href={l.url} target="_blank" rel="noopener noreferrer">
                      {l.title} ↗
                    </a>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </section>
      <PathPractice roadmap={roadmap} />
    </div>
  );
}

function PathPanel({ path, roadmap }: { path: GuidePath; roadmap: Roadmap }) {
  const progress = useProgress();
  const cat = useMemo(() => guideCatalog(roadmap.id), [roadmap.id]);
  const view = pathView(path, progress, cat);
  const open = (s: StepView) => {
    if (s.kind === 'lesson') {
      const lesson = cat.lessons.find((l) => l.id === s.id);
      if (lesson) navigate({ view: 'lesson', lessonId: s.id, mission: nextMissionIndex(progress, lesson) });
    } else if (s.kind === 'capstone') navigate({ view: 'projects', projectId: s.id });
    else if (s.kind === 'exam') navigate({ view: 'exams', examId: s.id });
    else navigate({ view: 'exam-sim', id: s.id });
  };
  const next = view.next >= 0 ? view.steps[view.next] : null;
  const pct = Math.round((view.done / view.steps.length) * 100);
  return (
    <section className="dq-card sh-panel" aria-label={path.title}>
      <h3 className="sh-panel__goal">{path.goal}</h3>
      <Markdown className="sh-panel__summary" text={path.summary} />
      <div className="sh-progress">
        <span className="sh-progress__bar" role="progressbar" aria-label="Steps done" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <span style={{ width: `${pct}%` }} />
        </span>
        <span className="sh-progress__text">
          {view.done}/{view.steps.length} steps done
        </span>
        {next ? (
          <Button disabled={next.status === 'locked'} onClick={() => open(next)}>
            {view.done ? 'Continue' : 'Start'}: {next.title}
          </Button>
        ) : (
          <span className="sh-progress__done">✓ Path complete</span>
        )}
      </div>
      <ol className="sh-steps">
        {view.steps.map((s, i) => (
          <li key={`${s.kind}:${s.id}`} className={`sh-step is-${s.status}${i === view.next ? ' is-next' : ''}`}>
            <button disabled={s.status === 'locked'} aria-current={i === view.next ? 'step' : undefined} onClick={() => open(s)}>
              <span className="sh-step__icon" aria-hidden>
                {STATUS_ICON[s.status]}
              </span>
              <span className="sh-step__body">
                <span className="sh-step__title">{s.title}</span>
                <span className="sh-step__meta">
                  {KIND_LABEL[s.kind]} · {s.status === 'locked' ? 'finish the steps above to unlock' : s.detail}
                </span>
                {s.note && <span className="sh-step__note">{s.note}</span>}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
