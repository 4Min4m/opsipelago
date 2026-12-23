# Monitoring

Two independent checks:

1. **The smoke check** (in the repository). It proves the app works, not only that a page answers.
2. **An external uptime monitor with a public status page** (set up by hand). It still works if GitHub is down,
   and it gives visitors a place to look.

## 1. The smoke check (`.github/workflows/monitor.yml`)

- **When:** every 30 minutes (at :07 and :37, off the busy top of the hour) and on demand (*Actions*, *Monitor*,
  *Run workflow*). GitHub runs schedules only on the default branch, so the check starts once this is merged
  into `main`. GitHub may start a scheduled run some minutes late, and it pauses the schedules of a repository
  with no activity for 60 days. Any push or a manual run turns them back on.
- **What:** `monitor/site.mon.ts` in Chromium:
  1. load the address;
  2. open the first mission (`linux-basics`);
  3. run `echo $((6*7)) $(pwd)` in the simulated terminal;
  4. expect `42 /home/student`;
  5. fail on any uncaught error in the page.

  The counter is opted out and service workers are blocked, so the check sees the host's own answer and counts
  as no visitor. One retry absorbs a network blip.
- **Which addresses:**
  - the primary, from `.env` (`VITE_SITE_URL`);
  - the mirror, if the repository variable `MIRROR_URL` is set (*Settings*, *Secrets and variables*,
    *Actions*, *Variables*): `https://opsipelago.netlify.app`. Once the mirror's 301 is on (launch), the check
    follows it, so it tests that the redirect works and lands on a working primary.
- **On failure:** the workflow creates the label `outage` if it is missing. It then opens one issue,
  "Outage: the site fails its smoke check", or comments on the one already open. Each comment names the failing
  address and links the run, and screenshots are kept as a run artifact for 7 days. GitHub emails you when the
  issue opens, because issues created by Actions notify repository watchers. Watch the repository (*Watch*,
  *Custom*, *Issues*) to be sure.
- **On recovery:** the next good run comments "Recovered" and closes the issue. Its open time is the outage's
  length.
- **Locally:** run `npm run monitor` (checks the address in `.env`), or point it at another address:

```bash
MONITOR_URL=https://opsipelago.pages.dev npm run monitor
```

What it does not catch: a single lesson broken by a content change. The unit tests catch those, because they
run every reference solution, and so does the e2e suite in CI before a deploy.

## 2. External uptime monitor and status page (by hand, about 10 minutes)

Recommended: **UptimeRobot**'s free plan, which has HTTP checks, email alerts and a public status page. Read its
current free-plan terms when you sign up; any similar free service will do.

1. Sign up with the email you want alerts at.
2. Add a monitor of type *HTTP(s)* on the primary address, with the shortest interval the free plan allows.
3. Add a second monitor on the mirror address.
4. Add a keyword check: *Keyword* monitor, keyword `Opsipelago` (the page title, `APP_NAME`), "alert if not
   exists". A host's error page then counts as down.
5. Create a **status page** with both monitors. Use the status page's own address, not a subdomain of the
   site, so it stays up when the site is down. Put its link in `docs/ops/BCP.md` (Contacts) and, when the
   footer is redesigned (step 128), in the footer.
6. Turn on email alerts for down and up.

This adds no request from the app: the monitor visits the site, the site never calls the monitor. The
Privacy page needs no change.

## 3. Drift check (`.github/workflows/drift.yml`, step 152)

Some facts live outside the code, and nothing fails when they fall out of step with it. The drift check compares them
weekly (Monday 06:17 UTC), after every push to `main` (it first gives the hosts up to 15 minutes to build) and when
you press **Run workflow** (*Actions → Drift*). When something is out of step it opens one issue labelled `drift`
with a task per finding, updates that issue on later runs, and closes it when everything matches again.

| Finding | Fix |
|---|---|
| **About:** description, website or topics | The ⚙ next to "About" on the repository page; the expected values are in `repository-settings.md` §2 (and `scripts/lib/drift.ts`, kept equal by a test). After a rename or a new tagline, change both. |
| **Labels:** an issue form uses a label that doesn't exist | *Issues → Labels → New label* with that name. |
| **Live site:** a host serves no `/version.json`, or an older commit than `main` | Open the host's deploys (Cloudflare Pages → the project → Deployments; Netlify → Deploys) and retry the failed one. A host that skipped a documentation-only commit is not behind. |
| **Version:** `package.json` older than the newest `v*` release | Raise `version` in `package.json` to the release's number. |
| **STATUS.md:** "App version", "Tags" or a host row | Update that row of `docs/STATUS.md`. |

Run it yourself: `npm run drift` (`MIRROR_URL=https://… npm run drift` to include the mirror). Not checked, because no
API reads it: the social preview image (*Settings → General → Social preview*), which must be
`.github/social-preview.png`; look at it after `npm run og` changes that file.

## 4. Live checks (`.github/workflows/live-checks.yml`, step 158, by hand)

Two checks that need the internet, so neither a session nor CI runs them on their own. *Actions → Live checks → Run
workflow*, choose `both`, `lighthouse` or `links`:

- **lighthouse** measures the live primary (the address in `.env`, or the one typed into *url*) with the same pages
  and budgets as `npm run lighthouse`; the report is on the run's page (*Summary*) and attached as `lighthouse-live`.
  The landing page's performance is the median of 3 runs (step 160). A red run means a score is under its budget:
  the summary names it.
- **links** runs `npm run check:links` over every "Further reading", guide and "Try it on a real system" link (since step 160 one request at a time
  per site, 30 s wait; only 404, 410 or a vanished address fails the run, while 403, 429 and timeouts are listed to open
  by hand); both lists are on the run's page with the files the links are in. Check a dead one in a browser before
  changing a lesson.

Run both before launch and after a content change; neither commits anything nor opens an issue.

## Where to look first

| Signal | Means | Go to |
|---|---|---|
| Uptime monitor down, smoke check failing | the host is down or the deploy is broken | `BCP.md` scenarios 1–3 |
| Uptime monitor up, smoke check failing | the page loads but the app is broken (a bad deploy) | `BCP.md` scenario 3 |
| Only the mirror failing | Netlify paused or out of credits | `BCP.md` scenario 1 |
| Both fine, a visitor reports a problem | a content or browser-specific bug | `BCP.md` scenario 6 |
