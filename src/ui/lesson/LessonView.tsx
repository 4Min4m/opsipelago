import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { catalog, findLessonMeta, lessonOfMission } from '../../content/catalog';
import { loadLesson } from '../../content/load';
import { loadPacks, packsForMissions } from '../../game/packs';
import { isPackLoaded } from '../../sim/registry';
import { TerminalLoading } from '../states/Loading';
import { Button } from '../components/Button';
import { EmptyState } from '../states/EmptyState';
import { heartsLeft, isLessonComplete, isMissionDone, isMissionUnlocked, levelInfo, MAX_HEARTS } from '../../game/progress';
import { QuizSession } from '../../game/quiz';
import { NotebookSession } from '../../game/notebook';
import { MissionSession, SessionEvent } from '../../game/session';
import { NotebookPane } from '../notebook/NotebookPane';
import type { MissionReward, ReviewReward } from '../../game/store';
import type { Lesson } from '../../game/types';
import type { CheckResult } from '../../game/validators';
import type { RunResult } from '../../sim/shell/types';
import { countEvent } from '../../counter';
import { navigate, routePath } from '../router';
import { actions, progressStore, useProgress, useRoadmap } from '../state';
import { TerminalPane } from '../terminal/TerminalPane';
import { LessonList } from './LessonList';
import { MissionPane, RewardView } from './MissionPane';
import { Tabs } from '../components/Tabs';
import { MissionBar } from './MissionBar';
import './mission.css';
import { QuizRunner } from './QuizRunner';
import { CoachArea, MissionSuccess, missionSummary, StuckPanel, type Coach } from './MissionStates';
import { STUCK_IDLE_MS, stuckReason } from '../../game/stuck';
import { BossIntro, BossLose, BossWin, type BossInfo } from './Boss';
import { bossName } from '../../game/boss';
import { ISLAND_NAMES, ISLAND_TONES, islandOf } from '../../game/archipelago';
import { catalogOf } from '../../content/catalog';
import { Hud } from '../components/Hud';
import { momentsFor } from '../../game/moments';
import { MomentHost, queueMoments } from './Moments';
import { achievementsAfter } from '../../game/achievements';
import { celebrate } from '../share/celebrate';
import { WinShareButtons } from '../share/WinShareButtons';

/** Strip markdown backticks for plain terminal output. */
const plain = (s: string) => s.replace(/`/g, '');

function nextTarget(lesson: Lesson, index: number): { lessonId: string; mission: number } | null {
  if (index + 1 < lesson.missions.length) return { lessonId: lesson.id, mission: index + 1 };
  return null;
}

function Locked({ text }: { text: string }) {
  return (
    <EmptyState cap="in the fog" title="Locked" action={<Button href={routePath({ view: 'tree' })}>Back to the map</Button>}>
      {text}
    </EmptyState>
  );
}

/**
 * The full lesson, fetched the first time it is opened, with the simulator packs its missions need. While loading:
 * which part is on its way. A failed download is thrown to the error boundary (offline: "not saved for offline use").
 */
function useLesson(id: string | undefined): { lesson?: Lesson; phase: 'lesson' | 'simulators' } {
  const [state, setState] = useState<{ id?: string; lesson?: Lesson; phase: 'lesson' | 'simulators'; error?: unknown }>(() => ({ id, phase: 'lesson' }));
  useEffect(() => {
    if (!id) return;
    let live = true;
    setState({ id, phase: 'lesson' });
    loadLesson(id)
      .then((lesson) => {
        const packs = packsForMissions(lesson.missions);
        if (live && !packs.every(isPackLoaded)) setState({ id, phase: 'simulators' });
        return loadPacks(packs).then(() => lesson);
      })
      .then(
        (lesson) => live && setState({ id, lesson, phase: 'simulators' }),
        (error) => live && setState({ id, phase: 'lesson', error: error ?? new Error('the lesson did not load') }),
      );
    return () => {
      live = false;
    };
  }, [id]);
  if (state.id !== id) return { phase: 'lesson' };
  if (state.error) throw state.error;
  return state;
}

function Loading({ phase = 'lesson' }: { phase?: 'lesson' | 'simulators' }) {
  return phase === 'lesson' ? <TerminalLoading done={['terminal ready']} now="loading the lesson" /> : <TerminalLoading done={['terminal ready', 'lesson loaded']} now="starting the simulators" />;
}

/** The first-mission start is counted once per visit. */
let firstStartCounted = false;

export function LessonView({ lessonId, missionIndex }: { lessonId: string; missionIndex: number }) {
  const progress = useProgress();
  const meta = findLessonMeta(lessonId);
  const { lesson, phase } = useLesson(meta?.id);
  if (!meta || missionIndex >= meta.missions.length) {
    return (
      <EmptyState cap="off the map" title="Lesson not found" action={<Button href={routePath({ view: 'tree' })}>Back to the map</Button>} />
    );
  }
  if (!isMissionUnlocked(progress, meta, missionIndex, catalog)) return <Locked text="Finish the earlier missions and lessons first." />;
  if (!lesson) return <Loading phase={phase} />;
  return <MissionScreen key={`${lesson.id}/${missionIndex}`} lesson={lesson} missionIndex={missionIndex} mode="lesson" />;
}

/** A recall challenge for a mission the learner already finished. */
export function ReviewView({ missionId }: { missionId: string }) {
  const done = useProgress((p) => isMissionDone(p, missionId));
  const meta = lessonOfMission(missionId);
  const { lesson, phase } = useLesson(meta?.id);
  if (!meta) return <Locked text="This mission doesn't exist." />;
  if (!done) return <Locked text="Recall challenges are for missions you've already completed." />;
  if (!lesson) return <Loading phase={phase} />;
  const index = lesson.missions.findIndex((m) => m.id === missionId);
  return <MissionScreen key={`review/${missionId}`} lesson={lesson} missionIndex={index} mode="review" />;
}

function missionRewardView(r: MissionReward, xpBefore: number): RewardView {
  const b = r.breakdown;
  const lines: [string, string][] = [['Mission', String(b.base)]];
  if (b.hintCost) lines.push(['Hints used', `−${b.hintCost}`]);
  if (b.noHintBonus) lines.push(['No-hint bonus', `+${b.noHintBonus}`]);
  if (b.parBonus) lines.push(['On-par bonus', `+${b.parBonus}`]);
  if (r.previousBest) lines.push(['Previous best (already earned)', `−${Math.min(r.previousBest, b.total)}`]);
  if (r.dailyBonus) lines.push(["📅 Today's daily mission", `+${r.dailyBonus}`]);
  const total = r.awarded + r.dailyBonus;
  const after = levelInfo(xpBefore + total).level;
  return { total, lines, levelUp: after > levelInfo(xpBefore).level ? after : undefined, streak: r.streak, badges: r.badges };
}

function reviewRewardView(r: ReviewReward, xpBefore: number): RewardView {
  const lines: [string, string][] = [['Recall challenge', `+${r.awarded}`]];
  if (r.dailyBonus) lines.push(["📅 Today's daily mission", `+${r.dailyBonus}`]);
  const total = r.awarded + r.dailyBonus;
  const after = levelInfo(xpBefore + total).level;
  return {
    total,
    lines,
    levelUp: after > levelInfo(xpBefore).level ? after : undefined,
    streak: r.streak,
    badges: r.badges,
    note: `This mission comes back for another recall in ${r.nextInDays} day${r.nextInDays === 1 ? '' : 's'}.`,
  };
}

type MissionTab = 'lesson' | 'work' | 'console';

/** The card under a long notebook comes into view when it appears. */
const showIt = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' });


function MissionScreen({ lesson, missionIndex, mode }: { lesson: Lesson; missionIndex: number; mode: 'lesson' | 'review' }) {
  const mission = lesson.missions[missionIndex];
  const review = mode === 'review';
  const { lessons: roleLessons, roadmap } = useRoadmap();
  const storeHearts = useProgress((p) => heartsLeft(p, lesson.id));
  // Recall challenges use their own practice hearts; they never cost lesson hearts.
  const [reviewHearts, setReviewHearts] = useState(MAX_HEARTS);
  const reviewHeartsRef = useRef(MAX_HEARTS);
  const hearts = review ? reviewHearts : storeHearts;
  const [attempt, setAttempt] = useState(0);
  const [feedback, setFeedback] = useState<CheckResult[] | null>(null);
  const [mistakes, setMistakes] = useState<string[]>([]);
  const [reward, setReward] = useState<RewardView | null>(null);
  /**
   * The pane a screen under 1024 px shows (design 03): the terminal, except on a lesson's first mission, where the
   * theory comes first. The reward appears in the lesson pane.
   */
  const [tab, setTab] = useState<MissionTab>(missionIndex === 0 && !review ? 'lesson' : 'work');
  /** The coach note under the terminal: the last broken guard or failed check, until the next command. */
  const [coach, setCoach] = useState<Coach | null>(null);
  /** The stuck panel: asked for, or six idle minutes (three failed commands in a row come from the session). */
  const [askedStuck, setAskedStuck] = useState(false);
  const [idle, setIdle] = useState(false);
  const [activity, setActivity] = useState(0);
  /** Boss fights (design 04): the intro, the optional stopwatch, what cost each heart, the hearts left at the win. */
  const [bossStarted, setBossStarted] = useState(false);
  const [timerOn, setTimerOn] = useState(false);
  const startedAt = useRef(0);
  const [seconds, setSeconds] = useState(0);
  const [costs, setCosts] = useState<string[]>([]);
  const [winHearts, setWinHearts] = useState(MAX_HEARTS);
  const [walkOnStart, setWalkOnStart] = useState(false);
  /** The Console pane (views, 🌐 Browser): whether the machine has anything for it, and the drawer at 1024–1279 px. */
  const [consoleEl, setConsoleEl] = useState<HTMLElement | null>(null);
  const [consoleState, setConsoleState] = useState({ available: false, browsing: false });
  const [drawer, setDrawer] = useState(false);
  const onConsole = useCallback((s: { available: boolean; browsing: boolean }) => {
    setConsoleState((c) => (c.available === s.available && c.browsing === s.browsing ? c : s));
  }, []);
  const [, rerender] = useReducer((x: number) => x + 1, 0);
  const lastEvents = useRef<SessionEvent[]>([]);

  const isQuiz = mission.type === 'quiz';
  const isNotebook = !!mission.notebook;
  const startFailed = () => !review && heartsLeft(progressStore.getState().progress, lesson.id) === 0;
  // A fresh machine (or question set) for every attempt. Entering with no hearts left starts failed.
  const syncSession = useMemo(() => {
    if (isNotebook) return null;
    const s = isQuiz ? new QuizSession(mission, attempt + 1 + (review ? 7 : 0)) : new MissionSession(mission);
    if (startFailed()) s.fail();
    return s;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mission, lesson.id, attempt, review, isQuiz, isNotebook]);
  // Someone starting their first mission ever (counted once per visit, step 134).
  useEffect(() => {
    if (!review && !isQuiz && !firstStartCounted && Object.keys(progressStore.getState().progress.missions).length === 0) {
      firstStartCounted = true;
      countEvent('mission-started', 'first');
    }
  }, [mission.id, review, isQuiz]);
  // Notebook missions start Python first (downloaded once, then cached by the browser).
  const [notebook, setNotebook] = useState<{ attempt: number; session: NotebookSession } | null>(null);
  const [pyStatus, setPyStatus] = useState<string>('Starting Python…');
  const [pyError, setPyError] = useState<string | null>(null);
  useEffect(() => {
    if (!isNotebook) return;
    let live = true;
    setPyError(null);
    NotebookSession.create(mission, (line) => live && setPyStatus(line)).then(
      (s) => {
        if (!live) return;
        if (startFailed()) s.fail();
        setNotebook({ attempt, session: s });
      },
      (e: Error) => live && setPyError(e.message),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mission, attempt, isNotebook]);
  const sessionOrNull: MissionSession | QuizSession | NotebookSession | null = isNotebook ? (notebook?.attempt === attempt ? notebook.session : null) : syncSession;
  // Only read once a session exists (the screen below waits for it).
  const session = sessionOrNull as MissionSession | QuizSession | NotebookSession;

  const restart = useCallback(() => {
    setAttempt((a) => a + 1);
    setFeedback(null);
    setMistakes([]);
    setReward(null);
    setCoach(null);
    setAskedStuck(false);
    setIdle(false);
    setCosts([]);
    setSeconds(0);
    startedAt.current = performance.now();
  }, []);

  /** A mistake costs a heart; at zero the attempt fails. */
  const penalize = useCallback(() => {
    if (review) {
      reviewHeartsRef.current = Math.max(0, reviewHeartsRef.current - 1);
      setReviewHearts(reviewHeartsRef.current);
      if (reviewHeartsRef.current === 0) {
        session.fail();
        actions().failReview(mission.id);
      }
      return;
    }
    if (actions().loseHeart(lesson.id) === 0) session.fail();
  }, [lesson.id, session, review, mission.id]);

  const onPassed = useCallback(() => {
    const xpBefore = progressStore.getState().progress.xp;
    const before = progressStore.getState().progress;
    const streakBefore = before.streak;
    let view: RewardView;
    let path: ReturnType<typeof celebrate>['path'];
    // Finishing the lesson refills its hearts: keep what was left for the boss's win card.
    setWinHearts(review ? reviewHeartsRef.current : heartsLeft(progressStore.getState().progress, lesson.id));
    setSeconds(Math.floor((performance.now() - startedAt.current) / 1000));
    if (review) {
      view = reviewRewardView(actions().completeReview(session.mission, session.stats), xpBefore);
    } else {
      const firstEver = Object.keys(progressStore.getState().progress.missions).length === 0;
      const r = actions().completeMission(session.mission, session.stats);
      // Finishing a lesson refills its hearts (and may earn "Flawless").
      const lessonBadges = isLessonComplete(progressStore.getState().progress, lesson) ? actions().finishLesson(lesson) : [];
      view = missionRewardView({ ...r, badges: [...r.badges, ...lessonBadges] }, xpBefore);
      // Shareable achievements (step 130b): a lesson, a mission milestone, a stage of the path, the whole path.
      const after = progressStore.getState().progress;
      const earned = achievementsAfter({ before, after, lesson, roadmap, roadmapLessons: roleLessons, library: catalog });
      const c = celebrate(earned, { level: levelInfo(after.xp).level, streak: after.streak.current, best: after.streak.best });
      view.shares = c.shares;
      path = c.path;
      // Anonymous usage counting (step 134: no personal data; off when opted out).
      const milestone = earned.find((a) => a.kind === 'missions');
      countEvent('mission-completed', firstEver ? 'first' : milestone?.kind === 'missions' ? `milestone-${milestone.count}` : undefined);
      if (mission.type === 'boss' && !session.stats.walkthrough) countEvent('boss-won');
    }
    setReward(view);
    // Level-up, streak milestone and badge moments (design 07), one after another.
    queueMoments(momentsFor({ levelUp: view.levelUp, streakBefore, streakAfter: progressStore.getState().progress.streak, badges: view.badges, path }));
    setFeedback(null);
  }, [lesson, session, review, roadmap, roleLessons, mission.type]);

  const handleEvents = useCallback(
    (events: SessionEvent[]) => {
      lastEvents.current = events;
      for (const e of events) {
        if (e.type === 'passed') onPassed();
        else if (e.type === 'guardBroken') {
          setMistakes((m) => [...m, e.result.message]);
          setCosts((c) => [...c, e.result.message]);
          setCoach({ lead: 'Careful.', text: `${e.result.message} (−1 ♥) This can't be undone here: **Reset lab** restores the starting machine.` });
          penalize();
        }
      }
      rerender();
    },
    [onPassed, penalize],
  );

  const execute = useCallback(
    (line: string): RunResult => {
      setCoach(null);
      setIdle(false);
      setActivity((a) => a + 1);
      const { result, events } = (session as MissionSession).run(line);
      handleEvents(events);
      return result;
    },
    [session, handleEvents],
  );

  const onCommand = useCallback(() => {
    let extra = '';
    for (const e of lastEvents.current) {
      if (e.type === 'passed') extra += '\n\x1b[1;32m✔ Mission complete!\x1b[0m\n\n';
      else if (e.type === 'objective') extra += `\x1b[32m✓ Objective ${e.index + 1} of ${mission.validator.checks.length} complete\x1b[0m\n`;
      else extra += `\x1b[33m⚠ ${plain(e.result.message)} (−1 ♥)\x1b[0m\n`;
    }
    if (session.status === 'failed') extra += mission.type === 'boss' ? '\x1b[31m💔 Out of hearts.\x1b[0m\n' : '\x1b[31m💔 Out of hearts — press "Retry mission" in the lesson panel.\x1b[0m\n';
    lastEvents.current = [];
    return extra;
  }, [session, mission]);

  // Six minutes without a command offer the stuck panel.
  const active = session?.status === 'active';
  useEffect(() => {
    if (!active || isQuiz || isNotebook) return;
    const t = setTimeout(() => setIdle(true), STUCK_IDLE_MS);
    return () => clearTimeout(t);
  }, [active, activity, isQuiz, isNotebook, attempt]);

  // The boss's stopwatch ticks while the fight is on.
  useEffect(() => {
    if (!timerOn || !active) return;
    const t = setInterval(() => setSeconds(Math.floor((performance.now() - startedAt.current) / 1000)), 1000);
    return () => clearInterval(t);
  }, [timerOn, active, attempt]);

  // "Read the walkthrough" after a lost fight: the new attempt opens with it.
  useEffect(() => {
    if (!walkOnStart || !session || session instanceof QuizSession || session.status !== 'active') return;
    session.askStuck();
    session.showWalkthrough();
    setWalkOnStart(false);
    setTab('lesson');
    rerender();
  }, [walkOnStart, session]);

  const next = review ? null : nextTarget(lesson, missionIndex);
  const banner =
    `\x1b[1;36m${review ? '🔄 Recall challenge' : lesson.title}\x1b[0m — mission: \x1b[1m${mission.title}\x1b[0m\n` +
    'Read the task, then use this terminal. Type \x1b[1mhelp\x1b[0m for available commands.\n\n';

  if (!sessionOrNull) {
    return (
      <>
        {pyError ? (
          <section className="dq-state dq-state--error" role="alert">
            <h1 className="dq-state__title">Python could not start</h1>
            <p className="dq-state__text">{pyError}</p>
            <div className="dq-state__actions">
              <Button onClick={() => setAttempt((a) => a + 1)}>Try again</Button>
            </div>
          </section>
        ) : (
          <TerminalLoading done={['terminal ready', 'lesson loaded']} now={pyStatus.replace(/…$/, '')} />
        )}
      </>
    );
  }

  const terminal = session instanceof MissionSession ? session : null;
  // What a mission with checks has, played in a terminal or in a notebook.
  const played = session instanceof QuizSession ? null : session;
  const isBoss = mission.type === 'boss' && !!played;
  const islandId = islandOf(lesson.id, roadmap.id, catalogOf);
  const boss: BossInfo = { name: bossName(mission.title), island: ISLAND_NAMES[islandId], tone: ISLAND_TONES[islandId] };
  const retry = () => {
    if (review) {
      reviewHeartsRef.current = MAX_HEARTS;
      setReviewHearts(MAX_HEARTS);
    } else actions().refillHearts(lesson.id);
    restart();
  };
  if (isBoss && !review && !bossStarted && played.status === 'active') {
    return (
      <div className="mission-screen mission-screen--intro">
        <MissionBar lesson={lesson} missionIndex={missionIndex} review={review} />
        <BossIntro
          boss={boss}
          prompt={mission.prompt}
          hearts={{ left: hearts, total: MAX_HEARTS }}
          objectives={played.objectives.length}
          xp={mission.xp}
          onStart={(timer) => {
            setTimerOn(timer);
            startedAt.current = performance.now();
            setBossStarted(true);
            setTab('work');
          }}
          onLater={() => navigate({ view: 'tree' })}
        />
      </div>
    );
  }
  const done = played ? played.objectives.filter((o) => o.passed).length : 0;
  const stuck = terminal ? stuckReason({ active: terminal.status === 'active', asked: askedStuck, failedRuns: terminal.failedRuns, idleMs: idle ? STUCK_IDLE_MS : 0 }) : null;
  const dismissStuck = () => {
    setAskedStuck(false);
    setIdle(false);
    if (terminal) terminal.failedRuns = 0;
    setActivity((a) => a + 1);
  };
  const onNext = next ? () => navigate({ view: 'lesson', ...next }) : () => navigate({ view: 'tree' });
  const nextLabel = next ? 'Next mission →' : review ? "Back to today's plan" : 'Lesson complete — back to the map';
  const workLabel = session instanceof QuizSession ? 'Questions' : session instanceof NotebookSession ? 'Notebook' : 'Terminal';
  /** The boss's last word: under the terminal, or under the notebook's cells. */
  const bossEnd = !isBoss ? null : played.status === 'failed' ? (
    <BossLose
      boss={boss}
      done={done}
      total={played.objectives.length}
      costs={costs}
      onRetry={retry}
      onWalkthrough={
        review || !mission.solution?.length
          ? undefined
          : () => {
              setWalkOnStart(true);
              retry();
            }
      }
    />
  ) : played.status === 'passed' && reward && !played.stats.walkthrough ? (
    <BossWin
      boss={boss}
      result={{ seconds: timerOn ? seconds : undefined, hearts: { left: winHearts, total: MAX_HEARTS }, hints: played.stats.hintsUsed, xp: reward.total, lesson: lesson.title, missionId: mission.id, notebook: isNotebook }}
      onNext={onNext}
      nextLabel={nextLabel}
      onDetails={() => setTab('lesson')}
      extra={<WinShareButtons shares={reward.shares} />}
    />
  ) : null;
  const hasConsole = consoleState.available && !(session instanceof QuizSession) && !(session instanceof NotebookSession);
  const shown: MissionTab = tab === 'console' && !hasConsole ? 'work' : tab;
  return (
    <div className="mission-screen" data-tab={shown} data-console={hasConsole ? (drawer ? 'open' : 'closed') : 'none'} data-browsing={consoleState.browsing || undefined}>
      <div className="mission-screen__top">
        <MissionBar lesson={lesson} missionIndex={missionIndex} review={review} />
        {isBoss && (
          <Hud
            boss={boss.name}
            tone={boss.tone}
            hearts={{ left: hearts, total: MAX_HEARTS }}
            objective={{ label: 'Objectives', progress: played.objectives.length ? done / played.objectives.length : 0, text: `${done} of ${played.objectives.length}` }}
            timer={timerOn ? seconds : undefined}
            elapsed
          />
        )}
      </div>
      <Tabs<MissionTab>
        className="mission-screen__tabs"
        label="Mission panes"
        idPrefix="mission"
        value={shown}
        onChange={setTab}
        items={[
          { id: 'lesson', label: 'Lesson' },
          { id: 'work', label: workLabel },
          ...(hasConsole ? [{ id: 'console' as const, label: 'Console' }] : []),
        ]}
      />
      <div className="mission-screen__lesson" id="mission-panel-lesson">
      <MissionPane
        key={`${mission.id}-${attempt}`}
        lesson={lesson}
        missionIndex={missionIndex}
        session={session}
        hearts={hearts}
        reward={reward}
        mode={mode}
        feedback={feedback}
        mistakes={mistakes}
        onCheck={() => {
          if (session instanceof QuizSession) return;
          const v = session.check();
          if (v.passed) onPassed();
          else {
            setFeedback(v.results);
            const todo = v.results.find((r) => !r.passed);
            if (todo) setCoach({ lead: 'Not yet.', text: `${todo.message} (−1 ♥)` });
            const open = v.results.filter((r) => !r.passed).length;
            setCosts((c) => [...c, `**Check** with ${open} objective${open === 1 ? '' : 's'} still open`]);
            penalize();
          }
          rerender();
        }}
        onHint={() => {
          session.revealHint();
          rerender();
        }}
        onWalkthrough={() => {
          if (session instanceof MissionSession || session instanceof NotebookSession) session.showWalkthrough();
          rerender();
        }}
        onStuck={
          terminal
            ? () => {
                terminal.askStuck();
                setAskedStuck(true);
                setTab('work');
              }
            : undefined
        }
        onReset={restart}
        onRetry={retry}
        onNext={onNext}
        nextLabel={nextLabel}
      />
      <details className="mission-screen__all">
        <summary>All lessons on this path</summary>
        <LessonList
          lessons={roleLessons}
          current={{ lessonId: review ? '' : lesson.id, mission: missionIndex }}
          onSelect={(lessonId, m) => navigate({ view: 'lesson', lessonId, mission: m })}
        />
      </details>
      </div>
      {session instanceof NotebookSession ? (
        <main className="mission-screen__work notebook-area" id="mission-panel-work">
          <NotebookPane key={`${mission.id}-${attempt}`} session={session} onEvents={handleEvents} />
          {bossEnd && <div ref={showIt}>{bossEnd}</div>}
        </main>
      ) : session instanceof QuizSession ? (
        <main className="mission-screen__work quiz-area" id="mission-panel-work">
          <QuizRunner
            key={`${mission.id}-${attempt}`}
            session={session}
            onAnswered={(correct) => {
              if (!correct) penalize();
              rerender();
            }}
            onPassed={() => {
              onPassed();
              rerender();
            }}
          />
        </main>
      ) : (
        <main className="mission-screen__work" id="mission-panel-work">
          <TerminalPane
            key={`${mission.id}-${attempt}`}
            shell={session.shell}
            banner={banner}
            title={`Terminal · ${session.shell.state.hostname}`}
            consoleTarget={consoleEl}
            onConsole={onConsole}
            onRestart={restart}
            reportWhere={`lesson "${lesson.title}", mission ${missionIndex + 1} of ${lesson.missions.length} (${mission.id})`}
            notes={
              <>
                <CoachArea coach={session.status === 'active' ? coach : null} />
                {stuck && (
                  <StuckPanel
                    reason={stuck}
                    onWalkthrough={
                      review
                        ? undefined
                        : () => {
                            session.askStuck();
                            session.showWalkthrough();
                            dismissStuck();
                            setTab('lesson');
                          }
                    }
                    onReset={restart}
                    onSkip={() => navigate({ view: 'tree' })}
                    onDismiss={dismissStuck}
                  />
                )}
              </>
            }
            finished={
              bossEnd ? (
                bossEnd
              ) : session.status === 'passed' && reward ? (
                <MissionSuccess xp={reward.total} summary={missionSummary(session.stats, isBoss)} levelUp={reward.levelUp} onNext={onNext} nextLabel={nextLabel} onDetails={() => setTab('lesson')} extra={<WinShareButtons shares={reward.shares} />} />
              ) : undefined
            }
            execute={execute}
            onCommand={onCommand}
            onFileSaved={() => {
              handleEvents(session.reevaluate());
              return onCommand();
            }}
          />
        </main>
      )}
      {hasConsole && (
        <button type="button" className="mission-screen__drawer-tab" aria-expanded={drawer} aria-controls="mission-panel-console" onClick={() => setDrawer((d) => !d)}>
          Console
        </button>
      )}
      <aside className="mission-screen__console" id="mission-panel-console" aria-label="Console" ref={setConsoleEl} hidden={!hasConsole} />
      <MomentHost />
    </div>
  );
}
