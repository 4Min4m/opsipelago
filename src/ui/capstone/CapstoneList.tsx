import { capstonesOf } from '../../content/catalog';
import { extraSummary, stageTitles } from '../../content/summaries';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { navigate } from '../router';
import { useProgress, useRoadmap } from '../state';
import '../exam/examsim.css';
import '../exam/exam.css';
import './capstone.css';

/** The capstone projects of the active roadmap, with how far the learner got. */
export function CapstoneList() {
  const { roadmap } = useRoadmap();
  const records = useProgress((p) => p.capstones);
  const projects = capstonesOf(roadmap.id);
  return (
    <div className="ex-page">
      <p className="xs-eyebrow">Capstone projects</p>
      <h1 className="xs-display">Projects</h1>
      <p className="ex-lead">
        Longer scenarios on one machine that keeps its state from stage to stage, the way real work does. A project is saved in this browser
        after every command, so you can stop and continue later. They are open at any time; the stages assume the matching lessons.
      </p>
      {!projects.length && <p className="ex-empty">The {roadmap.title} roadmap has no capstone projects yet.</p>}
      <ul className="ex-cards ex-cards--wide">
        {projects.map((c) => {
          const done = Math.min(records[c.id]?.stagesDone ?? 0, c.stages.length);
          const finished = done === c.stages.length;
          return (
            <Card as="li" key={c.id} className="ex-card">
              <p className="xs-eyebrow">
                {finished ? 'Completed' : done ? `${done}/${c.stages.length} stages done` : 'Not started'} · {c.stages.reduce((sum, s) => sum + s.xp, 0)} XP
              </p>
              <h2 className="ex-card__title">{c.title}</h2>
              <p className="ex-card__text">{extraSummary(c.id)}</p>
              <StageList titles={stageTitles(c.id)} done={done} />
              <Button variant={finished ? 'secondary' : 'primary'} className="ex-card__go" onClick={() => navigate({ view: 'projects', projectId: c.id })}>
                {finished ? 'Open again' : done ? 'Continue' : 'Start'}
              </Button>
            </Card>
          );
        })}
      </ul>
    </div>
  );
}

/** Numbered stages: done ones ticked, the current one (if any) marked. */
export function StageList({ titles, done, current }: { titles: string[]; done: number; current?: number }) {
  return (
    <ol className="cp-stages">
      {titles.map((t, i) => {
        const state = i < done ? 'is-done' : i === current ? 'is-current' : '';
        return (
          <li key={i} className={state} aria-current={i === current ? 'step' : undefined}>
            <span className="cp-stages__mark" aria-hidden="true">
              {i < done ? '✓' : i + 1}
            </span>
            {t}
            {i < done && <span className="xs-sr"> (done)</span>}
          </li>
        );
      })}
    </ol>
  );
}
