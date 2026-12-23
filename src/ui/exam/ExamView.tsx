import { ExamNotice } from './ExamNotice';
import { useCallback, useEffect, useRef, useState } from 'react';
import { loadMissions } from '../../content/load';
import type { BadgeDef } from '../../game/badges';
import { catalogOf } from '../../content/catalog';
import { ExamResult, ExamTask, findExam, isChoice, pickExam, pickQuestions, quizPool, scoreExam, scoreQuestion, taskKey } from '../../game/exams';
import { findRoadmap } from '../../game/roadmaps';
import { scoreTask } from '../../game/examScore';
import { loadPacks, packsForMissions } from '../../game/packs';
import { MissionSession } from '../../game/session';
import type { Mission } from '../../game/types';
import { PaneTab, WorkspaceTabs } from '../lesson/WorkspaceTabs';
import { Markdown } from '../Markdown';
import { navigate } from '../router';
import { actions, useProgress, useRoadmap } from '../state';
import { TerminalPane } from '../terminal/TerminalPane';
import { ExamReport } from './ExamReport';
import { ExamHistory } from './ExamHistory';
import { Button } from '../components/Button';
import { EmptyState } from '../states/EmptyState';
import { Modal } from '../components/Modal';
import { clockText, durationFact, URGENT_MS } from './simParts';
import './examsim.css';
import './exam.css';
import { countEvent } from '../../counter';

type Phase =
  | { kind: 'intro' }
  | { kind: 'loading' }
  | { kind: 'running'; tasks: ExamTask[]; missions: Mission[]; startedAt: number }
  | { kind: 'done'; result: ExamResult; xp: number; badges: BadgeDef[] };

export function ExamView({ examId }: { examId: string }) {
  const def = findExam(examId);
  const { roadmap } = useRoadmap();
  // A borrowed exam draws its tasks from (and names its domains after) its home roadmap.
  const home = def ? findRoadmap(def.roadmap) : roadmap;
  const lessons = catalogOf(home.id);
  const record = useProgress((p) => (def ? p.exams[def.id] : undefined));
  const [phase, setPhase] = useState<Phase>({ kind: 'intro' });

  if (!def) {
    return (
      <EmptyState cap="off the map" title="Exam not found" action={<Button href="/exams">All exams</Button>} />
    );
  }

  // The clock starts once the tasks and the simulators they need are loaded.
  const start = () => {
    setPhase({ kind: 'loading' });
    countEvent('exam-started', def.id);
    const seed = Date.now();
    const hands = pickExam(def, lessons, seed);
    // Questions come from the domains' knowledge checks, known once those missions are loaded.
    const pool = quizPool(def, lessons);
    void loadMissions([...hands.map((t) => t.missionId), ...pool.map((p) => p.missionId)])
      .then((loaded) => {
        const missions = loaded.slice(0, hands.length);
        const questions = pickQuestions(def, pool, loaded.slice(hands.length), seed);
        const quiz = (id: string) => loaded.find((m) => m.id === id) as Mission;
        return loadPacks(packsForMissions(missions)).then(() => ({ tasks: [...hands, ...questions], missions: [...missions, ...questions.map((q) => quiz(q.missionId))] }));
      })
      .then(({ tasks, missions }) => setPhase({ kind: 'running', tasks, missions, startedAt: Date.now() }));
  };

  if (phase.kind === 'intro' || phase.kind === 'loading') {
    const duration = durationFact(def.minutes);
    return (
      <div className="xs-intro">
        <p className="xs-eyebrow">Practice exam</p>
        <h1 className="xs-display xs-display--s">{def.title}</h1>
        <ExamNotice modelledOn={def.modelledOn} />
        <ul className="xs-facts" aria-label="This exam">
          <li>
            <b>{def.tasks}</b> tasks
          </li>
          {def.questions ? (
            <li>
              <b>{def.questions}</b> questions
            </li>
          ) : null}
          <li>
            <b>{duration.value}</b> {duration.label}
          </li>
          <li>
            <b>{def.passPercent}%</b> to pass
          </li>
          <li>
            <b>0</b> hints
          </li>
        </ul>
        <p className="xs-brief">{def.description}</p>
        <ul className="xs-promises">
          <li>Each task starts on its own machine. Move between tasks freely; their machines keep your work.</li>
          <li>No hints and no feedback while the clock runs: check your own work, as in the certification exams.</li>
          <li>Partial credit: every requirement you meet counts; one that already held at the start counts once the rest is done. Destroying something a task says to keep halves that task.</li>
          {def.questions ? <li>The questions come after the tasks. A question with several answers counts only when every right answer, and no other, is chosen.</li> : null}
          <li>The tasks are drawn from the lessons' missions, so a new sitting brings new tasks. Leaving the page ends the sitting.</li>
        </ul>
        {record && (
          <div className="xs-record">
            <p>
              Your record: best {record.best}%, last {record.last}%, {record.passes}/{record.attempts} passed.
            </p>
            <ExamHistory record={record} passPercent={def.passPercent} />
          </div>
        )}
        <Button size="lg" className="xs-start" disabled={phase.kind === 'loading'} loading={phase.kind === 'loading'} onClick={start}>
          {phase.kind === 'loading' ? 'Preparing the tasks…' : 'Start the exam'}
        </Button>
        <Button variant="text" onClick={() => navigate({ view: 'exams' })}>
          Back to all exams
        </Button>
      </div>
    );
  }

  if (phase.kind === 'done') {
    return <ExamReport def={def} result={phase.result} xp={phase.xp} badges={phase.badges} roadmap={home} lessons={lessons} onRetry={() => setPhase({ kind: 'intro' })} />;
  }

  return (
    <Sitting
      title={def.title}
      minutes={def.minutes}
      tasks={phase.tasks}
      missions={phase.missions}
      startedAt={phase.startedAt}
      onFinish={(sessions, answers) => {
        const scores = phase.tasks.map((t, i) =>
          t.question === undefined ? scoreTask(t, phase.missions[i], sessions[i] ?? null) : scoreQuestion(t, phase.missions[i].questions![t.question], answers[i]),
        );
        const result = scoreExam(def, scores, Math.min(Date.now() - phase.startedAt, def.minutes * 60_000));
        const { xp, badges } = actions().recordExam(def, result);
        countEvent('exam-finished', def.id);
        setPhase({ kind: 'done', result, xp, badges });
      }}
    />
  );
}

interface SittingProps {
  title: string;
  minutes: number;
  tasks: ExamTask[];
  missions: Mission[];
  startedAt: number;
  onFinish: (sessions: (MissionSession | undefined)[], answers: (number[] | undefined)[]) => void;
}

/** The exam itself: a clock, the task list and one machine per task. */
function Sitting({ title, minutes, tasks, missions, startedAt, onFinish }: SittingProps) {
  const [index, setIndex] = useState(0);
  const [flagged, setFlagged] = useState<Set<number>>(new Set());
  const [now, setNow] = useState(Date.now());
  const [tab, setTab] = useState<PaneTab>('task');
  const [confirming, setConfirming] = useState(false);
  const [answers, setAnswers] = useState<(number[] | undefined)[]>([]);
  /** One machine per task, created when the task is first opened and kept until the end (a question has none). */
  const sessions = useRef<(MissionSession | undefined)[]>([]);
  const task = tasks[index];
  const question = task.question === undefined ? undefined : missions[index].questions?.[task.question];
  const session = question ? undefined : (sessions.current[index] ??= new MissionSession(missions[index]));
  const left = minutes * 60_000 - (now - startedAt);
  const urgent = left <= URGENT_MS;
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const finish = useCallback(() => onFinish(sessions.current, answersRef.current), [onFinish]);
  const touched = (i: number) => (tasks[i].question === undefined ? !!sessions.current[i] : !!answers[i]?.length);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (left <= 0) finish();
  }, [left, finish]);

  const mission = missions[index];
  const flag = () => {
    const next = new Set(flagged);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    setFlagged(next);
  };
  const handsOn = tasks.filter((t) => t.question === undefined).length;
  const unopened = tasks.filter((t, i) => t.question === undefined && !touched(i)).length;
  const unanswered = tasks.length - handsOn - tasks.filter((t, i) => t.question !== undefined && touched(i)).length;
  const choose = (option: number) => {
    if (!question || !isChoice(question)) return;
    const was = answers[index] ?? [];
    const next = question.kind === 'single' ? [option] : was.includes(option) ? was.filter((o) => o !== option) : [...was, option];
    const copy = [...answers];
    copy[index] = next;
    setAnswers(copy);
  };
  return (
    <div className="workspace interview ex-sit" data-tab={tab}>
      <WorkspaceTabs tab={tab} onChange={setTab} workLabel="Terminal" lessons={false} />
      <div className="mission-pane ex-sit__pane">
        <header className="ex-sit__top">
          <p className="xs-eyebrow">{title}</p>
          <div className="ex-sit__bar">
            <span className="xs-top__label">Time left</span>
            <span className={`xs-timer${urgent ? ' is-urgent' : ''}`} aria-live="off">
              {clockText(left)}
            </span>
            <Button variant="secondary" size="sm" className="ex-sit__finish" onClick={() => setConfirming(true)}>
              Finish
            </Button>
          </div>
          <span className="xs-sr" role="status">
            {urgent ? '10 minutes left.' : ''}
          </span>
        </header>
        <div className="ex-chips" role="tablist" aria-label="Tasks">
          {tasks.map((t, i) => (
            <button
              key={taskKey(t)}
              type="button"
              role="tab"
              aria-selected={i === index}
              className={`ex-chip${touched(i) ? ' is-opened' : ''}${t.question !== undefined ? ' is-question' : ''}${flagged.has(i) ? ' is-flagged' : ''}`}
              title={`${t.question === undefined ? t.title : `Question ${i + 1 - handsOn}`}${flagged.has(i) ? ' (flagged)' : ''}`}
              onClick={() => setIndex(i)}
            >
              {i + 1}
              {flagged.has(i) && (
                <>
                  <span className="xs-sr"> flagged</span>
                  <span aria-hidden="true"> ⚑</span>
                </>
              )}
            </button>
          ))}
        </div>
        {question && isChoice(question) ? (
          <>
            <p className="xs-task__meta">
              Question {index + 1 - handsOn} of {tasks.length - handsOn}
            </p>
            <div className="xs-task__prompt" id="ex-question">
              <Markdown text={question.prompt} />
              {question.kind === 'multi' && <p className="muted">Select all that apply.</p>}
            </div>
            <div className="ex-options" role={question.kind === 'single' ? 'radiogroup' : 'group'} aria-labelledby="ex-question">
              {question.options.map((o, n) => {
                const on = !!answers[index]?.includes(n);
                return (
                  <label key={n} className={`ex-option${on ? ' is-on' : ''}`}>
                    <input type={question.kind === 'single' ? 'radio' : 'checkbox'} name={`ex-q-${index}`} checked={on} onChange={() => choose(n)} />
                    <Markdown text={o} />
                  </label>
                );
              })}
            </div>
          </>
        ) : (
          <>
            <p className="xs-task__meta">
              Task {index + 1} of {handsOn}
            </p>
            <h2 className="xs-task__title">{mission.title}</h2>
            <div className="xs-task__prompt">
              <Markdown text={mission.prompt} />
            </div>
          </>
        )}
        <div className="ex-sit__nav">
          <Button variant="secondary" disabled={index === 0} onClick={() => setIndex(index - 1)}>
            ← Prev
          </Button>
          <Button variant="secondary" className={`xs-flag${flagged.has(index) ? ' is-on' : ''}`} aria-pressed={flagged.has(index)} onClick={flag}>
            {flagged.has(index) ? '⚑ Flagged' : '⚐ Flag'}
          </Button>
          <Button disabled={index === tasks.length - 1} onClick={() => setIndex(index + 1)}>
            Next →
          </Button>
        </div>
      </div>
      <div className="terminal-area">
        {session ? (
          <TerminalPane
            key={index}
            shell={session.shell}
            banner={`\x1b[1;33mExam\x1b[0m — task ${index + 1}/${handsOn}: \x1b[1m${mission.title}\x1b[0m\nThis task has its own machine. Your work is kept when you switch tasks (the screen is not).\n\n`}
            execute={(line) => session.run(line).result}
            onFileSaved={() => void session.reevaluate()}
          />
        ) : (
          <p className="ex-noterm">A question has no machine: choose your answer in the task pane.</p>
        )}
      </div>
      <Modal
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Finish and score?"
        actions={
          <>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Keep working
            </Button>
            <Button onClick={finish}>Yes, finish and score</Button>
          </>
        }
      >
        <p>
          {clockText(left)} left. {unopened === 0 ? 'You opened every task.' : `${unopened} ${unopened === 1 ? 'task was' : 'tasks were'} never opened.`}{' '}
          {unanswered > 0 && `${unanswered} ${unanswered === 1 ? 'question is' : 'questions are'} not answered. `}
          {flagged.size === 0 ? 'No task is flagged.' : `${flagged.size} flagged ${flagged.size === 1 ? 'task' : 'tasks'}.`} You cannot come back to this
          sitting.
        </p>
      </Modal>
    </div>
  );
}
