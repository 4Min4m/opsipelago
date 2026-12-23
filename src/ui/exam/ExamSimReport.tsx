import { useState } from 'react';
import { APP_NAME } from '../../config/site';
import type { BadgeDef } from '../../game/badges';
import type { ExamSim, ExamSimResult } from '../../game/examSim';
import { Button } from '../components/Button';
import { AchievementShare } from '../share/AchievementShare';
import { useCountUp } from '../lesson/MissionStates';
import { Markdown } from '../Markdown';
import { navigate } from '../router';
import { achievementUrl } from '../share/achievementCards';
import { useProgress } from '../state';
import { ExamHistory } from './ExamHistory';
import { examSimCard, examSimPost, practiseNext, tasksCorrect, usedText } from './simParts';
import './examsim.css';

interface Props {
  exam: ExamSim;
  result: ExamSimResult;
  xp: number;
  badges: BadgeDef[];
  onRetry: () => void;
}

/** C: the results. The score counts up, each domain against the pass mark, what to practise next, every task on demand. */
export function ExamSimReport({ exam, result, xp, badges, onRetry }: Props) {
  const record = useProgress((p) => p.exams[exam.id]);
  const [share, setShare] = useState(false);
  const [review, setReview] = useState(false);
  const score = useCountUp(result.percent);
  const next = practiseNext(result, exam.passPercent);
  return (
    <div className="xs-results">
      <p className={`xs-eyebrow ${result.passed ? 'is-pass' : 'is-fail'}`}>
        {result.passed ? 'Practice passed' : 'Not passed yet'} · {exam.title}
      </p>
      <div className="xs-results__top">
        <p className="xs-score" aria-label={`Score ${result.percent}%`}>
          {score}%
        </p>
        <p className="xs-results__meta">
          pass mark {exam.passPercent}%
          <br />
          time {usedText(result.elapsedMs)} of {usedText(exam.minutes * 60_000)}
          <br />
          {tasksCorrect(result)} of {result.tasks.length} tasks correct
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
          const low = d.percent < exam.passPercent;
          return (
            <li key={d.domain} className={low ? 'is-low' : ''}>
              <span className="xs-domains__name">{d.domain}</span>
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
      <p className="xs-next">
        {next ? (
          <>
            Practise next: <strong>{next}</strong>. Open the tasks below to see the reference solutions for it.
          </>
        ) : (
          <>Every area reached the pass mark. The tasks below show a reference solution for each one.</>
        )}
      </p>
      <div className="xs-actions">
        {result.passed && <Button onClick={() => setShare(true)}>Share result</Button>}
        <Button variant="secondary" aria-expanded={review} aria-controls="xs-review" onClick={() => setReview(!review)}>
          {review ? 'Hide the tasks' : `Review all ${result.tasks.length} tasks`}
        </Button>
        <Button variant="secondary" onClick={onRetry}>
          Take it again
        </Button>
        <Button variant="text" onClick={() => navigate({ view: 'exams' })}>
          All exams
        </Button>
      </div>
      <p className="xs-honest">Practice result on {APP_NAME}. Not an official certification.</p>

      {review && (
        <section id="xs-review" className="xs-review" aria-label="Every task">
          <p className="xs-review__hint">Open a task to see what was asked, the reference solution and why it works.</p>
          <ol>
            {result.tasks.map((s, i) => {
              const task = exam.tasks[i];
              const full = s.fraction === 1;
              return (
                <li key={s.id}>
                  <details>
                    <summary>
                      <span className={`xs-mark ${full ? 'ok' : s.fraction > 0 ? 'part' : 'none'}`} aria-label={full ? 'correct' : s.fraction > 0 ? 'partly correct' : 'not correct'}>
                        {full ? '✓' : s.fraction > 0 ? '◐' : '✕'}
                      </span>
                      <strong>{task.title}</strong>
                      <span className="xs-review__meta">
                        {task.context ?? task.host ?? 'workstation'} · {s.points}/{s.weight} points · {s.passed}/{s.total} requirements
                        {s.guardsBroken > 0 && ' · broke something it had to keep (half credit)'}
                      </span>
                    </summary>
                    <div className="xs-review__body">
                      <Markdown text={task.prompt} />
                      <h3>Reference solution</h3>
                      <pre>
                        <code>{task.solution.join('\n')}</code>
                      </pre>
                      {task.explain && (
                        <>
                          <h3>Why</h3>
                          <Markdown text={task.explain} />
                        </>
                      )}
                    </div>
                  </details>
                </li>
              );
            })}
          </ol>
        </section>
      )}
      {record && (
        <div className="xs-record">
          <ExamHistory record={record} passPercent={exam.passPercent} />
        </div>
      )}
      {result.passed && (
        <AchievementShare
          open={share}
          onClose={() => setShare(false)}
          title="Share this result"
          card={examSimCard(exam, result)}
          postText={examSimPost(exam, result)}
          url={achievementUrl('exam-sim')}
        />
      )}
    </div>
  );
}
