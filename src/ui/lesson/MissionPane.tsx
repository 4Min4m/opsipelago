import { useEffect, useRef, useState } from 'react';
import type { WinShare } from '../share/celebrate';
import { WinShareButtons } from '../share/WinShareButtons';
import type { BadgeDef } from '../../game/badges';
import type { QuizSession } from '../../game/quiz';
import type { NotebookSession } from '../../game/notebook';
import type { MissionSession } from '../../game/session';
import type { Lesson } from '../../game/types';
import type { CheckResult } from '../../game/validators';
import { Hearts } from './Hearts';
import { Markdown } from '../Markdown';
import { StagePractice } from '../guide/RealPractice';
import { FurtherReading } from './FurtherReading';
import { LearnPanel } from './LearnPanel';
import { Walkthrough } from './Walkthrough';
import { HintPanel, Objectives } from './MissionStates';
import { ReportLink } from '../ReportLink';
import { branchTitle } from '../../game/library';

interface Props {
  lesson: Lesson;
  missionIndex: number;
  session: MissionSession | QuizSession | NotebookSession;
  hearts: number;
  /** Set once the mission has been completed and scored. */
  reward: RewardView | null;
  /** Recall challenges hide hints and the theory. */
  mode: 'lesson' | 'review';
  /** Results of the last explicit "Check" press, if it failed. */
  feedback: CheckResult[] | null;
  mistakes: string[];
  onCheck: () => void;
  onHint: () => void;
  /** Show the reference solution (stuck learners; no bonus XP). */
  onWalkthrough?: () => void;
  /** "I'm stuck": opens the stuck panel under the terminal (terminal missions). */
  onStuck?: () => void;
  onReset: () => void;
  /** Out of hearts: refill and start the mission again. */
  onRetry: () => void;
  onNext: (() => void) | null;
  nextLabel: string;
}

const TYPE_LABEL = { guided: 'Guided', free: 'Free — no hints', boss: 'Boss fight', quiz: 'Knowledge check' } as const;

/** Display model for any reward (lesson completion or recall challenge). */
export interface RewardView {
  total: number;
  lines: [string, string][];
  levelUp?: number;
  streak?: number;
  badges: BadgeDef[];
  note?: string;
  /** Stages of the path this mission finished (tier 3): the win screen offers a card for each. */
  shares?: WinShare[];
}

/** `withShares`: the panel is the win screen (knowledge checks, notebooks), so it carries the stage share buttons. */
function RewardPanel({ reward, withShares }: { reward: RewardView; withShares: boolean }) {
  return (
    <div className="reward">
      <div className="reward-total">
        +{reward.total} XP
        {reward.levelUp && <span className="level-up">Level up! → {reward.levelUp}</span>}
      </div>
      <ul className="reward-lines">
        {reward.lines.map(([label, value]) => (
          <li key={label} className={label.startsWith('Previous best') ? 'muted' : ''}>
            <span>{label}</span>
            <span>{value}</span>
          </li>
        ))}
      </ul>
      {reward.badges.length > 0 && (
        <div className="new-badges">
          {reward.badges.map((b) => (
            <div key={b.id} className="new-badge" title={b.description}>
              <span className="badge-icon" aria-hidden>
                {b.icon}
              </span>
              <span>
                <strong>Badge unlocked: {b.title}</strong>
                <br />
                <span className="muted">{b.description}</span>
              </span>
            </div>
          ))}
        </div>
      )}
      {reward.note && <p className="stats">{reward.note}</p>}
      {!!reward.streak && <p className="stats">🔥 {reward.streak}-day streak</p>}
      {!!reward.shares?.length && (
        <div className="reward-stages">
          {reward.shares.map((s) => (
            <p key={s.label}>
              <strong>Stage complete:</strong> {s.stage}, on the {s.path} path.
            </p>
          ))}
          {withShares && (
            <div className="reward-stages__actions">
              <WinShareButtons shares={reward.shares} />
            </div>
          )}
          <StagePractice tracks={reward.shares.map((s) => s.trackId)} />
        </div>
      )}
    </div>
  );
}

export function MissionPane(props: Props) {
  const { lesson, missionIndex, session, hearts, reward, feedback, mistakes, onCheck, onHint, onWalkthrough, onStuck, onReset, onRetry, onNext, nextLabel, mode } = props;
  const mission = session.mission;
  const review = mode === 'review';
  const [theoryOpen, setTheoryOpen] = useState(missionIndex === 0 && !review);
  const passed = session.status === 'passed';
  const failed = session.status === 'failed';
  const stats = session.stats;
  const hints = session.revealedHints;
  const walk = 'walkthroughShown' in session ? session : null;
  const objectives = 'objectives' in session ? session.objectives : null;
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (passed || failed) endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [passed, failed]);

  return (
    <div className="mission-pane">
      <div className="lesson-head">
        <span className="branch">{branchTitle(lesson)}</span>
        <h1>{lesson.title}</h1>
      </div>

      <details className="theory" open={theoryOpen} onToggle={(e) => setTheoryOpen((e.target as HTMLDetailsElement).open)}>
        <summary>Theory</summary>
        <Markdown text={lesson.theory} />
      </details>
      {lesson.learn && !review && <LearnPanel learn={lesson.learn} />}
      {lesson.reading?.length && !review ? <FurtherReading links={lesson.reading} /> : null}

      <section className="mission">
        {/* Which mission and its XP are in the mission bar above. */}
        <div className="mission-meta">
          <span className={`badge ${mission.type}`}>{TYPE_LABEL[mission.type]}</span>
          {mission.type === 'quiz' ? (
            <span className="badge" title="Answer every question right the first time for the bonus">
              {mission.questions?.length ?? 0} questions
            </span>
          ) : (
            <span className="badge" title="Expected number of commands — meet it for a bonus">
              par {mission.par}
            </span>
          )}
          <Hearts count={hearts} />
        </div>
        <h2>{mission.title}</h2>
        {review && <p className="stats">You solved this before. No hints this time: can you still do it?</p>}
        <Markdown text={mission.prompt} />

        {objectives && <Objectives objectives={objectives} />}

        {hints.length > 0 && (
          <HintPanel
            hints={hints}
            total={mission.hints.length}
            next={session.hasMoreHints && !review ? mission.hints[hints.length] : undefined}
            onNext={onHint}
          />
        )}

        {walk?.walkthroughShown && (
          <Walkthrough
            steps={mission.solution ?? []}
            explain={mission.explain}
            stepLabel={mission.notebook ? 'Cell' : undefined}
            note={
              mission.notebook
                ? 'One way to solve it, cell by cell. Type each cell yourself and run it — that is where the learning happens. The mission still counts, without bonus XP.'
                : 'One way to solve it. Type the steps yourself and read what each one prints — that is where the learning happens. The mission still counts, without bonus XP.'
            }
          />
        )}

        {mistakes.length > 0 && !failed && (
          <div className="notice warn" role="alert">
            {mistakes.map((m, i) => (
              <Markdown key={i} text={'⚠ ' + m + ' (−1 ♥)'} />
            ))}
            {!passed && <p className="stats">This can't be undone here: press Reset to restore the starting machine.</p>}
          </div>
        )}

        {!passed && !failed && feedback && (
          <div className="notice error" role="status">
            <strong>Not yet (−1 ♥):</strong>
            <ul>
              {feedback.map((r, i) => (
                <li key={i} className={r.passed ? 'ok' : 'todo'}>
                  <Markdown text={(r.passed ? '✓ ' : '✗ ') + r.message} />
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* A boss fight shows its own lose card under the terminal. */}
        {failed && !(mission.type === 'boss' && objectives) && (
          <div className="notice error" role="alert" ref={endRef}>
            <h3>💔 Out of hearts</h3>
            <p>Wrong checks and destructive mistakes cost a heart. Take another look at the theory and try again — your hearts are refilled.</p>
            <div className="actions">
              <button className="primary" onClick={onRetry}>
                Retry mission
              </button>
            </div>
          </div>
        )}

        {passed && (
          <div className="notice success" role="status" ref={endRef}>
            <h3>✔ Mission complete</h3>
            {reward && <RewardPanel reward={reward} withShares={mission.type === 'quiz' || !!mission.notebook} />}
            <p className="stats">
              {mission.type === 'quiz'
                ? `${stats.par} questions · ${stats.failedChecks} wrong answer${stats.failedChecks === 1 ? '' : 's'}`
                : `${stats.commands} command${stats.commands === 1 ? '' : 's'} (par ${stats.par}) · ${stats.walkthrough ? 'walkthrough · ' : ''}`}
              {mission.type !== 'quiz' && <>{stats.hintsUsed} hint
              {stats.hintsUsed === 1 ? '' : 's'} · {stats.failedChecks + stats.mistakes} mistake
              {stats.failedChecks + stats.mistakes === 1 ? '' : 's'}</>}
            </p>
            {mission.explain && !walk?.walkthroughShown && <Markdown text={mission.explain} />}
            <div className="actions">
              {onNext && (
                <button className="primary" onClick={onNext}>
                  {nextLabel}
                </button>
              )}
              <button onClick={onReset}>Replay</button>
            </div>
          </div>
        )}

        {!passed && !failed && mission.type === 'quiz' && (
          <div className="actions">
            <button onClick={onReset} title="Start the knowledge check again">
              Restart
            </button>
          </div>
        )}

        {!passed && !failed && mission.type !== 'quiz' && (
          <div className="actions">
            <button className="primary" onClick={onCheck}>
              Check
            </button>
            {session.hasMoreHints && !review && hints.length === 0 && (
              <button onClick={onHint}>
                Hint ({hints.length + 1}/{mission.hints.length}, −{mission.hints[hints.length].cost} XP)
              </button>
            )}
            {walk?.walkthroughAvailable && !review && onWalkthrough && (
              <button onClick={onWalkthrough} title="Shows the reference solution step by step. The mission still counts, without the bonus XP.">
                🧭 Stuck? Show walkthrough
              </button>
            )}
            <button onClick={onReset} title="Restore the starting machine">
              Reset lab
            </button>
            {onStuck && (
              <button className="link-button" onClick={onStuck}>
                I'm stuck
              </button>
            )}
          </div>
        )}
      </section>
      <p className="report-row">
        <ReportLink
          context={() => ({
            where: `lesson "${lesson.title}"${review ? ', recall challenge' : ''}`,
            lessonId: lesson.id,
            step: `mission ${missionIndex + 1} of ${lesson.missions.length} (${mission.id})`,
            commands: 'typedCommands' in session ? session.typedCommands() : undefined,
            failing: feedback?.filter((r) => !r.passed).map((r) => r.message),
          })}
        />
      </p>
    </div>
  );
}
