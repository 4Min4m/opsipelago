import { useEffect, useState, type ReactNode } from 'react';
import type { SessionStats } from '../../game/session';
import type { Hint } from '../../game/types';
import type { CheckResult } from '../../game/validators';
import type { StuckReason } from '../../game/stuck';
import { Button } from '../components/Button';
import { CoachNote, TerminalSuccess } from '../components/Terminal';
import { reducedMotion } from '../design/theme';
import { Markdown } from '../Markdown';

/**
 * Design 03's mission states: the objectives list, the hint panel, success in place of the terminal's key row,
 * coach notes under the terminal and the stuck panel. Every text comes from the mission (its checks, hints and
 * solution) or from the session; nothing is made up here.
 */

/** The mission's checks, ticked off as they hold. Checking them here never costs a heart. */
export function Objectives({ objectives }: { objectives: CheckResult[] }) {
  if (!objectives.length) return null;
  const done = objectives.filter((o) => o.passed).length;
  return (
    <section className="objectives" aria-label="Objectives">
      <h3 className="objectives__head">
        Objectives <span className="objectives__count">{done} of {objectives.length}</span>
      </h3>
      <ol className="objectives__list">
        {objectives.map((o, i) => (
          <li key={i} className={o.passed ? 'is-done' : undefined}>
            <span className="objectives__tick" aria-hidden="true">
              {o.passed ? '✓' : ''}
            </span>
            <span className="dq-visually-hidden">{o.passed ? 'Done: ' : 'To do: '}</span>
            <Markdown text={o.message} />
          </li>
        ))}
      </ol>
    </section>
  );
}

/** "HINT i OF n": the latest hint, what it cost, the earlier ones folded away, and the next one's price. */
export function HintPanel({ hints, total, next, onNext }: { hints: Hint[]; total: number; next?: Hint; onNext?: () => void }) {
  const latest = hints[hints.length - 1];
  if (!latest) return null;
  const earlier = hints.slice(0, -1);
  return (
    <div className="hint-panel" role="status" key={hints.length}>
      <div className="hint-panel__head">
        <b>
          Hint {hints.length} of {total}
        </b>
        <span>{latest.cost ? `cost ${latest.cost} XP` : 'free'}</span>
      </div>
      <Markdown text={latest.text} />
      <div className="hint-panel__pips" aria-hidden="true">
        {Array.from({ length: total }, (_, i) => (
          <i key={i} className={i < hints.length ? 'is-on' : undefined} />
        ))}
      </div>
      {earlier.length > 0 && (
        <details className="hint-panel__earlier">
          <summary>Earlier hints</summary>
          <ol>
            {earlier.map((h, i) => (
              <li key={i}>
                <Markdown text={h.text} />
              </li>
            ))}
          </ol>
        </details>
      )}
      {next && onNext && (
        <div>
          <Button variant="ghost" size="sm" onClick={onNext}>
            Next hint (−{next.cost} XP)
          </Button>
        </div>
      )}
    </div>
  );
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The success card's one line: how the mission went. */
export function missionSummary(s: SessionStats, boss = false): string {
  const parts = [`${count(s.commands, 'command')} (par ${s.par})`, count(s.hintsUsed, 'hint'), count(s.failedChecks + s.mistakes, 'mistake')];
  if (s.walkthrough) parts.push('walkthrough');
  return parts.join(' · ') + (s.walkthrough && boss ? '. Beat this boss without the walkthrough to claim the win.' : '');
}

export const COUNT_UP_MS = 600;

/** The XP shown `elapsed` ms into the count-up: eases out, ends exactly on the target. */
export function countUpValue(target: number, elapsed: number, duration = COUNT_UP_MS): number {
  if (elapsed >= duration || target <= 0) return target;
  const t = Math.max(0, elapsed) / duration;
  return Math.round(target * (1 - (1 - t) ** 3));
}

export function useCountUp(target: number): number {
  const instant = reducedMotion();
  const [value, setValue] = useState(instant ? target : 0);
  useEffect(() => {
    if (instant) {
      setValue(target);
      return;
    }
    const start = performance.now();
    let frame = 0;
    const step = () => {
      const v = countUpValue(target, performance.now() - start);
      setValue(v);
      if (v < target) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, instant]);
  return value;
}

/** Replaces the terminal's key row once the mission is done. Enter (the focused button) goes on. */
/** `extra`: more actions after Next (a stage of the path to share, step 130b). */
export function MissionSuccess(props: { xp: number; summary: string; levelUp?: number; onNext?: () => void; nextLabel: string; onDetails: () => void; extra?: ReactNode }) {
  const xp = useCountUp(props.xp);
  return (
    <TerminalSuccess
      xp={xp}
      actions={
        <>
          {props.onNext && (
            <Button autoFocus onClick={props.onNext}>
              {props.nextLabel}
            </Button>
          )}
          {props.extra}
          <Button variant="ghost" className="mission-success__details" onClick={props.onDetails}>
            Details
          </Button>
        </>
      }
    >
      <p>{props.summary}</p>
      {props.levelUp && <p className="mission-success__level">Level up! You reached level {props.levelUp}.</p>}
    </TerminalSuccess>
  );
}

export interface Coach {
  lead: string;
  text: string;
}

/** Under the terminal: the coach note for the last mistake or failed check (the terminal keeps the real error). */
export function CoachArea({ coach }: { coach: Coach | null }) {
  return (
    <div className="mission-coach" aria-live="polite">
      {coach && (
        <CoachNote lead={coach.lead}>
          <Markdown text={coach.text} />
        </CoachNote>
      )}
    </div>
  );
}

const STUCK_LEAD: Record<StuckReason, string> = {
  asked: "Stuck? That's part of learning.",
  failures: 'Three commands in a row failed. Stuck?',
  idle: 'Still there? Being stuck is part of learning.',
};

/** Walk me through it / Reset the lab / Skip for now. The walkthrough costs the bonus XP; skipping costs nothing. */
export function StuckPanel(props: { reason: StuckReason; onWalkthrough?: () => void; onReset: () => void; onSkip: () => void; onDismiss: () => void }) {
  return (
    <div className="stuck-panel" role="region" aria-label="Stuck?">
      <b className="stuck-panel__lead">{STUCK_LEAD[props.reason]}</b>
      <div className="stuck-panel__actions">
        {props.onWalkthrough && (
          <Button size="sm" onClick={props.onWalkthrough} title="The reference solution, step by step. The mission still counts, without the bonus XP.">
            Walk me through it
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={props.onReset}>
          Reset the lab
        </Button>
        <Button variant="text" size="sm" onClick={props.onSkip}>
          Skip for now, come back later
        </Button>
        <Button variant="text" size="sm" onClick={props.onDismiss}>
          Keep trying
        </Button>
      </div>
      {props.onWalkthrough && <p className="stuck-panel__note">The walkthrough opens in the lesson panel. The mission still counts, without the bonus XP.</p>}
    </div>
  );
}
