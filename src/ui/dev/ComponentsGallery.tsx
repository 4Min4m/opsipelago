import { ReactNode, useEffect, useRef, useState } from 'react';
import type { Theme } from '../../storage';
import {
  Button,
  ButtonSize,
  ButtonVariant,
  Card,
  CoachNote,
  ConsolePanel,
  createToastStore,
  EventList,
  Hud,
  KeyBar,
  Modal,
  PodGrid,
  PodState,
  ReplicaControl,
  ResourceCard,
  Tabs,
  TerminalCrashed,
  TerminalFrame,
  TerminalInput,
  TerminalLine,
  TerminalLog,
  TerminalSuccess,
  ToastRegion,
  ToastView,
  Tone,
  Island,
  paintCard,
  ShareSheet,
  WaypointTrail,
} from '../components';
import type { CardData, CardFormat, IslandState, Toast, WaypointItem } from '../components';
import { progressStore } from '../state';
import { setPageTheme, THEME_LABEL } from '../theme';
import './gallery.css';

/**
 * `/dev/components` (step 122): every component of design/handoff/components.md in every state, in either theme.
 * Only the dev server shows it: App.tsx loads this module behind `import.meta.env.DEV`, so a production build
 * leaves it out (check-bundle.mjs fails if `dq-gallery` reaches dist/).
 */
const VARIANTS: ButtonVariant[] = ['primary', 'secondary', 'ghost', 'text'];
const SIZES: ButtonSize[] = ['lg', 'md', 'sm'];
const TONES: Tone[] = ['warning', 'basecamp', 'devops', 'cloud', 'sre', 'platform', 'linux', 'devsecops', 'dbre', 'openshift', 'ml', 'ai'];

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="dq-gallery__section" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{title}</h2>
      {children}
    </section>
  );
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="dq-gallery__row">
    <span className="dq-gallery__label">{label}</span>
    <div className="dq-gallery__items">{children}</div>
  </div>
);

const STATIC_TOASTS: Toast[] = [
  { id: -1, variant: 'info', title: 'Progress saved', body: 'On this device.', leaving: false },
  { id: -2, variant: 'success', title: '+40 XP', body: 'Boss defeated within par.', leaving: false },
  { id: -3, variant: 'share', title: 'Nice run. Share it?', body: 'Make a card of this badge.', leaving: false, action: { label: 'Make card', onClick: () => {} } },
  { id: -4, variant: 'offline', title: "You're offline", body: 'Lessons you opened still work.', leaving: false },
];

const SESSION: TerminalLine[] = [
  { kind: 'command', text: 'kubectl get pods' },
  { kind: 'output', text: 'NAME             READY   STATUS\nweb-7f9c-k2x8d   1/1     Running\nweb-7f9c-p4n1q   1/1     Running' },
  { kind: 'ok', text: 'Objective 1 complete · +10 XP' },
  { kind: 'command', text: 'kubectl scale web --replicas=4' },
  { kind: 'error', text: 'error: the server doesn\'t have a resource type "web"' },
];
const BOOT: TerminalLine[] = [
  { kind: 'ok', text: 'filesystem ready' },
  { kind: 'ok', text: 'cluster "practice-1" created' },
  { kind: 'system', text: '… starting 2 pods' },
  { kind: 'system', text: 'Simulated cluster "practice-1" is ready.' },
];

function TerminalDemo() {
  const [lines, setLines] = useState<TerminalLine[]>([{ kind: 'system', text: 'Type a command. Mistakes are welcome.' }]);
  const [value, setValue] = useState('');
  const [running, setRunning] = useState(false);
  const run = (cmd: string) => {
    setRunning(true);
    setValue('');
    setTimeout(() => {
      setLines((l) => [...l, { kind: 'command', text: cmd }, { kind: 'output', text: `opsipelago: gallery demo, nothing runs here` }]);
      setRunning(false);
    }, 600);
  };
  return (
    <TerminalFrame title="Terminal · live input">
      <TerminalLog lines={lines} />
      <KeyBar onKey={(k) => setValue((v) => (k.length === 1 && k >= ' ' ? v + k : v))} />
      <TerminalInput value={value} onChange={setValue} onSubmit={run} running={running} />
    </TerminalFrame>
  );
}

const TRAIL: WaypointItem[] = [
  { id: 'l1', title: 'Linux basics', state: 'done', at: { x: 12, y: 70 } },
  { id: 'l2', title: 'Files & permissions', state: 'done', at: { x: 30, y: 45 } },
  { id: 'l3', title: 'Processes', state: 'in-progress', at: { x: 50, y: 62 } },
  { id: 'l4', title: 'Text processing', state: 'available', at: { x: 68, y: 38 } },
  { id: 'l5', title: 'systemd', state: 'locked', opensAfter: 'Text processing', at: { x: 86, y: 60 } },
];
const ISLAND_STATES: IslandState[] = ['fog', 'available', 'exploring', 'summit'];

const DAY = new Date(Date.UTC(2026, 11, 13));
const CARDS: Omit<CardData, 'name'>[] = [
  {
    tier: 2,
    kicker: 'Mission milestone',
    title: '50 missions',
    sub: 'Hands-on missions completed in the simulated terminal.',
    stats: [
      { value: '50', label: 'missions' },
      { value: '12', label: 'day streak' },
      { value: '7', label: 'level' },
    ],
    date: DAY,
  },
  {
    tier: 3,
    island: 'sre',
    kicker: 'Boss defeated · SRE Isle',
    title: 'The 3 a.m. Pager',
    sub: 'Diagnosed and fixed a simulated checkout outage.',
    stats: [
      { value: '18:42', label: 'time' },
      { value: '2 / 3', label: 'hearts left' },
      { value: '1', label: 'hint used' },
    ],
    date: DAY,
  },
  {
    tier: 4,
    kicker: 'Exam-style practice · passed',
    title: 'Cluster administration',
    sub: 'A timed, exam-style practice run on a simulated cluster.',
    stats: [
      { value: '84%', label: 'score' },
      { value: '1:52', label: 'time' },
      { value: '17/18', label: 'tasks' },
    ],
    date: DAY,
  },
];

function CardPreview({ card, format, name }: { card: Omit<CardData, 'name'>; format: CardFormat; name: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    void document.fonts.ready.then(() => ref.current && paintCard(ref.current, { ...card, name }, format));
  }, [card, format, name]);
  return <canvas ref={ref} className={`dq-gallery__card dq-gallery__card--${format}`} role="img" aria-label={`Tier ${card.tier} card, ${format}`} />;
}

export function ComponentsGallery() {
  const [theme, setTheme] = useState<Theme>(() => progressStore.getState().settings.theme);
  useEffect(() => {
    setPageTheme(theme);
  }, [theme]);
  // Leaving the gallery puts the stored theme back (the gallery's switch is never saved).
  useEffect(() => () => setPageTheme(progressStore.getState().settings.theme), []);

  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<'lesson' | 'terminal' | 'console'>('terminal');
  const [consoleTab, setConsoleTab] = useState<'cluster' | 'metrics' | 'cloud' | 'gitops'>('cluster');
  const [selected, setSelected] = useState(1);
  const [toastStore] = useState(() => createToastStore());
  const [modal, setModal] = useState<'none' | 'dialog' | 'moment'>('none');
  const [closedBy, setClosedBy] = useState('');
  const [stacked, setStacked] = useState(false);
  const [fogged, setFogged] = useState(true);
  const [cardName, setCardName] = useState('Alex Rivera');
  const [share, setShare] = useState(false);
  const [boot, setBoot] = useState(0);
  const [replicas, setReplicas] = useState(2);
  const [hearts, setHearts] = useState(3);
  const [events, setEvents] = useState([
    { time: '12:04:09', text: 'deployment/web created' },
    { time: '12:04:10', text: 'web scaled to 2' },
    { time: '12:04:11', text: 'pod web-…p4n1q started' },
  ]);
  const pods: { name?: string; state: PodState }[] = [
    ...Array.from({ length: Math.min(replicas, 2) }, (_, i) => ({ name: `web-…${['k2x8d', 'p4n1q'][i]}`, state: 'Running' as PodState })),
    ...Array.from({ length: Math.max(0, replicas - 2) }, (_, i) => ({ name: `web-…new${i + 1}`, state: 'Pending' as PodState })),
    ...Array.from({ length: Math.max(0, 4 - replicas) }, () => ({ state: 'empty' as PodState })),
  ];
  const scale = (n: number) => {
    setReplicas(n);
    setEvents((e) => [...e, { time: `12:05:${String(10 + e.length).padStart(2, '0')}`, text: `web scaled to ${n} (kubectl scale deploy/web --replicas=${n})` }]);
  };

  return (
    <div className="dq-gallery">
      <header className="dq-gallery__head">
        <div>
          <p className="dq-gallery__kicker">Development only · not in the production build</p>
          <h1>Components</h1>
          <p>Every component of <code>design/handoff/components.md</code>, in every state. Built only from tokens.</p>
        </div>
        <div role="radiogroup" aria-label="Theme" className="dq-gallery__themes">
          {(['system', 'dark', 'light'] as Theme[]).map((t) => (
            <Button key={t} variant={theme === t ? 'primary' : 'secondary'} size="sm" role="radio" aria-checked={theme === t} onClick={() => setTheme(t)}>
              {THEME_LABEL[t]}
            </Button>
          ))}
        </div>
      </header>

      <nav className="dq-gallery__toc" aria-label="Components">
        {[
          ['button', 'Button'],
          ['card', 'Card'],
          ['tabs', 'Tabs'],
          ['toast', 'Toast'],
          ['modal', 'Modal / sheet'],
          ['terminal', 'Terminal'],
          ['console', 'Console panel'],
          ['hud', 'HUD'],
          ['map', 'Map'],
          ['cards', 'Achievement cards'],
          ['share', 'Share sheet'],
        ].map(([id, t]) => (
          <a key={id} href={`#${id}`}>
            {t}
          </a>
        ))}
      </nav>

      <Section id="button" title="1 · Button">
        {VARIANTS.map((v) => (
          <Row key={v} label={v}>
            {SIZES.map((s) => (
              <Button key={s} variant={v} size={s}>
                Start mission
              </Button>
            ))}
            <Button variant={v} disabled>
              Disabled
            </Button>
            <Button variant={v} loading>
              Checking
            </Button>
          </Row>
        ))}
        <Row label="context">
          {TONES.map((t) => (
            <Button key={t} variant="context" tone={t}>
              {t === 'warning' ? 'Start exam' : `Fight ${t} boss`}
            </Button>
          ))}
        </Row>
        <Row label="loading toggle">
          <Button loading={loading} onClick={() => setLoading(true)} data-testid="load-btn">
            Run check
          </Button>
          <Button variant="text" onClick={() => setLoading(false)}>
            Reset
          </Button>
        </Row>
        <Row label="link">
          <Button href="/map" variant="secondary">
            Back to the map
          </Button>
        </Row>
      </Section>

      <Section id="card" title="2 · Card">
        <div className="dq-gallery__grid">
          <Card>
            <h3>Default</h3>
            <p>A static card.</p>
          </Card>
          {[1, 2].map((n) => (
            <Card key={n} selected={selected === n} onClick={() => setSelected(n)}>
              <h3>Interactive {n}</h3>
              <p>{selected === n ? 'Selected.' : 'Hover or click me.'}</p>
            </Card>
          ))}
          <Card locked lockedReason="Opens after Linux basics">
            <h3>Locked</h3>
            <p>Fog over the trail.</p>
          </Card>
        </div>
      </Section>

      <Section id="tabs" title="3 · Tabs">
        <Row label="mission (md)">
          <Tabs
            label="Mission panes"
            value={tab}
            onChange={setTab}
            idPrefix="g-mission"
            items={[
              { id: 'lesson', label: 'Lesson' },
              { id: 'terminal', label: 'Terminal' },
              { id: 'console', label: 'Console', updated: true },
            ]}
          />
          <p id={`g-mission-panel-${tab}`} role="tabpanel" aria-labelledby={`g-mission-tab-${tab}`}>
            Showing: {tab}
          </p>
        </Row>
        <Row label="console (sm)">
          <Tabs
            label="Console views"
            tone="console"
            size="sm"
            value={consoleTab}
            onChange={setConsoleTab}
            items={[
              { id: 'cluster', label: 'Cluster' },
              { id: 'metrics', label: 'Metrics', updated: true },
              { id: 'cloud', label: 'Cloud' },
              { id: 'gitops', label: 'GitOps' },
            ]}
          />
        </Row>
      </Section>

      <Section id="toast" title="4 · Toast">
        <div className="dq-gallery__stack">
          {STATIC_TOASTS.map((t) => (
            <ToastView key={t.id} toast={t} />
          ))}
        </div>
        <Row label="live">
          <Button variant="secondary" size="sm" onClick={() => toastStore.show({ variant: 'info', title: 'Progress saved', body: 'On this device.' })}>
            Show info
          </Button>
          <Button variant="secondary" size="sm" onClick={() => toastStore.show({ variant: 'success', title: '+40 XP', body: 'Mission complete.' })}>
            Show success
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => toastStore.show({ variant: 'share', title: 'Nice run. Share it?', action: { label: 'Make card', onClick: () => setClosedBy('toast action') } })}
          >
            Show share (stays)
          </Button>
          <Button variant="secondary" size="sm" onClick={() => toastStore.show({ variant: 'offline', title: "You're offline", body: 'Lessons you opened still work.' })}>
            Show offline
          </Button>
        </Row>
        <ToastRegion store={toastStore} />
      </Section>

      <Section id="modal" title="5 · Modal / sheet">
        <Row label="open">
          <Button variant="secondary" onClick={() => setModal('dialog')}>
            Open dialog
          </Button>
          <Button variant="context" tone="platform" onClick={() => setModal('moment')}>
            Play a moment
          </Button>
          <span className="dq-gallery__note" aria-live="polite">
            {closedBy && `Closed by: ${closedBy}`}
          </span>
        </Row>
        <Modal
          open={modal === 'dialog'}
          onClose={() => {
            setModal('none');
            setClosedBy('Esc or scrim');
          }}
          title="Reset this mission?"
          actions={
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  setModal('none');
                  setClosedBy('Cancel');
                }}
              >
                Cancel
              </Button>
              <Button
                onClick={() => {
                  setModal('none');
                  setClosedBy('Reset');
                }}
              >
                Reset
              </Button>
            </>
          }
        >
          <p>The machine goes back to how the mission started. Your XP and badges stay.</p>
          <Button variant="ghost" onClick={() => setStacked(true)}>
            Play a moment on top
          </Button>
        </Modal>
        <Modal
          kind="moment"
          open={modal === 'moment' || stacked}
          onClose={() => {
            if (stacked) setStacked(false);
            else setModal('none');
            setClosedBy('moment skipped or timed out');
          }}
          title="Level 4"
        >
          <p>You reached Level 4: Trailblazer.</p>
        </Modal>
      </Section>

      <Section id="terminal" title="6 · Terminal">
        <div className="dq-gallery__grid dq-gallery__grid--wide">
          <TerminalFrame title="Terminal · practice-1 (error + coach note)">
            <TerminalLog lines={SESSION}>
              <CoachNote>
                kubectl needs the resource type before the name: <code>deployment/web</code> or <code>deploy web</code>. No hearts lost in missions.
              </CoachNote>
            </TerminalLog>
            <TerminalInput value="kubectl scale deploy/web --replicas=4" onChange={() => {}} onSubmit={() => {}} />
          </TerminalFrame>
          <div className="dq-gallery__with-action">
            <TerminalFrame key={boot} title="Loading · terminal boot" busy>
              <TerminalLog lines={BOOT} typeOn />
            </TerminalFrame>
            <Button variant="ghost" size="sm" onClick={() => setBoot((b) => b + 1)}>
              Replay boot
            </Button>
          </div>
          <TerminalDemo />
          <TerminalFrame title="Terminal · running">
            <TerminalLog lines={[{ kind: 'command', text: 'terraform apply -auto-approve' }]} />
            <TerminalInput value="" onChange={() => {}} onSubmit={() => {}} running />
          </TerminalFrame>
          <TerminalFrame title="Terminal · success">
            <TerminalLog lines={[{ kind: 'ok', text: 'deployment.apps/web scaled' }]} />
            <TerminalSuccess xp={40} actions={<Button size="sm">Next mission</Button>}>
              4/4 pods ready. Within par, no hints.
            </TerminalSuccess>
          </TerminalFrame>
          <TerminalFrame title="Terminal · crashed">
            <TerminalCrashed reference="sim-k8s-0412" onRestart={() => setClosedBy('restart')} report={<Button variant="ghost">Report a mistake</Button>} />
          </TerminalFrame>
        </div>
      </Section>

      <Section id="console" title="7 · Console panel">
        <div className="dq-gallery__console">
          <ConsolePanel
            id="kube"
            tabs={
              <Tabs
                label="Console views"
                tone="console"
                size="sm"
                value={consoleTab}
                onChange={setConsoleTab}
                items={[
                  { id: 'cluster', label: 'Cluster' },
                  { id: 'metrics', label: 'Metrics' },
                  { id: 'cloud', label: 'Cloud' },
                  { id: 'gitops', label: 'GitOps' },
                ]}
              />
            }
          >
            <ResourceCard title="deployment/web" status={replicas > 2 ? 'pending' : 'ready'} statusText={`${Math.min(replicas, 2)}/${replicas} ready`}>
              <PodGrid pods={pods} />
              <ReplicaControl value={replicas} max={4} onChange={scale} />
            </ResourceCard>
            <ResourceCard title="pod/worker-5d8b" status="failed" statusText="CrashLoopBackOff">
              <PodGrid pods={[{ name: 'worker-…x1', state: 'Terminating' }]} />
            </ResourceCard>
            <EventList events={events} />
          </ConsolePanel>
        </div>
      </Section>

      <Section id="hud" title="8 · HUD (boss fight)">
        <div className="dq-gallery__stack dq-gallery__stack--wide">
          <Hud boss="The 3 a.m. Pager" tone="sre" hearts={{ left: hearts, total: 3 }} objective={{ label: 'Error rate', progress: 0.38, text: '6.2% → <1%' }} timer={872} />
          <Hud boss="Drifted cluster" tone="platform" hearts={{ left: 3, total: 3 }} objective={{ label: 'Resources in sync', progress: 0.75, text: '6 / 8' }} />
          <Hud boss="Cost spike" tone="cloud" hearts={{ left: 1, total: 3 }} />
        </div>
        <Row label="hearts">
          <Button variant="secondary" size="sm" onClick={() => setHearts((h) => Math.max(0, h - 1))}>
            Lose a heart
          </Button>
          <Button variant="text" size="sm" onClick={() => setHearts(3)}>
            Refill
          </Button>
        </Row>
      </Section>

      <Section id="map" title="9 · Map: waypoints and islands">
        <div className="dq-gallery__sea">
          <Island name="Base Camp" tone="basecamp" state="exploring" shape={2}>
            <WaypointTrail
              label="Base Camp lessons"
              items={TRAIL}
              popover={(w, close) => (
                <Button size="sm" disabled={w.state === 'locked'} onClick={close}>
                  {w.state === 'done' ? 'Replay' : w.state === 'in-progress' ? 'Continue' : 'Start'}
                </Button>
              )}
            />
          </Island>
        </div>
        <div className="dq-gallery__islands">
          {ISLAND_STATES.map((st, i) => (
            <Island key={st} name={`${st} isle`} tone={(['cloud', 'sre', 'platform', 'ml'] as const)[i]} state={st} shape={((i % 5) + 1) as 1 | 2 | 3 | 4 | 5}>
              <p className="dq-gallery__island-note">{st}</p>
            </Island>
          ))}
          <Island name="Fog lift" tone="devops" state={fogged ? 'fog' : 'available'} shape={5}>
            <Button variant="secondary" size="sm" onClick={() => setFogged((f) => !f)}>
              {fogged ? 'Lift the fog' : 'Fog again'}
            </Button>
          </Island>
        </div>
      </Section>

      <Section id="cards" title="10 · Achievement cards">
        <Row label="name">
          <input className="dq-gallery__input" aria-label="Name on the sample cards" value={cardName} maxLength={32} onChange={(e) => setCardName(e.target.value)} />
        </Row>
        {CARDS.map((c) => (
          <div key={c.tier} className="dq-gallery__cards">
            <h3>Tier {c.tier}</h3>
            <div className="dq-gallery__card-row">
              {(['landscape', 'square', 'story'] as CardFormat[]).map((f) => (
                <CardPreview key={f} card={c} format={f} name={cardName} />
              ))}
            </div>
          </div>
        ))}
      </Section>

      <Section id="share" title="11 · Share sheet">
        <Button variant="context" tone="sre" onClick={() => setShare(true)}>
          Share this win
        </Button>
        <ShareSheet open={share} onClose={() => setShare(false)} card={CARDS[1]} name={cardName} onNameChange={setCardName} url="https://example.org/bosses/pager" />
      </Section>
    </div>
  );
}
