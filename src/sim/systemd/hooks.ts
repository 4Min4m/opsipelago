/** Extension points for programs with their own behaviour (Prometheus, Alertmanager, Loki...). */
import type { HttpResult, Request } from '../net';
import type { Process, SimState } from '../state';

/** `systemctl reload` / SIGHUP: (state, unit, main pid) → log lines (errors as priority 3). */
export const reloadHooks: ((state: SimState, unit: string, exe: string) => { msg: string; prio: number }[] | undefined)[] = [];

/** HTTP handlers for BinarySpec.app programs. */
export const appHandlers: Record<string, (state: SimState, req: Request & { body?: string }) => HttpResult | undefined> = {};

/**
 * Programs that read their own configuration when they start (nginx, named): check it, and either
 * fail the start with the program's log lines or say which ports it listens on. Keyed by BinarySpec.app.
 */
export const appStart: Record<string, (state: SimState) => { ports: number[]; tlsPorts?: Record<string, Record<string, string>>; bind?: Record<number, string[]>; /** Start log lines, in place of the package's startLog. */ log?: string[] } | { error: string[] }> = {};

/** A unit started successfully: (state, unit). */
export const startHooks: ((state: SimState, unit: string) => void)[] = [];

/**
 * Runs a oneshot service's ExecStart= line as a user, in a shell of that machine (wired by core.ts, which has the
 * shell): exit code and output lines, which go to the journal.
 */
export const scriptRunner: { run?: (state: SimState, user: string, line: string, env: Record<string, string>, cwd?: string) => { code: number; lines: string[] } } = {};

/** A process is about to end by a signal (systemctl stop = 15): (state, process, signal). A program that saves on exit does it here. */
export const exitHooks: ((state: SimState, proc: Process, signal: number) => void)[] = [];
