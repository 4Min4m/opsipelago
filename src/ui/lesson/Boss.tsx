import { useEffect, useState, type ReactNode } from 'react';
import { APP_NAME } from '../../config/site';
import { bossBrief } from '../../game/boss';
import { Button } from '../components/Button';
import { FlagMarker } from '../components/Flag';
import { formatTimer, type IslandTone } from '../components/Hud';
import { AchievementShare } from '../share/AchievementShare';
import { postText } from '../components/ShareSheet';
import type { CardData } from '../components/achievementCard';
import { routePath } from '../router';
import { achievementUrl } from '../share/achievementCards';
import { Markdown } from '../Markdown';
import { useCountUp } from './MissionStates';

/**
 * Design 04, the boss fight: the intro before the machine starts, the win card in place of the key row (with the
 * share sheet) and the lose card. Every text comes from the mission and the session; the design's sample metric
 * ("Error rate 6.2%") has no source in a generic mission, so the HUD's bar counts objectives instead.
 */

export interface BossInfo {
  name: string;
  island: string;
  tone: IslandTone;
}

/** The boss's landmark: the island's colours and the expedition flag (no vendor art, no invented picture). */
function Landmark({ tone }: { tone: IslandTone }) {
  return (
    <div className={`boss-art dq-island--${tone}`} aria-hidden="true">
      <FlagMarker className="boss-art__flag" />
    </div>
  );
}

export function BossIntro(props: {
  boss: BossInfo;
  prompt: string;
  hearts: { left: number; total: number };
  objectives: number;
  xp: number;
  onStart: (timer: boolean) => void;
  onLater: () => void;
}) {
  const [timer, setTimer] = useState(false);
  const [skipped, setSkipped] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      // Esc skips the intro; any other key first finishes its animation.
      if (e.key === 'Escape') props.onStart(timer);
      else setSkipped(true);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [props, timer]);
  return (
    <section className={`boss-intro${skipped ? ' is-skipped' : ''}`} aria-labelledby="boss-intro-title" onPointerDown={() => setSkipped(true)}>
      <Landmark tone={props.boss.tone} />
      <div className="boss-intro__text">
        <p className="boss-intro__kicker">{props.boss.island} · summit boss</p>
        <h1 id="boss-intro-title" className="boss-intro__title">
          {props.boss.name}
        </h1>
        <Markdown className="boss-intro__brief" text={bossBrief(props.prompt)} />
        <ul className="boss-intro__facts">
          <li>
            <span className="boss-intro__hearts" aria-hidden="true">
              {'♥'.repeat(props.hearts.left)}
              <span className="is-lost">{'♥'.repeat(Math.max(0, props.hearts.total - props.hearts.left))}</span>
            </span>{' '}
            {props.hearts.left} of {props.hearts.total} hearts
          </li>
          <li>
            {props.objectives} objective{props.objectives === 1 ? '' : 's'}
          </li>
          <li>+{props.xp} XP</li>
        </ul>
        <p className="boss-intro__rule">Hearts drop on harmful actions and on a Check with objectives still open. They refill when you try again.</p>
        <label className="boss-intro__timer">
          <input type="checkbox" checked={timer} onChange={(e) => setTimer(e.target.checked)} /> Play with a timer (optional, it only counts your time)
        </label>
        <div className="boss-intro__actions">
          <Button size="lg" autoFocus onClick={() => props.onStart(timer)}>
            Face the boss
          </Button>
          <Button variant="ghost" size="lg" onClick={props.onLater}>
            Not now
          </Button>
        </div>
        <p className="boss-intro__skip">Esc skips the intro.</p>
      </div>
    </section>
  );
}

export interface BossResult {
  seconds?: number;
  hearts: { left: number; total: number };
  hints: number;
  xp: number;
  lesson: string;
  missionId: string;
  /** Fought in Python cells instead of a terminal. */
  notebook?: boolean;
}

/** The share card for a defeated boss (tier 3, the island's colours). */
export function bossCard(boss: BossInfo, r: BossResult, date = new Date()): Omit<CardData, 'name'> {
  return {
    tier: 3,
    island: boss.tone,
    kicker: `Boss defeated · ${boss.island}`,
    title: boss.name,
    sub: r.lesson,
    stats: [
      r.seconds !== undefined ? { value: formatTimer(r.seconds), label: 'time' } : { value: String(r.hints), label: r.hints === 1 ? 'hint' : 'hints' },
      { value: `${r.hearts.left}/${r.hearts.total}`, label: 'hearts' },
      { value: `+${r.xp}`, label: 'XP' },
    ],
    date,
  };
}

/** The post for a defeated boss: what it was (a simulated boss fight), and the time when it was timed. */
export function bossPost(boss: BossInfo, r: BossResult): string {
  const time = r.seconds !== undefined ? `, in ${formatTimer(r.seconds)}` : '';
  return postText(`I beat “${boss.name}”, a boss fight in ${r.notebook ? 'a Python notebook with simulated servers' : 'a simulated terminal'}${time} on ${APP_NAME}.`);
}

/** Replaces the key row when the boss falls: the flag drops, the stats count up, share or go on. */
export function BossWin(props: { boss: BossInfo; result: BossResult; onNext?: () => void; nextLabel: string; onDetails: () => void; extra?: ReactNode }) {
  const { boss, result } = props;
  const xp = useCountUp(result.xp);
  const [share, setShare] = useState(false);
  return (
    <div className={`boss-win dq-island--${boss.tone}`} role="status">
      <FlagMarker className="boss-win__flag" />
      <p className="boss-win__kicker">Summit reached · {boss.island}</p>
      <b className="boss-win__title">{boss.name}: defeated.</b>
      <dl className="boss-win__stats">
        {result.seconds !== undefined && (
          <div>
            <dt>time</dt>
            <dd>{formatTimer(result.seconds)}</dd>
          </div>
        )}
        <div>
          <dt>hearts</dt>
          <dd>
            ♥ {result.hearts.left} / {result.hearts.total}
          </dd>
        </div>
        <div>
          <dt>{result.hints === 1 ? 'hint' : 'hints'}</dt>
          <dd>{result.hints}</dd>
        </div>
        <div>
          <dt>XP</dt>
          <dd>+{xp}</dd>
        </div>
      </dl>
      <div className="boss-win__actions">
        {props.onNext && (
          <Button autoFocus onClick={props.onNext}>
            {props.nextLabel}
          </Button>
        )}
        <Button variant="context" tone={boss.tone} onClick={() => setShare(true)}>
          Share this win
        </Button>
        {props.extra}
        <Button variant="ghost" className="mission-success__details" onClick={props.onDetails}>
          Details
        </Button>
      </div>
      <AchievementShare
        open={share}
        onClose={() => setShare(false)}
        card={bossCard(boss, result)}
        postText={bossPost(boss, result)}
        url={achievementUrl('boss')}
      />
    </div>
  );
}

/** Out of hearts: what the learner got done, what cost each heart, and two ways back in. No guilt copy. */
export function BossLose(props: { boss: BossInfo; done: number; total: number; costs: string[]; onRetry: () => void; onWalkthrough?: () => void }) {
  return (
    <div className="boss-lose" role="alert">
      <p className="boss-lose__kicker">Out of hearts</p>
      <b className="boss-lose__title">{props.boss.name} wins this round.</b>
      <p>
        {props.done > 0 ? `You completed ${props.done} of ${props.total} objectives. ` : ''}
        Your hearts refill when you try again.
      </p>
      <div className="boss-lose__actions">
        <Button autoFocus onClick={props.onRetry}>
          Try again
        </Button>
        {props.onWalkthrough && (
          <Button variant="secondary" onClick={props.onWalkthrough}>
            Read the walkthrough
          </Button>
        )}
        <Button variant="text" href={routePath({ view: 'tree' })}>
          Back to the map
        </Button>
      </div>
      {props.costs.length > 0 && (
        <div className="boss-lose__costs">
          <p className="boss-lose__costs-head">What cost a heart</p>
          <ul>
            {props.costs.map((c, i) => (
              <li key={i}>
                <Markdown text={c} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
