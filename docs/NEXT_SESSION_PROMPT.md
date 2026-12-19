# Prompt for the next session

The pre-launch program (steps 106–141) and the rename to Opsipelago (steps 142–149) are finished; the launch is the
owner's list in `docs/LAUNCH-READINESS.md`. After the repository rename, attach `4Min4m/opsipelago` (not `DevQuest`) to
the new session.
Use this prompt for the next working session: fixing what the friend test or the live checks found, or, after
launch, the first item of `docs/CONTENT_ROADMAP.md`. Copy everything below the line into a new chat with this
repository attached, and fill in the part at the end first. (The prompt that started the pre-launch program is in
git history: this file at step 105.)

---

Read, in this order: `CLAUDE.md`; the top of `docs/CHECKPOINT.md` (Checkpoint 15); `docs/STATUS.md` (the status snapshot);
`docs/LAUNCH-READINESS.md`;
`docs/prelaunch/05-quality-report.md`; `docs/qa/FRIEND-TEST.md` if I give you friend-test results. Skim
`docs/prelaunch/PLAN.md` (how the pre-launch steps were done, with notes), `docs/prelaunch/design-gaps.md` and
`docs/prelaunch/design-qa.md` before touching a screen, and `docs/CATALOG.md` (what the app contains).

This is **Opsipelago** (DevQuest until step 143), a free, browser-only, gamified learning platform for DevOps, SRE, platform, cloud and ML
engineering, with a simulated terminal and simulated web consoles (no backend, no runtime AI; the only runtime
network call is the anonymous GoatCounter counter).

How to work (my rules):

- Plan first, then one numbered step at a time, continuing the numbering from **step 157**. After each step: typecheck,
  the unit tests, `npm run build`, `node scripts/check-bundle.mjs`, `node scripts/licenses.mjs --check`,
  `npm run contrast` and the e2e suite; commit and push to the session's branch; **no pull requests**; summarize and
  wait for "start step N", unless I say "continue through step N".
- Verify every UI change in a real browser (Playwright against `npx vite preview --port 4173`) at phone and desktop
  widths, in both themes. Keep the first-load budget (300 kB; the current figure is the "First load" row of `docs/STATUS.md`).
- Stop and ask before: deleting or substantially rewriting lesson content, a progress-format change that could lose
  data, a dependency over 50 kB gzipped, any third-party service, or changing a design token value.
- **Fixed decisions (never revisit):** no accounts; free, nothing asks for money; code FSL-1.1-MIT, content
  CC BY-NC-SA 4.0, say "source-available", never "open source"; everything simulated is labelled "Simulated"; no
  vendor or certification logos and no mascot-like emoji; exams are "exam-style practice"; an achievement card says
  "Practice achievement on Opsipelago. Not an official certification." and never uses LinkedIn's "Add
  license/certification" flow; no new tracking, cookies or third-party requests beyond GoatCounter, fonts
  self-hosted; never invent facts or numbers (counts come from the content); name, URLs and author links only from
  `src/config/site.ts`.
- Recommend one choice when you need a decision; don't give me a survey. Park improvement ideas unless I ask.
- Follow `CLAUDE.md` "Change history, status and documentation": a plain-language entry in `docs/HISTORY.md` for every
  change a user could notice (`[post]` if worth announcing), `docs/STATUS.md` and `docs/LAUNCH-READINESS.md` kept
  true, no new documentation files when one fits. Never commit or edit my external launch plan.
- First check: CI, Docs and Drift on `main` after the last merge.
- Update `docs/CHECKPOINT.md` at the end of the body of work.

What I want this session (edit before pasting):

- [ ] Fix the friend test's blocking issues: *(paste the record sheets' "blocking" lines here)*
- [ ] Fix what the live checks found: *(LinkedIn Post Inspector, Lighthouse on the live site, the monitor)*
- [ ] Or, after launch: start `docs/CONTENT_ROADMAP.md` item *(name it)*.
