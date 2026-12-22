import { APP_NAME } from '../../config/site';
import type { BadgeDef } from '../../game/badges';
import { taskKey, type ExamDef, type ExamResult } from '../../game/exams';
import { Markdown } from '../Markdown';
import type { Roadmap } from '../../game/roadmaps';
import type { LessonMeta } from '../../game/types';
import { Button } from '../components/Button';
import { useCountUp } from '../lesson/MissionStates';
import { navigate } from '../router';
import { useProgress } from '../state';
import { ExamHistory } from './ExamHistory';
import { usedText } from './simParts';
import './examsim.css';
import './exam.css';

interface Props {
  def: ExamDef;
  result: ExamResult;
  xp: number;
  badges: BadgeDef[];
  roadmap: Roadmap;
  lessons: LessonMeta[];
  onRetry: () => void;
}

/** The score report: the score, each domain against the pass mark, where to practise, and each task. */
export function ExamReport({ def, result, xp, badges, roadmap, lessons, onRetry }: Props) {
  const branchTitle = (id: string) => roadmap.branches.find((b) => b.id === id)?.title ?? id;
  // The lesson behind the domain's first task (a domain of a borrowing roadmap holds lessons from several folders).
  const lessonOf = (branch: string) => {
    const ids = new Set(result.tasks.filter((t) => t.branch === branch).map((t) => t.missionId));
    return lessons.find((l) => l.missions.some((m) => ids.has(m.id)));
  };
  const record = useProgress((p) => p.exams[def.id]);
  const score = useCountUp(result.percent);
  const correct = result.tasks.filter((t) => t.fraction === 1).length;
  return (
    <div className="xs-results">
      <p className={`xs-eyebrow ${result.passed ? 'is-pass' : 'is-fail'}`}>
        {result.passed ? 'Practice passed' : 'Not passed yet'} · {def.title}
      </p>
      <div className="xs-results__top">
        <p className="xs-score" aria-label={`Score ${result.percent}%`}>
          {score}%
        </p>
        <p className="xs-results__meta">
          pass mark {def.passPercent}%
          <br />
          time {usedText(result.elapsedMs)} of {usedText(def.minutes * 60_000)}
          <br />
          {correct} of {result.tasks.length} {def.questions ? 'tasks and questions' : 'tasks'} correct
        </p>
      </div>
      {(xp > 0 || badges.length > 0) && (
        <p className="xs-rewards">
          {xp > 0 && <strong>+{xp} XP</strong>}
          {badges.map((b) => (
            <span key={b.id}>
              {' '}
              {b.icon} Badge unlocked: {b.title}
            </span>
          ))}
        </p>
      )}
      <ul className="xs-domains" aria-label="Score by area">
        {result.domains.map((d) => {
          const low = d.percent < def.passPercent;
          return (
            <li key={d.branch} className={low ? 'is-low' : ''}>
              <span className="xs-domains__name">{branchTitle(d.branch)}</span>
              <span className="xs-domains__bar" aria-hidden="true">
                <i style={{ width: `${d.percent}%` }} />
              </span>
              <span className="xs-domains__pct">
                {d.percent}%<span className="xs-sr">{low ? ', below the pass mark' : ', at or above the pass mark'}</span>
              </span>
            </li>
          );
        })}
      </ul>
      {result.weak.length > 0 ? (
        <section className="xs-next ex-next" aria-labelledby="ex-next">
          <h2 id="ex-next" className="ex-next__title">
            Practise next
          </h2>
          <ul className="ex-next__list">
            {result.weak.map((branch) => {
              const lesson = lessonOf(branch);
              return (
                <li key={branch}>
                  <strong>{branchTitle(branch)}</strong>
                  {lesson && (
                    <Button variant="text" size="sm" onClick={() => navigate({ view: 'lesson', lessonId: lesson.id, mission: 0 })}>
                      Open “{lesson.title}”
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : (
        <p className="xs-next">Every area reached the pass mark.</p>
      )}
      <div className="xs-actions">
        <Button onClick={onRetry}>Take it again (new tasks)</Button>
        <Button variant="text" onClick={() => navigate({ view: 'exams' })}>
          All exams
        </Button>
      </div>
      <p className="xs-honest">Practice result on {APP_NAME}. Not an official certification.</p>

      <section className="ex-tasks" aria-labelledby="ex-tasks">
        <h2 id="ex-tasks" className="ex-section__title">
          {def.questions ? 'Tasks and questions' : 'Tasks'}
        </h2>
        <ol className="ex-tasks__list">
          {result.tasks.map((t) => {
            const full = t.fraction === 1;
            return (
              <li key={taskKey(t)}>
                <span className={`xs-mark ${full ? 'ok' : t.fraction > 0 ? 'part' : 'none'}`} aria-label={full ? 'correct' : t.fraction > 0 ? 'partly correct' : 'not correct'}>
                  {full ? '✓' : t.fraction > 0 ? '◐' : '✕'}
                </span>
                {t.question === undefined ? <span className="ex-tasks__name">{t.title}</span> : <Markdown className="ex-tasks__name ex-tasks__q" text={t.title} />}
                <span className="xs-review__meta">
                  {branchTitle(t.branch)} · {t.question === undefined ? `${t.passed}/${t.total} requirements · ${Math.round(t.fraction * 100)}%` : `question · ${full ? 'right' : 'wrong'}`}
                  {t.guardsBroken > 0 && ' · broke something it had to keep (half credit)'}
                </span>
              </li>
            );
          })}
        </ol>
      </section>
      {record && (
        <div className="xs-record">
          <ExamHistory record={record} passPercent={def.passPercent} />
        </div>
      )}
    </div>
  );
}
