import type { ReactNode } from 'react';
import type { ApiResult } from '../../../../sim/browser';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The page models the Jenkins controller sends (see `sim/ci/jenkins/pages.ts` and `web.ts`). */
export interface JPage {
  app: 'jenkins';
  title: string;
  page: string;
  version: string;
  now: number;
  path: string;
  query: Record<string, string>;
  user: { name: string; fullName: string; admin: boolean } | null;
  crumb: string | null;
  crumbs?: { label: string; href: string }[];
  live?: boolean;
  [key: string]: any;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface Ctx {
  p: JPage;
  url: string;
  navigate: (to: string) => void;
  /** A call from the page's script: JSON in and out, with the crumb header as Jenkins' own UI sends it. */
  call: (method: string, path: string, body?: unknown) => ApiResult;
  notify: (text: string, kind?: 'error' | 'success') => void;
}

/** Jenkins' own wording for durations: "850 ms", "16 sec", "2 min 3 sec", "1 hr 4 min", "2 days 3 hr". */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} sec`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} sec`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hr ${m % 60} min`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ${h % 24} hr`;
}

export const ago = (p: JPage, at: number) => duration(Math.max(0, p.now - at));

/** A status icon: a build result, a job's ball colour, or a stage status. Never colour alone: each has a symbol and a label. */
export function Status({ of, building, size = 'm' }: { of: string | null | undefined; building?: boolean; size?: 's' | 'm' | 'l' }) {
  const base = (of ?? 'notbuilt').replace('_anime', '');
  const running = building || (of ?? '').endsWith('_anime') || of === 'IN_PROGRESS';
  const kind =
    base === 'SUCCESS' || base === 'blue' ? 'ok' : base === 'FAILURE' || base === 'FAILED' || base === 'red' ? 'bad' : base === 'UNSTABLE' || base === 'yellow' ? 'warn' : base === 'ABORTED' || base === 'aborted' ? 'aborted' : base === 'disabled' ? 'disabled' : 'none';
  const label = running ? 'In progress' : { ok: 'Success', bad: 'Failed', warn: 'Unstable', aborted: 'Aborted', disabled: 'Disabled', none: 'Not built' }[kind];
  const sym = running ? '◔' : { ok: '✓', bad: '✕', warn: '!', aborted: '⊘', disabled: '⊘', none: '–' }[kind];
  return (
    <span className={`jk-status ${kind}${running ? ' running' : ''} ${size}`} role="img" aria-label={label} title={label}>
      <span aria-hidden>{sym}</span>
    </span>
  );
}

export function Link({ ctx, to, children, className }: { ctx: Ctx; to: string; children: ReactNode; className?: string }) {
  return (
    <button type="button" className={`jk-link${className ? ` ${className}` : ''}`} onClick={() => ctx.navigate(to)}>
      {children}
    </button>
  );
}

export function Title({ children, status, building }: { children: ReactNode; status?: string | null; building?: boolean }) {
  return (
    <h1 className="jk-title">
      {status !== undefined && <Status of={status} building={building} size="l" />}
      <span>{children}</span>
    </h1>
  );
}

export function Notice({ kind = 'info', children }: { kind?: 'info' | 'error' | 'warning'; children: ReactNode }) {
  return (
    <div className={`jk-notice ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

/** Run a call; on error show its message, on success navigate where the server says (or reload). */
export function submit(ctx: Ctx, method: string, path: string, body?: unknown, done?: string): boolean {
  const r = ctx.call(method, path, body);
  if (!r.ok) {
    ctx.notify(r.error);
    return false;
  }
  const to = (r.data as { redirect?: string } | null)?.redirect;
  ctx.navigate(done ?? (to ? new URL(to, ctx.url).pathname : ctx.url));
  return true;
}

/** The job a job page (or a branch's page) is about: its last breadcrumb. */
export const jobHref = (ctx: Ctx): string => ctx.p.job?.href ?? ctx.p.crumbs?.[ctx.p.crumbs.length - 1]?.href ?? '/';
