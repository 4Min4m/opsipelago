import { Suspense, useState } from 'react';
import { useStore } from 'zustand';
import { APP_NAME, AUTHOR, REPO_PUBLIC, REPO_URL } from '../../config/site';
import { CONSOLES } from '../../config/consoles';
import { examSimCatalog, lessonOfMission } from '../../content/catalog';
import { resumePoint } from '../../game/progress';
import '../components/components.css';
import { Button } from '../components/Button';
import { FlagMarker } from '../components/Flag';
import { TerminalFrame, TerminalLine, TerminalLog } from '../components/Terminal';
import { PAGE_TITLES } from '../pages/titles';
import { CommunityLink, ReportLink, SuggestLessonLink } from '../ReportLink';
import { PAGE_IDS, routePath } from '../router';
import { progressStore, useProgress } from '../state';
import { nextTheme, THEME_LABEL } from '../theme';
import { featuredBoss, firstSteps, landingNumbers, pathChips } from './facts';
import { LogoMark } from '../LogoMark';
import './landing.css';
import { pickTheme } from '../choices';
import { lazyChunk } from '../chunk';

/** The web consoles of the 🌐 Browser, named as they are labelled in the app (config/consoles.ts). */
const WEB_CONSOLES = ['aws-console', 'grafana', 'prometheus', 'argocd', 'headlamp', 'vault', 'forge'] as const;

// The sandbox's UI is a small chunk fetched right after the first paint; the simulator itself waits for the visitor's
// first tap (MiniSandbox). Until then the frame shows its welcome lines.
const MiniSandbox = lazyChunk(() => import('./MiniSandbox').then((m) => ({ default: m.MiniSandbox })));
const WELCOME: TerminalLine[] = [
  { kind: 'system', text: 'Simulated cluster "practice-1": deployment web, 2 replicas.' },
  { kind: 'system', text: 'Type a command or tap a suggestion. Mistakes are welcome.' },
];

const SAMPLE: TerminalLine[] = [
  { kind: 'command', text: './deploy.sh' },
  { kind: 'error', text: 'bash: ./deploy.sh: Permission denied' },
  { kind: 'command', text: 'chmod 755 deploy.sh' },
  { kind: 'command', text: './deploy.sh' },
  { kind: 'output', text: 'Deploying...' },
  { kind: 'ok', text: 'Make the deploy script runnable' },
];

const NAV = [
  { label: 'Career paths', href: routePath({ view: 'start' }) },
  { label: 'Skill map', href: routePath({ view: 'tree' }) },
  { label: 'Exams', href: routePath({ view: 'exams' }) },
  { label: 'Sandbox', href: routePath({ view: 'sandbox' }) },
];

/** Landing page (design 01-landing, brief §4.4): sections in the brief's order; every number comes from the content. */
export function Landing() {
  const n = landingNumbers();
  const steps = firstSteps();
  const boss = featuredBoss();
  const sim = examSimCatalog[0];
  // A returning visitor (any mission done) is offered the way back first: `/` itself never redirects anywhere.
  const returning = useProgress((p) => Object.keys(p.missions).length > 0);
  const resume = useProgress((p) => {
    const at = resumePoint(p, lessonOfMission);
    return routePath(at ? { view: 'lesson', ...at } : { view: 'tree' });
  });
  const first = routePath({ view: 'lesson', lessonId: steps[0].lessonId, mission: 0 });

  return (
    <div className="dq-landing">
      <LandingHeader />
      <main id="main">
        <section className="dq-landing__wrap dq-landing__hero" aria-labelledby="landing-h">
          <p className="dq-landing__label dq-landing__label--ok">Free · in your browser · no account · works offline</p>
          <h1 id="landing-h" className="dq-landing__h1">
            Your ops expedition <span className="dq-landing__accent">starts here.</span>
          </h1>
          <nav className="dq-landing__paths" aria-label="Career paths">
            {pathChips().map((c) => (
              <a key={c.id} className={`dq-landing__path dq-landing__path--${c.tone}`} href={routePath({ view: 'start', roadmap: c.id })} title={c.title}>
                {c.name}
              </a>
            ))}
          </nav>
          <div className="dq-landing__hero-grid">
            <div className="dq-landing__stack">
              <p className="dq-landing__sub">
                Learn DevOps and more by doing. Every lesson is a hands-on mission in a simulated terminal and cloud. Explore {n.paths} career paths, face
                incident bosses, and plant a flag on each summit.
              </p>
              <div className="dq-landing__ctas">
                {returning ? (
                  <Button size="lg" href={resume}>
                    Continue where you left off
                  </Button>
                ) : (
                  <Button size="lg" href={first}>
                    Start your first mission
                  </Button>
                )}
                <Button variant="secondary" href={routePath({ view: 'start' })}>
                  Pick a career path
                </Button>
                <Button variant="ghost" href={routePath({ view: 'exams' })}>
                  Try an exam simulator
                </Button>
              </div>
              <p className="dq-landing__cap">Your progress is saved in this browser.</p>
            </div>
            <div className="dq-landing__sandbox">
              <Suspense
                fallback={
                  <TerminalFrame title="Field terminal · practice-1">
                    <TerminalLog lines={WELCOME} />
                  </TerminalFrame>
                }
              >
                <MiniSandbox welcome={WELCOME} />
              </Suspense>
            </div>
          </div>
        </section>

        <section className="dq-landing__wrap" aria-label="Numbers">
          <dl className="dq-landing__nums">
            <Num value={n.missions} label="hands-on missions" accent />
            <Num value={n.bosses} label="boss fights" />
            <Num value={n.lessons} label="lessons" />
            <Num value={n.checks} label="knowledge checks" />
            <Num value={n.paths} label="career paths" />
            <Num value={n.examSims} label="timed exam simulators" />
          </dl>
        </section>

        <section className="dq-landing__wrap dq-landing__first" aria-labelledby="first-h">
          <div className="dq-landing__stack dq-landing__stack--tight">
            <p className="dq-landing__label dq-landing__label--ok">New here?</p>
            <h2 id="first-h" className="dq-landing__h2">
              Your first 30 minutes
            </h2>
            <p className="dq-landing__lead">No setup. You type real commands in the simulated terminal from minute one.</p>
          </div>
          <div className="dq-landing__card">
            <ol className="dq-landing__timeline">
              {steps.map((s, i) => (
                <li key={s.lessonId}>
                  <span className="dq-landing__cap dq-landing__when">Lesson {i + 1}</span>
                  <span className={`dq-landing__dot dq-landing__dot--${i}`} aria-hidden="true" />
                  <div>
                    <h3 className="dq-landing__step-title">{s.title}</h3>
                    <p className="dq-landing__muted">{s.missions.join(' · ')}</p>
                  </div>
                </li>
              ))}
              <li>
                <span className="dq-landing__cap dq-landing__when">Then</span>
                <span className="dq-landing__dot dq-landing__dot--3" aria-hidden="true" />
                <div>
                  <h3 className="dq-landing__step-title">Pick a path</h3>
                  <p className="dq-landing__muted">{n.paths} career paths, from DevOps to ML Engineer. You can switch any time.</p>
                </div>
              </li>
            </ol>
            <div>
              <Button href={first}>Start minute one</Button>
            </div>
          </div>
        </section>

        <section className="dq-landing__wrap dq-landing__section" aria-labelledby="how-h">
          <h2 id="how-h" className="dq-landing__h2">
            How it works
          </h2>
          <ol className="dq-landing__how">
            <HowStep n={1} tone="cloud" title="Pick a path">
              Choose a career path. Paths share their lessons, so nothing you learn is wasted if you switch.
            </HowStep>
            <HowStep n={2} tone="primary" title="Do the mission">
              Read a short brief, then work in the simulated terminal and consoles. Break it. Fix it. Learn it.
            </HowStep>
            <HowStep n={3} tone="success" title="Climb the summit">
              Earn XP, keep a streak, face the boss fights, then test yourself in an exam simulator.
            </HowStep>
          </ol>
        </section>

        <section className="dq-landing__wrap dq-landing__feat" aria-label="Features">
          <article className="dq-landing__card dq-landing__fcard">
            <p className="dq-landing__label dq-landing__label--primary">Hands-on labs</p>
            <h3 className="dq-landing__h3">{n.missions} missions in a terminal that can't break</h3>
            <p className="dq-landing__muted">
              Linux, Docker, Git, Kubernetes, Terraform, Ansible, CI/CD and more, all simulated. Run the wrong command, see what happens, try
              again.
            </p>
            {/* Real simulator output (the first permissions mission); a picture of a session, not a live region. */}
            <div className="dq-term dq-landing__sample" role="img" aria-label="Example session: a script that may not run, chmod 755, then it runs">
              <div className="dq-term__body" aria-hidden="true">
                {SAMPLE.map((l, i) => (
                  <div key={i} className={`dq-term__line dq-term__line--${l.kind}`}>
                    {l.kind === 'command' ? '$ ' : l.kind === 'ok' ? '✓ ' : ''}
                    {l.text}
                  </div>
                ))}
              </div>
            </div>
          </article>
          <article className="dq-landing__card dq-landing__fcard">
            <p className="dq-landing__label dq-landing__label--sre">Boss fights</p>
            <h3 className="dq-landing__h3">{n.bosses} incidents waiting on the summits</h3>
            <p className="dq-landing__muted">
              The site is down and the alerts are loud. Find the cause and fix it. Run out of hearts and you re-read the theory and go again.
            </p>
            <a className="dq-landing__boss" href={routePath({ view: 'boss', missionId: boss.id })}>
              <FlagMarker className="dq-landing__boss-flag" />
              <span>
                <span className="dq-landing__boss-title">{boss.title}</span>
                <span className="dq-landing__cap">♥ ♥ ♥ · {boss.path}</span>
              </span>
            </a>
          </article>
          <article className="dq-landing__card dq-landing__fcard">
            <p className="dq-landing__label dq-landing__label--warning">Exam simulators</p>
            <h3 className="dq-landing__h3">Timed practice for exam-day nerves</h3>
            <p className="dq-landing__muted">
              {n.examSims} timed simulators and {n.practiceExams} practice exams. Exam-style tasks, a countdown and flag-for-review. These are
              practice tasks, not real exam questions.
            </p>
            {sim && (
              <div className="dq-landing__exam" aria-label={`${sim.title}: ${sim.minutes} minutes, ${sim.tasks} tasks`}>
                <span className="dq-landing__exam-time">{`${String(Math.floor(sim.minutes / 60)).padStart(2, '0')}:${String(sim.minutes % 60).padStart(2, '0')}:00`}</span>
                <span className="dq-landing__muted">{sim.tasks} tasks</span>
                <span className="dq-landing__pill">⚑ flag for review</span>
              </div>
            )}
          </article>
          <article className="dq-landing__card dq-landing__fcard">
            <p className="dq-landing__label dq-landing__label--info">Web consoles</p>
            <h3 className="dq-landing__h3">Click or type. It's the same world.</h3>
            <p className="dq-landing__muted">
              Simulated web consoles sit beside the terminal. Change something in one and the other sees it, because both work on the same
              simulated machines.
            </p>
            <ul className="dq-landing__consoles">
              {WEB_CONSOLES.map((id) => (
                <li key={id}>
                  {CONSOLES[id].name} <span className="dq-landing__muted">(simulated {CONSOLES[id].simulates})</span>
                </li>
              ))}
            </ul>
          </article>
        </section>

        <section className="dq-landing__wrap dq-landing__strip-wrap" aria-label="The honest part">
          <div className="dq-landing__strip">
            <strong>Free · Simulated · Unofficial · Built with AI assistance</strong>
            <span>
              No ads, no sign-up, nothing to pay. Everything you touch is simulated in your browser. Not affiliated with any vendor or
              certification body.
            </span>
          </div>
        </section>
      </main>
      <LandingFooter />
    </div>
  );
}

function Num({ value, label, accent }: { value: number; label: string; accent?: boolean }) {
  return (
    <div className="dq-landing__num-item">
      <dt className="dq-landing__cap">{label}</dt>
      <dd className={accent ? 'dq-landing__num dq-landing__accent' : 'dq-landing__num'}>{value}</dd>
    </div>
  );
}

function HowStep({ n, tone, title, children }: { n: number; tone: 'cloud' | 'primary' | 'success'; title: string; children: string }) {
  return (
    <li className="dq-landing__how-step">
      <span className={`dq-landing__icon dq-landing__icon--${tone}`} aria-hidden="true">
        {n}
      </span>
      <p className="dq-landing__label">Step {n}</p>
      <h3 className="dq-landing__step-title">{title}</h3>
      <p className="dq-landing__muted">{children}</p>
    </li>
  );
}

function LandingHeader() {
  const [menu, setMenu] = useState(false);
  const theme = useStore(progressStore, (s) => s.settings.theme);
  return (
    <header className="dq-landing__wrap dq-landing__head">
      <a className="dq-landing__logo" href={routePath({ view: 'home' })} aria-label={`${APP_NAME} home`}>
        <LogoMark size={30} />
        <span>{APP_NAME}</span>
      </a>
      <nav className="dq-landing__nav" aria-label="Main">
        {NAV.map((l) => (
          <a key={l.href} href={l.href}>
            {l.label}
          </a>
        ))}
      </nav>
      <div className="dq-landing__head-actions">
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Theme: ${THEME_LABEL[theme]}. Switch to ${THEME_LABEL[nextTheme(theme)]}`}
          title={`Theme: ${THEME_LABEL[theme]}`}
          onClick={() => pickTheme(nextTheme(theme))}
        >
          <svg className="dq-landing__theme-icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
            <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="2" />
            <path d="M10 2 A8 8 0 0 1 10 18 Z" fill="currentColor" />
          </svg>
        </Button>
        <Button size="sm" href={routePath({ view: 'tree' })} className="dq-landing__set-off">
          Set off
        </Button>
        <Button variant="ghost" size="sm" className="dq-landing__menu-btn" aria-expanded={menu} aria-controls="landing-menu" onClick={() => setMenu((m) => !m)}>
          <span aria-hidden="true">≡</span> Menu
        </Button>
      </div>
      {menu && (
        <nav id="landing-menu" className="dq-landing__menu" aria-label="Menu">
          {NAV.map((l) => (
            <a key={l.href} href={l.href}>
              {l.label}
            </a>
          ))}
        </nav>
      )}
    </header>
  );
}

function LandingFooter() {
  const author = [
    REPO_PUBLIC && { label: 'GitHub', href: REPO_URL },
    AUTHOR.linkedin && { label: 'LinkedIn', href: AUTHOR.linkedin },
    AUTHOR.website && { label: "Author's website", href: AUTHOR.website },
  ].filter((l): l is { label: string; href: string } => !!l);
  return (
    <footer className="dq-landing__wrap dq-landing__foot">
      <div className="dq-landing__stack dq-landing__stack--tight">
        <span className="dq-landing__logo dq-landing__logo--small">
          <LogoMark size={26} />
          <span>{APP_NAME}</span>
        </span>
        <p className="dq-landing__cap dq-landing__blurb">
          An independent, unofficial learning project. Product names describe what is simulated and belong to their owners. Practice
          achievements are not certifications.
        </p>
      </div>
      <nav aria-labelledby="foot-about">
        <p id="foot-about" className="dq-landing__label">
          About
        </p>
        <a href={routePath({ view: 'lessons' })}>Every lesson</a>
        {PAGE_IDS.map((p) => (
          <a key={p} href={routePath({ view: 'page', page: p })}>
            {PAGE_TITLES[p]}
          </a>
        ))}
      </nav>
      {author.length > 0 && (
        <nav aria-labelledby="foot-author">
          <p id="foot-author" className="dq-landing__label">
            Author
          </p>
          {author.map((l) => (
            <a key={l.label} href={l.href} target="_blank" rel="noopener noreferrer">
              {l.label} <span aria-hidden="true">↗</span>
            </a>
          ))}
        </nav>
      )}
      <nav aria-labelledby="foot-help">
        <p id="foot-help" className="dq-landing__label">
          Help
        </p>
        <ReportLink className="dq-landing__report" context={() => ({ where: 'the landing page' })} />
        <CommunityLink />
        <SuggestLessonLink />
        <a href={`${routePath({ view: 'profile' })}#backup`}>Export my progress</a>
      </nav>
    </footer>
  );
}
