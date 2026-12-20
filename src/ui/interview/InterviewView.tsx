import { useCallback, useEffect, useMemo, useState } from 'react';
import type { BadgeDef } from '../../game/badges';
import {
  formatClock,
  INTERVIEW_QUESTIONS,
  INTERVIEW_TIME_MS,
  interviewPool,
  InterviewResult,
  pickInterview,
  scoreInterview,
} from '../../game/interview';
import { loadMissions } from '../../content/load';
import { interviewCatalog, loadScenario } from '../../content/interviews';
import { byRole, scenariosOf, type InterviewScenario } from '../../game/interviewScenario';
import { ScenarioInterview } from './ScenarioInterview';
import { loadPacks, packsForMissions } from '../../game/packs';
import { MissionSession } from '../../game/session';
import type { Mission } from '../../game/types';
import { PaneTab, WorkspaceTabs } from '../lesson/WorkspaceTabs';
import { Markdown } from '../Markdown';
import { navigate } from '../router';
import { actions, useProgress, useRoadmap } from '../state';
import { TerminalPane } from '../terminal/TerminalPane';
import { Button } from '../components/Button';
import './interview.css';

type Phase = { kind: 'intro' } | { kind: 'scenario'; scenario: InterviewScenario } | { kind: 'running'; questions: Mission[]; index: number; solved: boolean[]; startedAt: number } | { kind: 'done'; result: InterviewResult; badges: BadgeDef[] };

export function InterviewView() {
  const progress = useProgress();
  const { roadmap, lessons } = useRoadmap();
  const pool = interviewPool(progress, lessons);
  const [phase, setPhase] = useState<Phase>({ kind: 'intro' });
  const scenarios = scenariosOf(roadmap.id, interviewCatalog);
  const openScenario = (id: string) => void loadScenario(id).then((scenario) => setPhase({ kind: 'scenario', scenario }));

  // The clock starts once the picked missions are loaded.
  const start = () =>
    void loadMissions(pickInterview(pool, INTERVIEW_QUESTIONS, Date.now()).map((m) => m.id))
      .then((questions) => loadPacks(packsForMissions(questions)).then(() => questions))
      .then((questions) => setPhase({ kind: 'running', questions, index: 0, solved: [], startedAt: Date.now() }));

  const finish = useCallback((solved: boolean[], total: number, startedAt: number) => {
    const result = scoreInterview(solved.filter(Boolean).length, total, Date.now() - startedAt);
    const badges = actions().recordInterview(result);
    setPhase({ kind: 'done', result, badges });
  }, []);

  if (phase.kind === 'scenario') return <ScenarioInterview scenario={phase.scenario} onExit={() => setPhase({ kind: 'intro' })} />;

  if (phase.kind === 'intro') {
    const short = pool.length < INTERVIEW_QUESTIONS;
    return (
      <div className="iv-page">
        <p className="iv-eyebrow">Interview Mode</p>
        <h1 className="iv-title">Practical interviews</h1>
        {scenarios.length > 0 && (
          <section className="iv-section" aria-labelledby="iv-scenarios">
            <h2 id="iv-scenarios" className="iv-h2">
              Practice interviews
            </h2>
            <p className="iv-lead">
              A broken machine, an interviewer's opening line, a few follow-up questions, then a debrief with what a strong answer covers. Open to
              everyone; no lessons needed first.
            </p>
            {byRole(scenarios).map(({ role, scenarios: group }) => (
              <div key={role} className="iv-group">
                <h3 className="iv-group__role">{role}</h3>
                <ul className="iv-list" aria-label={role}>
                  {group.map((s) => (
                    <li key={s.id} className="iv-card">
                      <h4 className="iv-card__title">{s.title}</h4>
                      <p className="iv-card__summary">{s.summary}</p>
                      <p className="iv-facts">
                        {s.minutes} min hands-on · {s.followUps} follow-ups · up to {s.xp} XP
                      </p>
                      <div>
                        <Button variant="secondary" onClick={() => openScenario(s.id)} aria-label={`Open the interview: ${s.title}`}>
                          Open
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        )}
        <h2 className="iv-h2">Random replay</h2>
        <p className="iv-facts">
          {INTERVIEW_QUESTIONS} missions · {formatClock(INTERVIEW_TIME_MS)} on the clock · no hints
        </p>
        <p className="iv-lead">
          You'll get <strong>{INTERVIEW_QUESTIONS} random missions</strong> you have already completed, with{' '}
          <strong>{formatClock(INTERVIEW_TIME_MS)} minutes</strong> on the clock. No hints, no theory; just you and the terminal, like a practical
          interview.
        </p>
        <ul className="iv-rules">
          <li>Each solved question earns XP; solving all of them in time is a pass (+bonus).</li>
          <li>You can skip a question, but it counts as unsolved.</li>
          <li>Wrong checks don't cost hearts here, but the clock keeps running.</li>
        </ul>
        {progress.interviews.attempts > 0 && (
          <p className="iv-record">
            Your record: {progress.interviews.passed}/{progress.interviews.attempts} passed
            {progress.interviews.bestMs !== null && `, best time ${formatClock(progress.interviews.bestMs)}`}.
          </p>
        )}
        {short && (
          <p className="iv-note">
            Finish {INTERVIEW_QUESTIONS - pool.length} more hands-on {INTERVIEW_QUESTIONS - pool.length === 1 ? 'mission' : 'missions'} first: the questions
            are drawn from missions you have solved.
          </p>
        )}
        <div className="iv-actions">
          <Button disabled={short} onClick={start}>
            Start the clock
          </Button>
          <Button variant="secondary" onClick={() => navigate({ view: 'tree' })}>
            Back to the map
          </Button>
        </div>
      </div>
    );
  }

  if (phase.kind === 'done') {
    const r = phase.result;
    return (
      <div className="iv-page">
        <p className={`iv-eyebrow ${r.passed ? 'is-pass' : 'is-fail'}`}>{r.passed ? 'Passed' : 'Interview over'}</p>
        <h1 className="iv-title">{r.passed ? 'You passed!' : 'Not this time'}</h1>
        <p className="iv-score">
          <span>
            <b>
              {r.solved}/{r.total}
            </b>{' '}
            solved
          </span>
          <span>
            <b>{formatClock(r.elapsedMs)}</b> {!r.passed && r.elapsedMs > INTERVIEW_TIME_MS ? 'over time' : 'taken'}
          </span>
          <span>
            <b>+{r.xp}</b> XP
          </span>
        </p>
        {phase.badges.map((b) => (
          <p key={b.id} className="iv-badge">
            <span aria-hidden>{b.icon}</span> <strong>Badge unlocked: {b.title}</strong>
          </p>
        ))}
        <div className="iv-actions">
          <Button onClick={() => setPhase({ kind: 'intro' })}>Try another</Button>
          <Button variant="secondary" onClick={() => navigate({ view: 'tree' })}>
            Back to the map
          </Button>
        </div>
      </div>
    );
  }

  return (
    <Question
      key={phase.index}
      mission={phase.questions[phase.index]}
      number={phase.index + 1}
      total={phase.questions.length}
      startedAt={phase.startedAt}
      onDone={(ok) => {
        const solved = [...phase.solved, ok];
        if (phase.index + 1 >= phase.questions.length) finish(solved, phase.questions.length, phase.startedAt);
        else setPhase({ ...phase, index: phase.index + 1, solved });
      }}
      onTimeout={() => finish(phase.solved, phase.questions.length, phase.startedAt)}
    />
  );
}

function Question(props: { mission: Mission; number: number; total: number; startedAt: number; onDone: (solved: boolean) => void; onTimeout: () => void }) {
  const { mission, number, total, startedAt, onDone, onTimeout } = props;
  const session = useMemo(() => new MissionSession(mission), [mission]);
  const [now, setNow] = useState(Date.now());
  const [feedback, setFeedback] = useState<string | null>(null);
  const [solved, setSolved] = useState(false);
  const left = INTERVIEW_TIME_MS - (now - startedAt);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (left <= 0) onTimeout();
  }, [left, onTimeout]);

  const [tab, setTab] = useState<PaneTab>('task');

  return (
    <div className="workspace interview" data-tab={tab}>
      <WorkspaceTabs tab={tab} onChange={setTab} workLabel="Terminal" lessons={false} />
      <div className="mission-pane">
        <div className="iv-bar">
          <span className="iv-eyebrow">
            Question {number}/{total}
          </span>
          <span className={`iv-clock${left < 60_000 ? ' is-urgent' : ''}`} role="timer" aria-label="Time left">
            {formatClock(left)}
          </span>
        </div>
        <h2 className="iv-question">{mission.title}</h2>
        <Markdown text={mission.prompt} />
        {feedback && !solved && (
          <p className="iv-feedback" role="status">
            {feedback}
          </p>
        )}
        {solved ? (
          <div className="iv-solved" role="status">
            <p className="iv-solved__title">✓ Solved</p>
            <Button onClick={() => onDone(true)}>{number < total ? 'Next question →' : 'Finish interview'}</Button>
          </div>
        ) : (
          <div className="iv-actions">
            <Button
              onClick={() => {
                const v = session.check();
                if (v.passed) setSolved(true);
                else setFeedback(`Not yet: ${v.results.filter((r) => !r.passed).length} requirement(s) unmet.`);
              }}
            >
              Check
            </Button>
            <Button variant="secondary" onClick={() => onDone(false)}>
              Skip
            </Button>
          </div>
        )}
      </div>
      <main className="terminal-area">
        <TerminalPane
          shell={session.shell}
          banner={`\x1b[1;35m🎤 Interview\x1b[0m — question ${number}/${total}: \x1b[1m${mission.title}\x1b[0m\n\n`}
          execute={(line) => {
            const { result, events } = session.run(line);
            if (events.some((e) => e.type === 'passed')) setSolved(true);
            return result;
          }}
          onCommand={() => (session.status === 'passed' ? '\n\x1b[1;32m✔ Solved!\x1b[0m\n\n' : undefined)}
          onFileSaved={() => {
            if (session.reevaluate().some((e) => e.type === 'passed')) setSolved(true);
          }}
        />
      </main>
    </div>
  );
}
