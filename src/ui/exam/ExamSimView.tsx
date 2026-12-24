import { TerminalLoading } from '../states/Loading';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { loadExamSim } from '../../content/load';
import type { BadgeDef } from '../../game/badges';
import { browserStorage } from '../../game/capstoneStore';
import { ExamSim, ExamSimClock, ExamSimResult, ExamSimSession, ExamSimSnapshot, packsForExamSim, savedUsedMs } from '../../game/examSim';
import { loadPacks } from '../../game/packs';
import { Button } from '../components/Button';
import { EmptyState } from '../states/EmptyState';
import { Modal } from '../components/Modal';
import { Markdown } from '../Markdown';
import { navigate } from '../router';
import { actions, useProgress } from '../state';
import { TerminalPane } from '../terminal/TerminalPane';
import { ExamHistory } from './ExamHistory';
import { ExamNotice } from './ExamNotice';
import { ExamSimReport } from './ExamSimReport';
import { clockText, durationFact, URGENT_MS } from './simParts';
import './examsim.css';
import { countEvent } from '../../counter';

const storage = browserStorage<ExamSimSnapshot>('exam-sims', (s) => s.examId);
/** The small clock record lives next to the sitting, under its own key. */
const clocks = browserStorage<ExamSimClock>('exam-sims', (c) => `${c.examId}#clock`);
const clockKey = (examId: string) => `${examId}#clock`;
/** How often the clock record is saved while the clock runs. */
const CLOCK_EVERY_MS = 5_000;

type Saved = { snapshot: ExamSimSnapshot; clock: ExamSimClock | null };

type Phase =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'intro'; exam: ExamSim; saved: Saved | null }
  | { kind: 'preparing'; exam: ExamSim }
  | { kind: 'running'; exam: ExamSim; session: ExamSimSession; resumed: boolean }
  | { kind: 'done'; exam: ExamSim; result: ExamSimResult; xp: number; badges: BadgeDef[] };

/** Let the browser paint ("Preparing the clusters…") before the heavy, synchronous build. */
const nextFrame = () => new Promise<void>((r) => setTimeout(r, 30));

const clearSaved = (id: string) => Promise.all([storage.clear(id), clocks.clear(clockKey(id))]);

export function ExamSimView({ examId }: { examId: string }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    loadExamSim(examId)
      .then((exam) =>
        loadPacks(packsForExamSim(exam))
          .then(() => Promise.all([storage.load(examId), clocks.load(clockKey(examId))]))
          .then(([snapshot, clock]) => live && setPhase({ kind: 'intro', exam, saved: snapshot ? { snapshot, clock } : null })),
      )
      .catch((e: Error) => live && setPhase({ kind: 'error', message: e.message }));
    return () => {
      live = false;
    };
  }, [examId]);

  const finish = useCallback((exam: ExamSim, session: ExamSimSession) => {
    const result = session.finish();
    const { xp, badges } = actions().recordExam(exam, result);
    countEvent('exam-finished', exam.id);
    void clearSaved(exam.id);
    setPhase({ kind: 'done', exam, result, xp, badges });
  }, []);

  if (phase.kind === 'loading') return <TerminalLoading done={['terminal ready']} now="loading the exam and any saved sitting" />;
  if (phase.kind === 'error') {
    return (
      <EmptyState cap="off the map" title="Exam not found" action={<Button href="/exams">All exams</Button>} />
    );
  }
  if (phase.kind === 'done') {
    return <ExamSimReport exam={phase.exam} result={phase.result} xp={phase.xp} badges={phase.badges} onRetry={() => setPhase({ kind: 'intro', exam: phase.exam, saved: null })} />;
  }
  if (phase.kind === 'running') {
    return <Sitting key={phase.session.startedAt} exam={phase.exam} session={phase.session} resumed={phase.resumed} onFinish={() => finish(phase.exam, phase.session)} />;
  }

  const exam = phase.exam;
  const start = (saved: Saved | null) => {
    setPhase({ kind: 'preparing', exam });
    void nextFrame().then(() => {
      let session: ExamSimSession;
      try {
        session = new ExamSimSession(exam, saved?.snapshot, Date.now(), saved?.clock ?? null);
      } catch {
        // A save from an older version of the exam that no longer loads: start over.
        session = new ExamSimSession(exam);
        saved = null;
      }
      if (saved && session.remaining() <= 0) return finish(exam, session);
      if (!saved) {
        void storage.save(session.snapshot());
        countEvent('exam-started', exam.id);
      }
      setPhase({ kind: 'running', exam, session, resumed: !!saved });
    });
  };
  return <Intro exam={exam} saved={phase.kind === 'intro' ? phase.saved : null} preparing={phase.kind === 'preparing'} onStart={start} />;
}

/** A: before you start. The notice, the facts, what the sitting promises, and a box to tick before the timer starts. */
function Intro({ exam, saved, preparing, onStart }: { exam: ExamSim; saved: Saved | null; preparing: boolean; onStart: (saved: Saved | null) => void }) {
  const record = useProgress((p) => p.exams[exam.id]);
  const [understood, setUnderstood] = useState(false);
  const savedLeft = saved ? exam.minutes * 60_000 - savedUsedMs(saved.snapshot, saved.clock) : 0;
  const duration = durationFact(exam.minutes);
  return (
    <div className="xs-intro">
      <p className="xs-eyebrow">{exam.title}</p>
      <h1 className="xs-display">Before you start</h1>
      <ExamNotice modelledOn={exam.modelledOn} />
      <ul className="xs-facts" aria-label="This exam">
        <li>
          <b>{exam.tasks.length}</b> tasks
        </li>
        <li>
          <b>{duration.value}</b> {duration.label}
        </li>
        <li>
          <b>{exam.passPercent}%</b> to pass
        </li>
        <li>
          <b>0</b> hints
        </li>
      </ul>
      <ul className="xs-promises">
        <li>You can flag tasks and come back to them.</li>
        <li>The timer stops while you pause and while the tab is closed. Your work is saved in this browser.</li>
        <li>Results show your score in each area and which one to practise next.</li>
      </ul>
      <div className="xs-brief">
        <Markdown text={exam.intro} />
      </div>
      {record && (
        <div className="xs-record">
          <p>
            Your record: best {record.best}%, last {record.last}%, {record.passes}/{record.attempts} passed.
          </p>
          <ExamHistory record={record} passPercent={exam.passPercent} />
        </div>
      )}
      {preparing && (
        <p className="xs-preparing" role="status">
          Preparing the clusters and their nodes… this takes a few seconds.
        </p>
      )}
      {saved && savedLeft > 0 ? (
        <div className="xs-actions">
          <Button size="lg" disabled={preparing} onClick={() => onStart(saved)}>
            Resume the sitting ({clockText(savedLeft)} left)
          </Button>
          <Button variant="secondary" size="lg" disabled={preparing} onClick={() => void clearSaved(exam.id).then(() => onStart(null))}>
            Start over
          </Button>
        </div>
      ) : saved ? (
        <div className="xs-actions">
          <Button size="lg" disabled={preparing} onClick={() => onStart(saved)}>
            Time ran out on your saved sitting: see its result
          </Button>
        </div>
      ) : (
        <>
          <label className="xs-check">
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            <span>I understand this is practice.</span>
          </label>
          <Button size="lg" className="xs-start" disabled={!understood || preparing} loading={preparing} onClick={() => onStart(null)}>
            {preparing ? 'Preparing…' : 'Start the timer'}
          </Button>
        </>
      )}
      <Button variant="text" onClick={() => navigate({ view: 'exams' })}>
        Back to all exams
      </Button>
    </div>
  );
}

interface SittingProps {
  exam: ExamSim;
  session: ExamSimSession;
  resumed: boolean;
  onFinish: () => void;
}

/** B: the sitting. The countdown, the task list (a sheet below 1024 px), one task, the terminal, Prev / Flag / Next. */
function Sitting({ exam, session, resumed, onFinish }: SittingProps) {
  const [, rerender] = useReducer((x: number) => x + 1, 0);
  const [index, setIndex] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [confirming, setConfirming] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [copied, setCopied] = useState(false);
  const [announced, setAnnounced] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finished = useRef(false);
  const left = session.remaining(now);
  const urgent = left <= URGENT_MS;
  const task = exam.tasks[index];
  const flagged = session.flagged.has(task.id);

  const saveClock = useCallback(() => {
    if (!finished.current) void clocks.save(session.clock());
  }, [session]);
  /** Score once; a pending save must not bring a finished sitting back. */
  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    onFinish();
  }, [onFinish]);

  /** Save shortly after the last change: a snapshot holds every cluster and its nodes. */
  const save = useCallback(() => {
    if (finished.current) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void storage.save(session.snapshot()), 600);
  }, [session]);
  useEffect(
    () => () => {
      if (saveTimer.current && !finished.current) {
        clearTimeout(saveTimer.current);
        void storage.save(session.snapshot());
      }
      saveClock();
    },
    [session, saveClock],
  );
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 500);
    const beat = setInterval(() => !session.paused && saveClock(), CLOCK_EVERY_MS);
    const hide = () => document.visibilityState === 'hidden' && saveClock();
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', saveClock);
    return () => {
      clearInterval(tick);
      clearInterval(beat);
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', saveClock);
    };
  }, [session, saveClock]);
  useEffect(() => {
    if (left <= 0) finish();
    if (urgent && !announced && left > 0) setAnnounced(true);
  }, [left, urgent, announced, finish]);

  const go = (i: number) => {
    setIndex(i);
    setSheet(false);
  };
  const toggleFlag = () => {
    if (flagged) session.flagged.delete(task.id);
    else session.flagged.add(task.id);
    save();
    rerender();
  };
  const pause = () => {
    session.pause();
    saveClock();
    save();
    rerender();
  };
  const resume = () => {
    session.resume();
    setNow(Date.now());
    saveClock();
  };
  const useContextLine = task.context ? `kubectl config use-context ${task.context}` : task.host ? `ssh ${task.host}` : '';
  const copy = () => {
    void navigator.clipboard?.writeText(useContextLine).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      },
      () => undefined,
    );
  };
  const contexts = (exam.initialState.kubeClusters ?? []).map((c) => c.context);
  const servers = (exam.initialState.machines ?? []).map((m) => m.hostname);
  const banner =
    `\x1b[1m${exam.title}\x1b[0m\n` +
    (resumed
      ? 'Continuing your saved sitting.\n'
      : contexts.length
        ? `One workstation, clusters ${contexts.join(', ')}: switch context for each task (kubectl config use-context NAME).\n`
        : exam.initialState.openshift
          ? 'One OpenShift cluster: oc in this terminal, the web console in the Browser. Each task names its project.\n'
        : servers.length || !exam.initialState.aws
          ? `One workstation${servers.length ? ` and the servers ${servers.join(', ')} (ssh NAME; sudo needs no password)` : ''}. Each task says where it runs.\n`
          : exam.tasks.every((t) => t.prompt.includes('~/exam/'))
            ? 'One workstation with Terraform and the aws CLI. Each task has its own directory under ~/exam/.\n'
            : 'One workstation with the aws CLI; the AWS Console is in the Browser. Each task names its resources.\n') +
    (contexts.length ? `Nodes: ssh <node-name>, e.g. ssh ${contexts[0]}-node1. ` : '') +
    (exam.tasks.some((t) => t.prompt.includes('~/answers')) ? 'Answers go to ~/answers/.\n' : '') +
    '\n';

  const list = <TaskList exam={exam} session={session} index={index} onPick={go} />;
  return (
    <div className="xs-sit">
      <header className="xs-top">
        <div className="xs-top__name">
          <span className="xs-eyebrow">{exam.title}</span>
          <span className="xs-top__note">practice, not real exam questions</span>
        </div>
        <div className="xs-top__clock">
          <span className="xs-top__label">Time left</span>
          <span className={`xs-timer${urgent ? ' is-urgent' : ''}`} aria-live="off">
            {clockText(left)}
          </span>
        </div>
        <span className="xs-sr" role="status">
          {announced ? '10 minutes left.' : ''}
        </span>
        <div className="xs-top__actions">
          <Button variant="secondary" size="sm" className="xs-tasks-btn" onClick={() => setSheet(true)}>
            Tasks {index + 1}/{exam.tasks.length}
          </Button>
          <Button variant="secondary" size="sm" onClick={pause} disabled={session.paused}>
            Pause
          </Button>
          <Button variant="secondary" size="sm" className="xs-finish" onClick={() => setConfirming(true)}>
            Finish
          </Button>
        </div>
      </header>
      <div className="xs-body">
        <nav className="xs-nav" aria-label="Tasks">
          {list}
        </nav>
        <section className="xs-main" aria-label={`Task ${index + 1}`}>
          <div className="xs-task">
            <div className="xs-task__head">
              <p className="xs-task__meta">
                Task {index + 1} of {exam.tasks.length} · {task.weight}% · {task.domain}
                {task.context && (
                  <>
                    {' '}
                    · context <code>{task.context}</code>{' '}
                    <button type="button" className="xs-copy" onClick={copy} title={useContextLine}>
                      {copied ? 'copied ✓' : 'copy use-context'}
                    </button>
                  </>
                )}
                {task.host && (
                  <>
                    {' '}
                    · on <code>{task.host}</code>{' '}
                    <button type="button" className="xs-copy" onClick={copy} title={useContextLine}>
                      {copied ? 'copied ✓' : 'copy ssh'}
                    </button>
                  </>
                )}
              </p>
              <Button variant="secondary" size="sm" className={`xs-meta__flag xs-flag${flagged ? ' is-on' : ''}`} aria-pressed={flagged} onClick={toggleFlag}>
                {flagged ? '⚑ Flagged' : '⚐ Flag for review'}
              </Button>
            </div>
            <h2 className="xs-task__title">{task.title}</h2>
            <div className="xs-task__prompt">
              <Markdown text={task.prompt} />
            </div>
            <details className="xs-notes">
              <summary>Notes</summary>
              <textarea
                aria-label="Notes"
                value={session.notes}
                placeholder="Scratch pad: kept with your sitting, not scored."
                onChange={(e) => {
                  session.notes = e.target.value;
                  save();
                  rerender();
                }}
              />
            </details>
          </div>
          <div className="terminal-area xs-term">
            <TerminalPane
              shell={session.shell}
              banner={banner}
              execute={(line) => {
                const r = session.run(line);
                save();
                return r;
              }}
              onFileSaved={save}
            />
          </div>
          <footer className="xs-foot">
            <Button variant="secondary" disabled={index === 0} onClick={() => go(index - 1)}>
              ← Prev
            </Button>
            <Button variant="secondary" className={`xs-foot__flag xs-flag${flagged ? ' is-on' : ''}`} aria-pressed={flagged} onClick={toggleFlag}>
              {flagged ? '⚑ Flagged' : '⚐ Flag'}
            </Button>
            <Button variant="context" tone="warning" disabled={index === exam.tasks.length - 1} onClick={() => go(index + 1)}>
              Next →
            </Button>
          </footer>
        </section>
      </div>

      {session.paused && (
        <div className="xs-paused" role="dialog" aria-modal="true" aria-labelledby="xs-paused-title">
          <div className="xs-paused__card">
            <h2 id="xs-paused-title" className="xs-display xs-display--s">
              Paused
            </h2>
            <p>
              The clock stopped at <strong>{clockText(left)}</strong>. The task and the terminal are hidden until you go on.
            </p>
            <Button size="lg" autoFocus onClick={resume}>
              Resume
            </Button>
          </div>
        </div>
      )}
      <Modal open={sheet} onClose={() => setSheet(false)} title={`Tasks ${index + 1}/${exam.tasks.length}`} closeButton className="xs-sheet">
        {list}
      </Modal>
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
          {clockText(left)} left. {session.flagged.size === 0 ? 'No task is flagged.' : `${session.flagged.size} flagged ${session.flagged.size === 1 ? 'task' : 'tasks'}.`} You cannot come back to
          this sitting.
        </p>
      </Modal>
    </div>
  );
}

/** The task list: number, title, weight; flagged tasks keep their flag. */
function TaskList({ exam, session, index, onPick }: { exam: ExamSim; session: ExamSimSession; index: number; onPick: (i: number) => void }) {
  return (
    <>
      <p className="xs-nav__sum">
        ⚑ {session.flagged.size} flagged · {exam.tasks.length} tasks
      </p>
      <ol className="xs-nav__list">
        {exam.tasks.map((t, i) => {
          const f = session.flagged.has(t.id);
          return (
            <li key={t.id}>
              <button type="button" aria-current={i === index ? 'step' : undefined} onClick={() => onPick(i)}>
                <span className="xs-nav__mark" aria-label={f ? 'flagged' : undefined}>
                  {f ? '⚑' : '○'}
                </span>
                <span className="xs-nav__name">
                  {i + 1} · {t.title}
                </span>
                <span className="xs-nav__weight">{t.weight}%</span>
              </button>
            </li>
          );
        })}
      </ol>
    </>
  );
}
