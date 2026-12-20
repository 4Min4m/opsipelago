/**
 * An authored interview scenario (step 164): the brief with the interviewer's opening line, the hands-on part on a
 * broken machine (a MissionSession, timed but never cut off), one-answer follow-up questions, and the debrief with
 * the score, the rubric and what was wrong. Recorded like a random interview (`scenarioResult`).
 */
import { useEffect, useMemo, useState } from 'react';
import type { BadgeDef } from '../../game/badges';
import { formatClock } from '../../game/interview';
import { PASS_PERCENT, scenarioMission, scenarioResult, ScenarioScore, scoreScenario, type InterviewScenario } from '../../game/interviewScenario';
import { scoreTask } from '../../game/examScore';
import { loadPacks, packsForMissions } from '../../game/packs';
import { correctAnswerText, grade, type AnswerResult, type Response } from '../../game/quiz';
import { MissionSession } from '../../game/session';
import { Button } from '../components/Button';
import { PaneTab, WorkspaceTabs } from '../lesson/WorkspaceTabs';
import { QuestionView } from '../lesson/QuizRunner';
import { Markdown } from '../Markdown';
import { actions } from '../state';
import { TerminalPane } from '../terminal/TerminalPane';

type Phase =
  | { kind: 'brief' }
  | { kind: 'hands-on'; session: MissionSession; startedAt: number }
  | { kind: 'questions'; fix: { passed: number; total: number; guardsBroken: number }; elapsedMs: number; index: number; correct: number; answered: AnswerResult | null }
  | { kind: 'debrief'; score: ScenarioScore; badges: BadgeDef[] };

export function ScenarioInterview({ scenario, onExit }: { scenario: InterviewScenario; onExit: () => void }) {
  const mission = useMemo(() => scenarioMission(scenario), [scenario]);
  const [phase, setPhase] = useState<Phase>({ kind: 'brief' });
  const [starting, setStarting] = useState(false);

  const start = () => {
    setStarting(true);
    void loadPacks(packsForMissions([mission])).then(() => setPhase({ kind: 'hands-on', session: new MissionSession(mission), startedAt: Date.now() }));
  };

  if (phase.kind === 'brief') {
    return (
      <div className="iv-page">
        <p className="iv-eyebrow">Practice interview · {scenario.role}</p>
        <h1 className="iv-title">{scenario.title}</h1>
        <p className="iv-facts">
          {scenario.minutes} min hands-on · {scenario.followUps.length} follow-up questions · no hints
        </p>
        <blockquote className="iv-quote">
          <Markdown text={scenario.opening} />
        </blockquote>
        <ul className="iv-rules">
          <li>First the hands-on part: a broken machine and a task. Take your time; the clock shows the interview's length but does not stop you.</li>
          <li>Then {scenario.followUps.length} questions about what you did, one answer each.</li>
          <li>At the end: your score, what a strong answer covers, and the interviewer's debrief. {PASS_PERCENT}% is a pass.</li>
        </ul>
        <div className="iv-actions">
          <Button onClick={start} disabled={starting}>
            {starting ? 'Preparing the machine…' : 'Start the interview'}
          </Button>
          <Button variant="secondary" onClick={onExit}>
            Back
          </Button>
        </div>
      </div>
    );
  }

  if (phase.kind === 'hands-on') {
    return (
      <HandsOn
        scenario={scenario}
        session={phase.session}
        startedAt={phase.startedAt}
        onDone={() => {
          const t = scoreTask({ missionId: mission.id, title: mission.title, branch: '', weight: 1 }, mission, phase.session);
          setPhase({ kind: 'questions', fix: t, elapsedMs: Date.now() - phase.startedAt, index: 0, correct: 0, answered: null });
        }}
      />
    );
  }

  if (phase.kind === 'questions') {
    const q = scenario.followUps[phase.index];
    const last = phase.index + 1 >= scenario.followUps.length;
    return (
      <div className="iv-page">
        <p className="iv-eyebrow">
          Follow-up {phase.index + 1}/{scenario.followUps.length}
        </p>
        <div className="quiz-card iv-followup">
          <QuestionView
            key={phase.index}
            mode="once"
            question={q}
            seed={phase.index + 1}
            answered={phase.answered}
            onSubmit={(r: Response) => {
              const correct = grade(q, r);
              setPhase({ ...phase, correct: phase.correct + (correct ? 1 : 0), answered: { correct, explain: q.explain, correctAnswer: correctAnswerText(q) } });
            }}
            onContinue={() => {
              if (!last) return setPhase({ ...phase, index: phase.index + 1, answered: null });
              const score = scoreScenario(scenario, phase.fix, phase.correct, scenario.followUps.length, phase.elapsedMs);
              setPhase({ kind: 'debrief', score, badges: actions().recordInterview(scenarioResult(score)) });
            }}
          />
        </div>
      </div>
    );
  }

  const s = phase.score;
  return (
    <div className="iv-page">
      <p className={`iv-eyebrow ${s.passed ? 'is-pass' : 'is-fail'}`}>{s.passed ? 'Passed' : 'Interview over'}</p>
      <h1 className="iv-title">{s.passed ? 'You passed!' : 'Not this time'}</h1>
      <p className="iv-score">
        <span>
          <b>{s.percent}%</b> score
        </span>
        <span>
          <b>
            {s.checksPassed}/{s.checksTotal}
          </b>{' '}
          of the fix
        </span>
        <span>
          <b>
            {s.followUpsCorrect}/{s.followUpsTotal}
          </b>{' '}
          follow-ups
        </span>
        <span>
          <b>{formatClock(s.elapsedMs)}</b> {s.overTime ? `(over the ${scenario.minutes} min)` : 'hands-on'}
        </span>
        <span>
          <b>+{s.xp}</b> XP
        </span>
      </p>
      {s.guardsBroken > 0 && <p className="iv-note">The fix broke something the interviewer asked you to keep, so it counts for half.</p>}
      {phase.badges.map((b) => (
        <p key={b.id} className="iv-badge">
          <span aria-hidden>{b.icon}</span> <strong>Badge unlocked: {b.title}</strong>
        </p>
      ))}
      <section className="iv-section" aria-labelledby="iv-rubric">
        <h2 id="iv-rubric" className="iv-h2">
          What a strong answer covers
        </h2>
        <p className="iv-lead">Compare it with what you did; interviewers score the way you work, not only the result.</p>
        <ul className="iv-rubric">
          {scenario.rubric.map((r) => (
            <li key={r}>
              <Markdown text={r} />
            </li>
          ))}
        </ul>
      </section>
      <section className="iv-section" aria-labelledby="iv-debrief">
        <h2 id="iv-debrief" className="iv-h2">
          The interviewer's debrief
        </h2>
        <div className="iv-debrief">
          <Markdown text={scenario.debrief} />
        </div>
      </section>
      <section className="iv-section" aria-labelledby="iv-solution">
        <h2 id="iv-solution" className="iv-h2">
          One way to solve it
        </h2>
        <pre className="iv-solution">{scenario.solution.map((l) => `$ ${l}`).join('\n')}</pre>
      </section>
      <div className="iv-actions">
        <Button onClick={() => setPhase({ kind: 'brief' })}>Try it again</Button>
        <Button variant="secondary" onClick={onExit}>
          Other interviews
        </Button>
      </div>
    </div>
  );
}

function HandsOn({ scenario, session, startedAt, onDone }: { scenario: InterviewScenario; session: MissionSession; startedAt: number; onDone: () => void }) {
  const [now, setNow] = useState(Date.now());
  const [solved, setSolved] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [tab, setTab] = useState<PaneTab>('task');
  const left = scenario.minutes * 60_000 - (now - startedAt);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  return (
    <div className="workspace interview" data-tab={tab}>
      <WorkspaceTabs tab={tab} onChange={setTab} workLabel="Terminal" lessons={false} />
      <div className="mission-pane">
        <div className="iv-bar">
          <span className="iv-eyebrow">Hands-on · {scenario.role}</span>
          <span className={`iv-clock${left < 60_000 ? ' is-urgent' : ''}`} role="timer" aria-label={left >= 0 ? 'Time left' : 'Over time'}>
            {left >= 0 ? formatClock(left) : `+${formatClock(-left)}`}
          </span>
        </div>
        <h2 className="iv-question">{scenario.title}</h2>
        <blockquote className="iv-quote">
          <Markdown text={scenario.opening} />
        </blockquote>
        <Markdown text={scenario.prompt} />
        {feedback && !solved && (
          <p className="iv-feedback" role="status">
            {feedback}
          </p>
        )}
        {solved ? (
          <div className="iv-solved" role="status">
            <p className="iv-solved__title">✓ Fixed</p>
            <Button onClick={onDone}>On to the follow-up questions</Button>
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
            <Button variant="secondary" onClick={onDone}>
              Stop here, go to the questions
            </Button>
          </div>
        )}
      </div>
      <main className="terminal-area">
        <TerminalPane
          shell={session.shell}
          banner={`\x1b[1;35m🎤 Interview\x1b[0m: \x1b[1m${scenario.title}\x1b[0m\n\n`}
          execute={(line) => {
            const { result, events } = session.run(line);
            if (events.some((e) => e.type === 'passed')) setSolved(true);
            return result;
          }}
          onCommand={() => (session.status === 'passed' ? '\n\x1b[1;32m✔ Fixed. Move on to the follow-up questions when you are ready.\x1b[0m\n\n' : undefined)}
          onFileSaved={() => {
            if (session.reevaluate().some((e) => e.type === 'passed')) setSolved(true);
          }}
        />
      </main>
    </div>
  );
}
