import { announceCommand } from '../backup/notice';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { ReactNode, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { loadPacks, packsInText } from '../../game/packs';
import { allCommands, isPackLoaded } from '../../sim/registry';
import type { Shell } from '../../sim/shell/shell';
import type { EditRequest, RunResult } from '../../sim/shell/types';
import '../components/components.css';
import { TerminalCrashed, TerminalFrame } from '../components/Terminal';
import { buttonClass } from '../components/Button';
import { ReportLink } from '../ReportLink';
import { describeError, errorRef } from '../states/errorRef';
import { hasViews, ViewsPanel } from '../views/ViewsPanel';
import { Editor } from './Editor';
import { promptParts } from '../../sim/prompt';
import { EXTRA_KEYS, withCtrl } from './extraKeys';
import { LineEditor } from './lineEditor';
import { MONO_FALLBACK, monoFont, monoFontReady, reducedMotion, terminalFontSize, terminalTheme } from '../design/theme';

const GREEN = '\x1b[1;32m';
const BLUE = '\x1b[1;34m';
const YELLOW = '\x1b[1;33m';
const RED = '\x1b[31m';
const RESET = '\x1b[0m';

/** The simulator's own line about a real command it does not have. */
const NOT_SIMULATED = /^opsipelago: .*not simulated/m;

/** A clickable link in the terminal (OSC 8). */
const hyperlink = (url: string, text: string): string => `\x1b]8;;${url}\x07${text}\x1b]8;;\x07`;

/** Convert program output to what xterm expects (CR+LF line endings). */
export function toTerminal(text: string): string {
  return text.replace(/\r?\n/g, '\r\n');
}

/**
 * Does this output leave the cursor in the middle of a line? The prompt is drawn by erasing the current
 * line, so output without a final newline (`printf x`, `base64 -d`) would vanish under it. Like zsh, the
 * terminal then moves to a new line first.
 */
export function endsMidLine(texts: string[]): boolean {
  const all = texts.join('');
  return all.length > 0 && !/\n$/.test(all);
}

export function promptFor(shell: Shell): string {
  const p = promptParts(shell.activeState);
  if (p.style === 'sh') return `${p.path} ${p.sigil} `;
  // Inside a container the user@host part is shown in a different colour.
  const who = shell.activeState.context ? YELLOW : GREEN;
  return `${who}${p.userHost}${RESET}:${BLUE}${p.path}${RESET}${p.sigil} `;
}

interface Props {
  shell: Shell;
  /** Printed once when the terminal starts. */
  banner?: string;
  /** Runs a line; defaults to `shell.run`. Missions route commands through their session. */
  execute?: (line: string) => RunResult;
  /** Called after every executed line. May return extra text to print before the next prompt. */
  onCommand?: (line: string, result: RunResult) => string | void;
  /** Called after the editor saved a file or a web page in the browser changed the machine. May return extra text to print. */
  onFileSaved?: () => string | void;
  /** Draw the terminal in the Expedition frame with this header ("Terminal · host") and the SIMULATED badge. */
  title?: string;
  /** Where the views and the 🌐 Browser go (the mission screen's Console pane); above the terminal when not given. */
  consoleTarget?: HTMLElement | null;
  /** Told whether the machine has anything for the console, and whether the browser is open in it. */
  onConsole?: (s: { available: boolean; browsing: boolean }) => void;
  /** Under the terminal, above the key row: coach notes and the stuck panel (mission screen). */
  notes?: ReactNode;
  /** Replaces the key row (the mission's success state). */
  finished?: ReactNode;
  /**
   * When the simulator throws (a bug), the crash panel replaces the key row: "Restart the lab" calls this. Without it
   * the panel offers to keep going on the same machine.
   */
  onRestart?: () => void;
  /** Where a crash report says it happened, e.g. `lesson "Linux basics", mission 2`. */
  reportWhere?: string;
}

interface Crash {
  ref: string;
  error: string;
  commands: string[];
}

/** How many lines of the last command's output the screen-reader log keeps. */
export const LOG_LINES = 20;
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]/g;

/** The plain text a screen reader gets for one command: the command, then its last LOG_LINES lines of output. */
export function logText(line: string, output: string[]): string {
  const lines = output.join('').replace(ANSI, '').split(/\r?\n/).filter((l) => l.trim());
  return [`$ ${line}`, ...lines.slice(-LOG_LINES)].join('\n');
}

export function TerminalPane({ shell, banner, execute, onCommand, onFileSaved, title, consoleTarget, onConsole, notes, finished, onRestart, reportWhere }: Props) {
  const [crash, setCrash] = useState<Crash | null>(null);
  /** The last command and its output, for the `role="log"` live region (xterm's canvas says nothing). */
  const [said, setSaid] = useState('');
  const host = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ execute, onCommand, onFileSaved });
  callbacks.current = { execute, onCommand, onFileSaved };
  const [edit, setEdit] = useState<EditRequest | null>(null);
  const editing = useRef(false);
  editing.current = edit !== null;
  /** Live terminal + line editor, for printing after the editor closes. */
  const live = useRef<{ term: Terminal; editor: LineEditor } | null>(null);
  /** Feeds input to the terminal, from the keyboard or the extra-key bar. */
  const input = useRef<(data: string) => void>(() => {});
  /** Ctrl on the extra-key bar is armed for the next key. */
  const [ctrl, setCtrl] = useState(false);
  /** Counts executed commands and saved files: the views above the terminal follow it. */
  const [tick, setTick] = useState(0);
  const ctrlArmed = useRef(false);
  /** The terminal input's description: how to leave it with the keyboard. */
  const leaveHint = useId();

  useEffect(() => {
    if (!host.current) return;
    const term = new Terminal({
      cursorBlink: !reducedMotion(),
      fontFamily: MONO_FALLBACK,
      fontSize: terminalFontSize(),
      theme: terminalTheme(),
      convertEol: false,
      // Our own links only (OSC 8, `hyperlink`): a new tab, so the lab stays as it is.
      linkHandler: { activate: (_, uri) => void window.open(uri, '_blank', 'noopener') },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current);
    // A hidden terminal (another tab is showing on a small screen) has no size to fit to yet.
    const refit = () => {
      if (host.current && host.current.clientWidth > 0 && host.current.clientHeight > 0) fit.fit();
    };
    refit();
    // Switch to the design's mono font once it has loaded; xterm measures the glyphs again on the change.
    let alive = true;
    void monoFontReady().then(() => {
      if (!alive) return;
      term.options.fontFamily = monoFont();
      refit();
    });

    const editor = new LineEditor({
      prompt: () => promptFor(shell),
      complete: (line, cursor) => shell.complete(line, cursor),
      needsMore: (text) => shell.needsMore(text),
      cols: () => term.cols,
    });
    if (banner) term.write(toTerminal(banner));
    term.write(editor.render(true));
    live.current = { term, editor };

    let toldList = false;
    const execute = (line: string) => {
      const run = callbacks.current.execute ?? ((l: string) => shell.run(l));
      let result: RunResult;
      try {
        result = run(line);
      } catch (e) {
        // A simulator bug: say so in the terminal, and offer a fresh lab and a report (design 10, "lab crashed").
        const error = describeError(e);
        const ref = errorRef('sim', error);
        console.error(e);
        term.write(`${RED}opsipelago: the simulator crashed on this command (ref: ${ref}). That's a bug in Opsipelago, not in your command.${RESET}\r\n`);
        setCrash({ ref, error, commands: [...shell.state.history].slice(-10) });
        term.write(editor.render(true));
        return;
      }
      announceCommand();
      if (result.clear) term.clear();
      for (const chunk of result.output) {
        const text = toTerminal(chunk.text);
        term.write(chunk.stream === 'stderr' && !chunk.note ? RED + text + RESET : text);
      }
      // The first time a command turns out not to be simulated: where the whole list is (step 200).
      const missing = !toldList && result.output.some((c) => NOT_SIMULATED.test(c.text));
      if (missing) {
        toldList = true;
        term.write(toTerminal(`\x1b[2mEverything that is: ${hyperlink(`${window.location.origin}/simulated`, `${window.location.host}/simulated`)}\x1b[0m\n`));
      }
      const extra = callbacks.current.onCommand?.(line, result);
      if (extra) term.write(toTerminal(extra));
      setSaid(logText(line, [...result.output.map((c) => c.text), extra ?? '']));
      if (result.edit) setEdit(result.edit);
      setTick((t) => t + 1);
      if (endsMidLine([...result.output.map((c) => c.text), extra ?? ''])) term.write('\r\n');
      term.write(editor.render(true));
    };

    /** While a simulator pack is loading, typed lines wait here so they still run in order. */
    let waiting: Promise<void> | null = null;
    const submit = (line: string) => {
      // A command of a pack this lesson didn't need (say `kubectl` in a Linux lesson) loads it first.
      const missing = packsInText(line).filter((id) => !isPackLoaded(id));
      if (!missing.length && !waiting) return execute(line);
      const before = waiting ?? Promise.resolve();
      if (missing.length) term.write(`\x1b[2mLoading the ${missing.join(', ')} tools…\x1b[0m\r\n`);
      const mine: Promise<void> = before
        .then(() => loadPacks(missing))
        .then(
          () => shell.addMissing(allCommands()),
          () => term.write(`${RED}opsipelago: could not load the ${missing.join(', ')} tools (are you offline?)${RESET}\r\n`),
        )
        .then(() => {
          execute(line);
          if (waiting === mine) waiting = null;
        });
      waiting = mine;
    };

    input.current = (typed) => {
      if (editing.current) return;
      let data = typed;
      if (ctrlArmed.current) {
        data = withCtrl(typed);
        ctrlArmed.current = false;
        setCtrl(false);
      }
      for (const ev of editor.feed(data)) {
        if (ev.type === 'write') {
          // Keystrokes typed while a pack loads are still edited; their echo follows the pending output.
          if (waiting) void waiting.then(() => term.write(ev.data));
          else term.write(ev.data);
        } else if (ev.type === 'clear') term.clear();
        else submit(ev.line);
      }
    };
    const sub = term.onData((data) => input.current(data));
    // Step 137, no keyboard trap (WCAG 2.1.2): Tab completes inside the terminal, so Escape releases it and the next
    // Tab or Shift+Tab moves the focus on, as the browser does elsewhere. Any other key keeps the terminal's Tab.
    let released = false;
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== 'keydown') return true;
      if (ev.key === 'Escape') released = true;
      else if (ev.key === 'Tab' && released) {
        released = false;
        return false;
      } else if (!['Shift', 'Control', 'Alt', 'Meta'].includes(ev.key)) released = false;
      return true;
    });
    term.textarea?.setAttribute('aria-describedby', leaveHint);

    // Refit whenever the panel changes size (window resize or layout changes).
    const ro = new ResizeObserver(refit);
    ro.observe(host.current);
    term.focus();
    return () => {
      alive = false;
      live.current = null;
      ro.disconnect();
      sub.dispose();
      term.dispose();
    };
  }, [shell, banner]);

  const browsing = useRef(false);
  const available = hasViews(shell.state);
  const report = useRef(onConsole);
  report.current = onConsole;
  useEffect(() => report.current?.({ available, browsing: browsing.current }), [available, tick]);
  const views = (
    <ViewsPanel
      state={shell.state}
      tick={tick}
      docked={!!consoleTarget}
      onBrowsing={(b) => {
        browsing.current = b;
        report.current?.({ available: hasViews(shell.state) || b, browsing: b });
      }}
      onChange={() => {
        const extra = callbacks.current.onFileSaved?.();
        if (extra && live.current) live.current.term.write('\r\x1b[J' + toTerminal(extra) + live.current.editor.render(true));
        setTick((t) => t + 1);
      }}
    />
  );
  const body = (
    <div className="terminal-wrap">
      {consoleTarget ? createPortal(views, consoleTarget) : consoleTarget === undefined && views}
      <div ref={host} className="terminal-host" />
      <p id={leaveHint} className="dq-visually-hidden">
        Tab completes commands. To leave the terminal, press Escape, then Tab.
      </p>
      <div className="dq-visually-hidden" role="log" aria-live="polite" aria-label="Terminal output">
        {said}
      </div>
      {!edit && notes}
      {!edit && crash && (
        <TerminalCrashed
          reference={crash.ref}
          onRestart={() => {
            setCrash(null);
            onRestart?.();
          }}
          restartLabel={onRestart ? 'Restart the lab' : 'Keep going'}
          text={onRestart ? undefined : "That's on us, not you. Your progress is safe. You can keep going on this machine; please report it if it happens again."}
          report={
            <ReportLink
              className={buttonClass({ variant: 'ghost' })}
              context={() => ({ where: reportWhere ?? `the terminal on ${window.location.pathname}`, commands: crash.commands, error: `ref: ${crash.ref} · ${crash.error}` })}
            />
          }
        />
      )}
      {!edit && !crash && finished}
      {!edit && !crash && !finished && (
        <div className="extra-keys" role="toolbar" aria-label="Extra keys">
          {EXTRA_KEYS.map((k) => (
            <button
              key={k.label}
              title={k.title}
              aria-pressed={k.ctrl ? ctrl : undefined}
              className={k.ctrl && ctrl ? 'armed' : ''}
              // Keep the focus (and the on-screen keyboard) on the terminal.
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => {
                if (k.ctrl) {
                  ctrlArmed.current = !ctrlArmed.current;
                  setCtrl(ctrlArmed.current);
                } else if (k.send) input.current(k.send);
                live.current?.term.focus();
              }}
            >
              {k.label}
            </button>
          ))}
        </div>
      )}
      {edit && (
        <Editor
          request={edit}
          onSaved={() => {
            const extra = callbacks.current.onFileSaved?.();
            setTick((t) => t + 1);
            const l = live.current;
            if (extra && l) l.term.write('\r\x1b[J' + toTerminal(extra) + l.editor.render(true));
          }}
          onClose={() => {
            setEdit(null);
            live.current?.term.focus();
          }}
        />
      )}
    </div>
  );
  return title ? (
    <TerminalFrame title={title} className="terminal-frame">
      {body}
    </TerminalFrame>
  ) : (
    body
  );
}
