# Optional profiles: design

**Status: a proposal, written 2026-12-23 (step 207). Nothing here is built, and nothing will be until the owner has
reviewed it.** It covers item C of the launch-planning list; its rows are in `docs/CONTENT_ROADMAP.md` §8 (C.1–C.3).

## In short

- **Recommendation:** build phase 1 only (sign in with GitHub, sync, export, delete) on Cloudflare Workers with a D1
  database in the EU. It fits the current host, costs nothing up to roughly 50,000 learners, then about $5 a month.
- **Then stop and look.** Build the public profile (phase 2) if people use the sync. For community (phase 3), link to
  GitHub Discussions instead of running our own comments.
- **The price is not money but duty:** the owner becomes responsible for personal data under the GDPR, and for a service
  that can fail. "No accounts, no server" stops being true and must be reworded everywhere (§8).
- **Before building:** the seven decisions in §9.

## 1. Principles

1. **Optional and never pushy.** The invitation follows `design/screens/09-optional-account-invite.html`: shown only
   after 5 active days and 30 completed missions, in the map's side panel, never a modal, never over a mission. "Maybe
   later" hides it for 30 days, "Don't ask again" for good.
2. **Everything works without an account,** offline too. No lesson, exam, badge or card needs one.
3. **The browser stays the source of truth.** The server holds a copy. If the service is down, over its limit or closed,
   nobody loses progress.
4. **Free for learners, no ads, nothing sold or shared.**
5. **Store as little as possible.** No email, no real name, no commands, no simulated machines.
6. **Honest wording.** A completion is a record, not proof of skill, and never a certification.

## 2. Phases

### Phase 1: sync (size L)

What the learner gets: sign in with GitHub; progress, badges and exam scores on every device; *Download my data*,
*Sign out everywhere* and *Delete my account* on one settings panel.

- **Synced:** the content of today's backup file (progress, badges, exams, project
  stages, notes). Notes exist in the data format, but the app has no screen to write them yet; sync would carry them once it has.
- **Not synced:** settings (theme, Mastodon server…) and saved machines of projects and exam simulators. A machine can be
  several megabytes; it stays on the device where it was started, and the panel says so.

### Phase 2: public profile page (size M)

- **Off by default.** The learner switches it on, picks a handle (not their GitHub name unless they choose it) and sees a
  preview first. Off again removes the page at once.
- **Shows:** handle, optional display name, paths completed, badges, projects, passed practice exams, member since.
  **Never shows:** failed attempts, struggles, hearts, activity times or notes.
- **Not offered to search engines** (`noindex`) unless the learner ticks a second box.
- **Verification.** Progress is made in the browser, so anyone with developer tools can send an invented record. The
  server rejects only the impossible (unknown missions, more XP than exists). "Recorded by Opsipelago" could be read as
  "checked by Opsipelago", so the suggested line is: *"Practice recorded in this learner's browser with Opsipelago.
  Not verified, not a certification."*
- Achievement cards link to the profile when it is public, otherwise to the achievement's page, as today.

### Phase 3: community (size S as links, L as our own system)

| | Links to GitHub Discussions (recommended) | Our own comments and following |
|---|---|---|
| Work | A link per mission that searches or opens a topic | Comments, reports, moderation tools, blocking, notifications |
| Moderation | GitHub's tools, the owner as moderator | All ours, every day |
| Law | GitHub hosts the content | We host user content: the EU's Digital Services Act asks for a contact point, a way to report and reasoned decisions, even of a small site |
| Personal data | None extra | Texts, social graph |

Missions by learners come through pull requests in the format of B.3; they need no account here. Following other learners
is left out until someone asks for it.

### Phase 4: owner metrics (size S)

A nightly job writes totals only: registered learners, active in the last 7 days, completions per lesson. Counts under 10
show as "fewer than 10". No page per person, no export of rows. It needs phase 1, and the learner's privacy page says it.

## 3. Options

Four realistic ways, compared for phase 1 with room for phase 2.

| | **A. Cloudflare Workers + D1** | **B. Supabase** | **C. The learner's own GitHub gist** | **D. A small EU server with PostgreSQL** |
|---|---|---|---|---|
| What it is | Functions under `/api` on today's site, with an SQLite database | Hosted PostgreSQL with sign-in built in | Progress saved to a private gist; only a tiny token exchange is ours | A machine we run |
| Sign-in | We write it | Ready-made | GitHub | We write it |
| Address | Same as the site, so the security policy stays "own origin only" | Another host: the policy must allow it, and a client library adds to the download | `api.github.com` must be allowed | Another host |
| Personal data we hold | GitHub number, progress | The same, plus the email address by default | Almost none | GitHub number, progress |
| Public profile, metrics | Yes | Yes | Not really | Yes |
| When the free limit is reached | It refuses requests until midnight UTC; no bill | Restrictions; a free project also pauses when unused | GitHub's limits per learner | None; the machine is paid from day one |
| Backups | Any minute of the last 7 days (free), 30 days (paid) | None on the free plan, daily on Pro | GitHub's | Ours to build |
| Operations | Low | Low | Lowest | Updates, backups, monitoring: all ours |
| Main drawback | Tied to Cloudflare; no ready sign-in | The step to $25 a month comes early | Asks for write access to **all** the learner's gists | A server to look after |

**Why A.** Same host, same address, same deployment; the free plan stops instead of billing; the database can be tied to
the EU. A plain SQLite database and a JSON document also leave easily. KV, Cloudflare's other store, does not fit: only
1,000 free writes a day, and two devices can read old values for a while. C is the fallback if holding personal data turns
out to be unwanted: least duty, but an alarming permission screen.

### Cost

**Assumptions** (guesses, to be replaced by real counts): 13 % of the registered learners play on a given day; each such
day makes 12 requests and 5 saves; a save writes 3 rows. Stored size, measured with this app's code: progress is 18 kB
after 100 missions (1.8 kB compressed) and 104 kB after all 581 (11 kB compressed). Counted as 20 kB per learner, with
three earlier versions kept.

| Registered learners | 1,000 | 10,000 | 100,000 |
|---|---|---|---|
| Playing per day | 130 | 1,300 | 13,000 |
| Requests per day (A free: 100,000) | 1,600 | 16,000 | 156,000 |
| Rows written per day (A free: 100,000) | 2,000 | 20,000 | 195,000 |
| Stored (A free: 500 MB per database; paid: 10 GB) | 20 MB | 200 MB | 2 GB |
| **A. Workers + D1** | **$0** | **$0** | **$5 a month** |
| **B. Supabase** | $0, no backups | $0, no backups; $25 with them | $25 a month |
| **C. Gist** | $0 | $0 | $0 |
| **D. Own server** | a few euros a month | the same | a larger machine |

A leaves the free plan at about 50,000 learners (rows written) under these assumptions; twice the activity halves that.
On the paid plan extra use is billed ($0.30 per million requests, $1 per million rows written), so it needs a billing
alert. A domain name is not needed for any of this.

**Prices were read on 2026-12-23 from search extracts of the providers' own pages, because those sites could not be opened from the
build environment. Supabase's pause and backup rules come from third-party guides. Open the pages below before deciding.**
[Workers](https://developers.cloudflare.com/workers/platform/pricing/) ·
[D1 prices](https://developers.cloudflare.com/d1/platform/pricing/) ·
[D1 limits](https://developers.cloudflare.com/d1/platform/limits/) ·
[KV](https://developers.cloudflare.com/kv/platform/pricing/) ·
[Supabase](https://supabase.com/pricing) ·
[Supabase active users](https://supabase.com/docs/guides/platform/manage-your-usage/monthly-active-users)

## 4. Architecture of option A

```
browser                                   Cloudflare (opsipelago.pages.dev)
localStorage ── AppStorage (as today)
      │ subscribes                        /api/auth/github, /api/auth/callback, /api/auth/signout
      └── sync agent (own chunk,    ───►  /api/sync     GET: copy + revision · PUT: only if the revision matches
          loaded only when signed in)     /api/account  GET: everything we hold · DELETE
                                                │
                                          D1 database, jurisdiction "eu"
```

### How it plugs into the storage layer

`AppStorage` (`src/storage/index.ts`) is synchronous: the app loads and saves at once. A remote store cannot take its
place, and should not (principle 3). So the local store stays as it is and a **sync agent** works beside it: it listens for changes,
waits until things are quiet (about 30 seconds, or when the page is hidden), then sends the document. Learners who are not signed
in never download it, so the first load stays the same but for the settings link.

### Two devices, one progress

Each device remembers the revision it last synced. A save names that revision; if another device was faster, the server
answers "conflict", and the device fetches, merges and tries again.

**Today's merge is not enough.** `keepHigher` was made for backups: it takes the higher total XP. Two devices that each
earned 200 XP offline would end up with 200, not 400. The sync needs a merge that knows the last common version:

- **XP and counters:** last common value + what each side added.
- **Missions, badges, exams:** the better record of each, as `keepHigher` does.
- **Notes (once they have a screen):** the newer edit; a deleted note leaves a marker, or it would come back.
- **Reset progress:** starts a new "generation", or the other device would bring everything back.

This merge is the riskiest part. It is pure code and gets property tests (same result in any order, repeated syncs change
nothing, nothing earned is lost) before any server exists.

### Data

| Table | Holds | Kept |
|---|---|---|
| `learner` | our random id, GitHub's numeric id, created, last active day | until deletion |
| `progress` | the document (compressed), revision, schema version; three earlier versions | until deletion |
| `session` | hash of the session token, expiry, coarse device name ("Firefox on Linux") | 90 days unused |
| `profile` (phase 2) | handle, display name, what is public | until switched off |
| `totals` (phase 4) | day, metric, number | no personal data |

A document from a newer app version than the page knows is never overwritten: the page asks for a reload, as it does
today for local data.

### Security

- **Sign-in:** GitHub OAuth with **no scope**, which gives read access to public information only. We use the numeric id,
  then throw GitHub's token away. With `state` and PKCE.
- **Session:** a random token in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie; only its hash is stored. `pages.dev` is on the
  Public Suffix List, so other sites on that domain cannot set or read our cookies.
- **Requests that change something** must come from our own origin and carry JSON.
- **Limits:** one save per 10 seconds per session, 512 kB per document, sign-in attempts limited per address without storing
  the address. Unknown fields are dropped with the app's own readers.
- **Abuse:** no text is public in phase 1. In phase 2 handles have a list of reserved names and a report link.
- **Secrets:** the OAuth client secret lives in Cloudflare's settings, never in the repository. A switch turns sync
  off without a new build.
- **Backups:** D1's restore by minute, plus a weekly encrypted export kept 30 days. A restore must not bring back deleted
  accounts, so deletions are kept as a list of hashes for 30 days and applied again. Tested once before opening, then
  added to `docs/ops/BCP.md`.
- **Technical care:** Functions run for `/api/*` only, so pages stay static; the service worker must never store
  `/api`; the Netlify mirror has no `/api`, so it hides the sign-in.

## 5. Moving existing progress into an account

1. The learner signs in on the device they have been using. Nothing has been sent yet.
2. The app shows what this browser holds and what the account holds, with the same summary the import dialog
   uses (missions, badges, XP).
3. **Account empty:** *Copy my progress to my account.* **Both have progress:** *Combine* (default) or *Use the account's*.
   With no common version yet, combining uses `keepHigher`, so nothing is counted twice.
4. A backup file is offered first, exactly today's export format (`exportSave` + checksum).
5. Signing out asks whether to keep the progress in this browser (default) or remove it (shared computer).

*Download my data* gives the same file plus the account's own rows, so it also imports into a browser with no account.

## 6. Privacy and law

**This is preparation, not legal advice.** Points marked **(adviser)** need one.

| Topic | Proposal |
|---|---|
| Who is responsible | The owner, as a private person or a business, is the controller. The privacy page must name them with a contact address. |
| Lawful basis | Sync and the public profile: performing the service the learner asked for (GDPR art. 6(1)(b)). Security limits: legitimate interest (6(1)(f)). No marketing. **(adviser)** |
| Agreement with the host | Cloudflare's data processing addendum is part of its self-serve terms and includes the EU's standard clauses. Save a dated copy. GitHub is a separate controller for its own sign-in. |
| Where the data is | D1 with jurisdiction `eu`, which can be chosen **only when the database is created**. The code itself runs near the visitor, so requests can be processed outside the EU, and Cloudflare is an American company (covered by the EU–US Data Privacy Framework while it stands). The page must say so. Not found: whether D1's restore points also stay in the EU; ask Cloudflare. |
| How long | Deleted on request at once, from backups within 30 days. Unused accounts after 24 months. We hold no email address, so we cannot warn anyone; the browser's own copy stays. |
| Rights | See, download, correct and delete: buttons in the app, no request needed. Anything else by email, answered within one month. |
| Minimum age | In the Netherlands a parent must consent for children under 16 where consent is the basis (GDPR art. 8, UAVG art. 5). Simplest: accounts from 16, asked once, no date of birth stored; the app without an account stays open to all. The act was amended from 1 September 2026; whether article 5 changed was not found. **(adviser)** |
| Data leak | Report to the Autoriteit Persoonsgegevens within 72 hours if people are at risk. Add a page to `docs/ops/RUNBOOK.md`. |
| Paperwork | A short record of processing (art. 30). A full impact assessment looks unnecessary at this scale; write down why. **(adviser)** |
| Cookies | One strictly necessary session cookie, set at sign-in only: no banner, but named on the privacy page. |
| Visitor counter | Unchanged and never linked to an account. |

Sources: [GDPR art. 8](https://gdpr-text.com/nl/read/article-8/) ·
[amending act, Eerste Kamer 36.264](https://www.eerstekamer.nl/wetsvoorstel/36264_verzamelwet) ·
[Cloudflare and the GDPR](https://www.cloudflare.com/trust-hub/gdpr/) ·
[D1 data location](https://developers.cloudflare.com/d1/configuration/data-location/) ·
[GitHub OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)

**Persian-speaking learners.** Some live under sanctions. GitHub says it holds a US licence to serve developers in Iran
([trade controls](https://docs.github.com/en/site-policy/other-site-policies/github-and-trade-controls)). Check whether
the same holds for an account service run by a person in the Netherlands on Cloudflare **(adviser)**. Because access can
also fail for technical reasons, the backup file and the move link stay as good as they are now.

## 7. Order of work

| Step | What | Size | Can be undone |
|---|---|---|---|
| 1 | The three-way merge and its property tests, no server, no visible change | M | Yes |
| 2 | Worker, database, sign-in, sync, on a preview address with a test database | M | Yes |
| 3 | Settings panel, first-sync dialog, download and delete, the changed texts, e2e on two browsers | M | Yes |
| 4 | Monitoring, restore drill, leak page in the runbook, then open to a few testers | S | Yes |
| 5 | Open to all, without the invitation | S | Yes, by the switch |
| 6 | The invitation (design 09), once a month has passed quietly | S | Yes |

Phase 2 starts only if the numbers ask for it: for example, 200 accounts, or one in ten eligible learners signing up.
Before the launch, none of this changes anything: the storage format, routing and build stay as they are.

## 8. Texts that stop being true

Phase 1 changes promises made in many places. The new promise: *"Free. No account needed. Your progress stays in your
browser unless you choose to sync it."* "Nothing you type leaves your browser" stays true until notes get a screen and are synced.

- **Privacy page:** "No accounts", "never sent anywhere", the storage table, contact and rights.
- **Terms:** a section on accounts, ending the service, the age.
- **About, What's simulated, first-visit notice, Backup & restore, landing line.**
- **README, `STATUS.md`, `CLAUDE.md`** ("no backend"), `docs/ops/BCP.md` and `cloudflare-pages-setup.md` ("no Workers or
  Functions"), `TUTORIAL.md`.
- The content security policy stays own-origin; the display name's "never leaves the browser" changes in phase 2.

The headline "Free, no account" can stay as "no account needed".

## 9. What the owner decides

| # | Decision | Recommended |
|---|---|---|
| 1 | Do we want to hold personal data at all? | Yes, for phase 1 only, if after the launch learners ask for sync |
| 2 | Provider | A, Cloudflare Workers + D1, database in the EU |
| 3 | Is up to $5 a month acceptable above the free plan? | Yes, with an alert; or stay free and let sync pause for the day |
| 4 | Whose name stands as controller, a person or a business? | Ask an adviser together with §6 |
| 5 | Minimum age for an account | 16 |
| 6 | GitHub as the only sign-in at first? | Yes. A passkey as a second way later, for people without GitHub |
| 7 | The honesty line on public profiles | "Practice recorded in this learner's browser with Opsipelago. Not verified, not a certification." |
