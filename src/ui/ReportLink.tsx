import { useState, type ComponentType } from 'react';
import type { ReportContext } from '../game/report';
import { COMMUNITY_OPEN, REPO_URL } from '../config/site';
import { plainReportHref, REPORTS_ON_GITHUB, suggestLessonHref } from '../game/reportLinks';

type Dialog = ComponentType<{ context: ReportContext; onClose: () => void }>;

/**
 * "Report a mistake": opens a dialog that shows what the report holds (and offers to include the last commands),
 * then a pre-filled email or GitHub issue. The context is read at click time. The dialog loads on demand; if it
 * cannot (offline, before it was ever loaded), a plain report opens with where and the version only.
 */
export function ReportLink({ context, className, label = 'Report a mistake' }: { context: () => ReportContext; className?: string; label?: string }) {
  const [open, setOpen] = useState<{ Dialog: Dialog; ctx: ReportContext } | null>(null);
  return (
    <>
      <a
        className={className ?? 'report-link'}
        href={plainReportHref('unknown')}
        aria-haspopup="dialog"
        onClick={(e) => {
          e.preventDefault();
          const ctx = context();
          import('./report/ReportDialog').then(
            (m) => setOpen({ Dialog: m.ReportDialog, ctx }),
            () => {
              const href = plainReportHref(ctx.where);
              if (REPORTS_ON_GITHUB) window.open(href, '_blank', 'noopener');
              else window.location.href = href;
            },
          );
        }}
      >
        {label}
      </a>
      {open && <open.Dialog context={open.ctx} onClose={() => setOpen(null)} />}
    </>
  );
}

/** "Suggest a lesson": the lesson request form on GitHub, or an email with its questions. */
export function SuggestLessonLink({ className }: { className?: string }) {
  return (
    <a className={className} href={suggestLessonHref()} {...(REPORTS_ON_GITHUB ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
      Suggest a lesson
    </a>
  );
}

/** "Ask the community": the repository's Discussions (Q&A, ideas, show and tell); nothing while they are off. */
export function CommunityLink() {
  return COMMUNITY_OPEN ? (
    <a href={`${REPO_URL}/discussions`} target="_blank" rel="noopener noreferrer">
      Ask the community
    </a>
  ) : null;
}
