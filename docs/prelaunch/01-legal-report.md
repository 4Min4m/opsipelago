# Phase 1 report — legal and content audit

> **Record, kept as written (phase 1, steps 107–113).** Written before the rename to Opsipelago (step 143); old names and
> addresses in it are history. Current facts (name Opsipelago since step 143, addresses, counts) are in [STATUS.md](../STATUS.md).

Brief §Phase 1. Each step adds its section; the decisions for the owner are collected at the end (checkpoint C2).

## Step 107 · Third-party inventory (2026-12-14)

**What I did**

- `scripts/licenses.mjs` (`npm run licenses`) writes [`THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md)
  from what is **actually shipped**, not from `package.json`:
  1. the browser bundle: a production Vite build in memory lists the `node_modules` files it contains
     (8 packages: react, react-dom, scheduler, zustand, @xterm/xterm, @xterm/addon-fit, marked, yaml);
  2. the self-hosted Python runtime in `public/pyodide`: each wheel's `METADATA` and licence files (18 Python
     packages), plus Pyodide's own parts (core, CPython 3.12.7, the Emscripten runtime 3.1.58, OpenBLAS 0.3.26);
  3. `scripts/third-party.json`: what a scanner cannot see (a runtime service, assets, copied text);
  4. all of `node_modules`, summarised by licence (116 build/test packages, never shipped).
- Full licence texts for everything shipped are at the end of the notices file. Where the shipped artifact carries
  no licence file (Pyodide core, CPython, Emscripten, OpenBLAS: the Pyodide release has none), the upstream text at
  the **exact tag** was fetched into `scripts/licenses/` (no retyping). The versions come from `pyodide-lock.json`.
- CI (`ci.yml`, test job) runs `node scripts/licenses.mjs --check`: it fails when the notices file is stale or
  anything shipped has a licence outside the allowed list (MIT, ISC, Apache-2.0, BSD-2/3, 0BSD, MPL-2.0, PSF-2.0,
  Unlicense, CC0, OFL-1.1, MIT-or-NCSA; Python: the matching trove classifiers, plus HPND for Pillow).
- Searched `src/` for fonts, images, sounds, icon sets and inline vector art: none from third parties (the inline SVGs
  are charts drawn from data); emoji are text drawn by the visitor's system font.

**Result: nothing copyleft, unlicensed or of unknown origin is shipped.**

| Group | Licences found |
|---|---|
| Web bundle (8) | MIT ×7, ISC ×1 |
| Python runtime (4 parts + 18 wheels) | BSD (most), MIT, PSF (CPython, matplotlib), MPL-2.0 (Pyodide, matplotlib-pyodide), HPND (Pillow), Apache-2.0/BSD (packaging) |
| Build/test tools (116, not shipped) | MIT 99, Apache-2.0 8, ISC 6, BSD-3-Clause, CC-BY-4.0 (caniuse-lite data), Unlicense |

The only GPL mention in any shipped licence file is MPL-2.0's own definition of "Secondary License". numpy and scipy
wheels bundle no GPL libraries (no libgfortran in the Pyodide build).

**Findings**

| # | Item | Finding | Proposal |
|---|---|---|---|
| F107-1 | GoatCounter `count.js` | EUPL-1.2 (copyleft). Loaded from GoatCounter's host, never bundled, so no obligation today | **Already decided (D5):** replace it with our own small sender in step 134; until then never self-host it. **Done in step 134:** `src/counter.ts` sends to the documented `/count` endpoint; no GoatCounter code is loaded. |
| F107-2 | Simulated Bitnami nginx chart (`src/sim/helm/repo.ts`) | The `Chart.yaml` the simulator shows for `helm show chart` reproduces the real chart's fields (description, maintainers, keywords, icon URL) | **Keep, attributed** (Apache-2.0 allows it; the notice and the licence text are in `THIRD_PARTY_NOTICES.md`). Alternative: rewrite the description in our own words |
| F107-3 | Tool output, help screens, error texts | Reproduced on purpose (fidelity rule); short functional strings written by hand | No action; the similarity check (109) covers lesson prose |
| F107-4 | Vendor look in the web UIs | Colour palettes and layouts that resemble AWS, Grafana, Argo CD and others are **trade dress**, not copied code: no CSS, icons or markup were taken from those products | Handled in step 108 (trademark and trade-dress scan) |

**Could not do / later**

- Fonts are not in the app yet: step 118 adds Archivo and Red Hat Mono (OFL) to `scripts/third-party.json` and the
  OFL text to the notices.
- The notices file is not yet linked from the site: the License/Sources pages (step 112) will link it.

## Step 108 · Trademark and trade-dress scan (2026-12-14)

**What I did**

- **Every simulated console is labelled now**, in one place: `src/config/consoles.ts` names each console by what it
  does, the product it simulates and that product's owner; `src/ui/SimulatedLabel.tsx` draws the title
  "<name> Console (simulated <product>)", the **SIMULATED** badge (Expedition token colours) and the footer
  "Simulation for learning. Not affiliated with <owner>." It covers the 7 web apps in the 🌐 Browser and the 4 views
  above the terminal; any other page in the browser (an nginx page, an error) says "Browser (simulated)".
  `consoles.test.ts` fails if a web app or view is registered without a label; `e2e/simulated.e2e.ts` checks the
  labels in Chromium (desktop + phone).

  | Console | Title | Not affiliated with |
  |---|---|---|
  | Prometheus UI | Metrics Console (simulated Prometheus) | the Prometheus project or the CNCF |
  | Grafana | Dashboards Console (simulated Grafana) | Grafana Labs |
  | AWS Console | Cloud Console (simulated AWS Management Console) | Amazon Web Services |
  | Argo CD | GitOps Console (simulated Argo CD) | the Argo project or the CNCF |
  | Headlamp | Cluster Explorer Console (simulated Headlamp) | the Headlamp project or the CNCF |
  | Vault | Secrets Console (simulated Vault) | HashiCorp |
  | GitHub-like forge | Code Hosting Console (simulated GitHub) | GitHub |
  | Views: Docker / Kubernetes / AWS / Chart | Containers / Cluster / Cloud Network / Chart Console (simulated …) | Docker, Inc. / the Kubernetes project or the CNCF / Amazon Web Services / the Prometheus project or the CNCF |

- **Removed marks that read as vendor logos or mascots** (no image or logo file was ever shipped; these were emoji
  and text):

  | Was | Where | Why | Now |
  |---|---|---|---|
  | 🐙 | Argo CD bookmark, sidebar, login, tree root; GitOps branches; sandbox preset; a lesson hint | Argo's mascot is an octopus | ⛵ |
  | "Let's get stuff deployed!" | Argo CD login | Argo CD's own login slogan | "Sign in to Argo CD" |
  | ☁️ **aws** | AWS Console top bar and sign-in | imitates AWS's lowercase wordmark | ☁️ Console / Cloud Console |
  | 🔥 | Prometheus bookmark, UI header, branch, sandbox text, a lesson hint | Prometheus's logo is a flame | 📈 (🔥 stays for streaks and incidents) |
  | ⬢ | Vault header and sign-in | echoes HashiCorp's hexagon mark | 🔐 |
  | ☸️ | Kubernetes branches, guide path, Kubernetes view | the Kubernetes helm-wheel logo | 🎛️ |
  | 🐳 | Docker branches, badge, Docker view | Docker's whale logo | 📦 |
  | 🦊 | GitLab CI branch | GitLab's fox logo | ⛓️ |
  | 🐒 | Chaos engineering branches | Netflix's Chaos Monkey mascot | 🎲 |
  | "Duolingo-style progression" | About page | the brief lists Duolingo among the marks to avoid | "game-style progression" |

- No certification badge, logo or image exists in the app (checked: no image files, no vendor SVGs; step 107).

**For the owner's review (trade dress, C2)** — these consoles still *look* like their products (colours, layout,
some UI wording). None uses the vendor's code, CSS, icons or fonts, but the brief wants each to look original:

| # | Console | What resembles the product |
|---|---|---|
| F108-1 | AWS Console (`apps/aws/`, `styles.css` `.aws`) | AWS's dark console palette (navy `#0f1b2a`, panels `#192534`, orange `#ff9900`), top bar with Services and Region menus, service page layouts and wording ("Sign in as IAM user", "Launch instance") |
| F108-2 | Grafana (`apps/grafana/`, `.graf`) | Grafana's dark palette (`#111217`, `#181b1f`, text `#ccccdc`, blue `#3d71d9`), the Inter font stack, side navigation, panel chrome, "Welcome to Grafana" |
| F108-3 | Argo CD (`apps/argocd/`, `.ac`) | Argo CD's navy sidebar (`#0f2733`), cyan buttons (`#0dadea`), app tiles and resource-tree layout, upper-case SIGN IN |
| F108-4 | Vault (`apps/vault/vault.css`) | Vault's black sidebar (`#0c0c0e`), blue `#1060ff`, secrets-engine page layouts |
| F108-5 | Headlamp (`apps/headlamp/headlamp.css`) | Headlamp's light Material-style look (greys, green `#2e7d32`), sidebar of resource kinds |
| F108-6 | Prometheus UI (`apps/Prometheus.tsx`) | Prometheus 3's query page layout (Table/Graph tabs, Alerts, Target health) on the app's own colours: low risk |
| — | Forge (GitHub-like) | already neutral since step 99 (own name, own colours, no GitHub marks): no action |

**Recommendation:** accept these until **step 127**, which restyles every console into the Expedition
"console panel" language (`design/handoff/components.md` §5: own palette, never mimics a vendor console; D10 light
theme), and records each in `design-gaps.md`. Until then the site is not public, and every console already carries
the SIMULATED badge, the "(simulated X)" title and the not-affiliated footer. Product names stay where they say
what is simulated (bookmarks, lesson text): nominative use.

**Kept on purpose:** 🐧 for Linux (Tux is a free mascot, not a trademark logo) and 🔦 for Headlamp (a generic lamp,
not Headlamp's logo). The trademark attribution list ("AWS … are trademarks of Amazon.com, Inc. …") comes with the
About page in step 112.

**Not done here:** the terminal's own SIMULATED badge (components.md §4) needs a terminal header, which the mission
screen redesign adds (step 125); until then the site footer says "all tools are simulated".

## Step 109 · Similarity check against official documentation (2026-12-14)

**What I did**

- `scripts/similarity-check.ts` (`npm run similarity`, `-- --fetch` to clone or refresh the sources, `-- --strict` to
  exit 1 on open findings) with the rules in `scripts/lib/similarity.ts` (unit-tested): both sides normalised
  (lower case; code blocks, inline code, URLs, HTML, front matter, Hugo shortcodes, RST literal blocks and
  directives, command flags and technical tokens removed), word 8-gram shingles; a passage is flagged at **12+
  consecutive shared words** with one source page, a lesson file at **> 15 % shingle overlap** with one page.
  Reviewed exceptions would go in `scripts/similarity-allow.json` (empty).
- **Ours:** 3147 prose passages from every YAML file in `src/content` (theory, Learn concepts/notes/cheat-sheets/
  mistakes, prompts, hints, explanations, quiz questions and options, capstones, exam simulators, guides) and the
  Markdown pages. Commands, solutions, starting states, validators, simulator output and URLs are never compared.
- **Sources (11 repositories, 5.4 million words, shallow sparse clones in `.cache/similarity`, not committed):**
  kubernetes/website, docker/docs, prometheus/docs, prometheus/prometheus, argoproj/argo-cd,
  ansible/ansible-documentation, helm/helm-www, grafana/grafana, grafana/loki, hashicorp/web-unified-docs (newest
  Terraform, Vault and Packer docs: the Terraform repository no longer holds its website docs) and git/git.
  Commits are in the report.
- **Positive control:** a paragraph copied from the Kubernetes Pods page, planted in a temporary content file, was
  flagged (16-word run, 60 % overlap, correct source page); the file was then removed.
- `.github/workflows/similarity.yml`: weekly and on demand, `continue-on-error`, uploads the report as an artifact.

**Result: nothing flagged.** No passage shares 12 consecutive words with any source page, and no lesson comes near
15 % overlap. The closest six passages share 8 words, all generic phrases ("containers on the default bridge network
can only", "copy files from the build context into the", "destroy the old object and create a new"). Report:
[`similarity-report.md`](similarity-report.md).

**So:** no rewrites are needed (the planned 109b has nothing to do), and no content was adapted from a CC BY
source, so the Sources page (112) needs no attribution entries for lesson text — it will list the documentation
the lessons link to as Further reading.

**Could not compare:** AWS documentation (its guides have no public source repository any more), PostgreSQL,
Kafka, Istio and cert-manager docs, and older versions of the Vault/Terraform docs. If you want any of these added,
each is one entry in `SOURCES` (the repository must be on GitHub).

## Step 110 · Exam content

**Wording sweep.** Searched all exam text (the three simulator YAML files, the practice exam definitions, the exam
screens, badges) for *official*, *real exam*, *certified* and *guaranteed*. Changes:

| Where | Before | After |
|---|---|---|
| Badge | "Certified (sort of)" | "Exam-ready (practice)" (badge id `certified` kept, so earned badges survive) |
| Terraform practice exam | "the real exam also has multiple-choice questions" | "the certification exam also has…" |
| Exam list | "The closest thing to the real exam" | "The closest thing to sitting a timed certification exam" |
| Practice exam screen | "as in the real exams" | "as in the certification exams" |
| Simulator intros | "unofficial practice sitting" | "exam-style practice sitting" |
| DevOps "Start here" | "the CKA simulator" | "the Kubernetes administrator exam simulator" |

The full certification names ("Certified Kubernetes Administrator") stay in the simulator intros as proper names;
the test allows exactly those three. Lesson text that says *guaranteed* in a technical sense (Kafka ordering,
Kubernetes QoS class `Guaranteed`, GitLab artifacts) is not exam text and was left alone.

**Notice.** Every practice exam and exam simulator now opens with the brief's text word for word ("Exam-style
practice written for DevQuest. These are not real exam questions, and DevQuest is not affiliated with the
certification owner."), then "Modelled on CKA. CKA is a trademark of The Linux Foundation, used here only to say
what the practice is modelled on." Owners: The Linux Foundation (LFCS, CKA, CKAD, CKS), HashiCorp (Terraform),
Amazon (AWS). The exam list's disclaimer names all three.

**Titles (D8).** No title names a certification already: practice exams are "Kubernetes administrator",
"Terraform practitioner"…, simulators "Kubernetes administrator — exam simulator". The certification appears
only in "Modelled on …" lines with the trademark line. The design's "Cluster Admin" style wording is left to the
restyle (step 127).

**Test.** `src/game/examWording.test.ts` fails on a banned phrase in exam text, on a certification acronym in an
exam title, on a badge that promises anything, on a changed notice, and on an exam without a trademark owner.

**No owner decision needed.**

## Step 112 · Legal pages

Five pages, linked from the footer on every overview page: **About & disclaimers** (the brief's text with the
name filled from config, how it works, practice exams, a trademark list covering every product a simulated
console imitates, and the author's introduction as "Who made it"), **Privacy**, **Terms of use**, **Sources**
(where the content comes from, the one copied text, the generated "Versions this content follows" table) and
**License**. The licences of everything shipped now go out with the site as `third-party-notices.txt`.

**Privacy says only what is true today**, and tests keep it so: the storage names come from
`src/config/storage.ts` (a test fails if anything stores data under another name), the counted events from
`EVENTS` in `src/counter.ts`, the counter hosts from config. What GoatCounter keeps is taken from its own
documentation (privacy policy, sessions and GDPR pages in github.com/arp242/goatcounter, `tpl/help/`, dated
8 June 2025): aggregate counts only, no IP addresses, no full User-Agent, no cookies or local storage, a random
session ID kept in memory for up to 8 hours, nothing shared with third parties. What the browser sends is taken
from `count.js` itself (path, title, referrer, screen width, bot flag, query string, a cache-busting number). It
also names the host (Netlify) and says text uses system fonts. Steps 113, 115, 118 and 134 must update the pages
(noted in the plan).

**Correction to F107-1:** `count.js` declares itself ISC-licensed in its header; the GoatCounter server is
EUPL-1.2. `scripts/third-party.json` and the notices are updated. D5 (own sender) is unchanged.

**Things worth a look (no decision needed):**
- The About text keeps the brief's sentence "all content was reviewed by the author". The previous About page
  said the explanations were "not all reviewed yet". The brief's wording is used as instructed; make sure it is
  true at launch.
- The old About page claimed "about 1,700 tests"; that number was out of date and is gone (no invented numbers).
- The author text said "nothing is sent anywhere"; it now says "nothing you type is sent anywhere", since the
  visitor counter does send page visits.
- The terms are a plain-language "as is, no warranty, educational use" page, not legal advice.

## Step 113 · License switch

- **Tag:** `last-mit-release` points at `2fca69b` (step 112, the last commit under MIT). It was created here but
  the session's git proxy only lets this session push its branch, so the tag push was refused. **Owner:** run
  `git fetch origin claude/practical-ritchie-bom7vx` and then `git tag -a last-mit-release 2fca69b -m "Last MIT release"`
  and `git push origin last-mit-release` (or push the tag from this branch's clone).
- **`LICENSE`:** the official `FSL-1.1-MIT.template.md` from github.com/getsentry/fsl.software (commit
  `85f3fc7`, 2026-05-29), with `${year}` = 2026 and `${licensor name}` = Amin Amini; no other change. A test
  checks the header, the filled notice and that no placeholder is left.
- **`LICENSE-CONTENT.md`:** CC BY-NC-SA 4.0 for `src/content/` only (lessons, guides, exam texts and the site
  pages). The plan asked whether `design/` artwork and the docs prose count as content: **recommended and done:
  no**, they go with the code under FSL (the design folder holds tokens and HTML/CSS, and the docs describe the
  code). Say if you want either under CC BY-NC-SA instead; it is a one-line change.
- **Everywhere else:** `package.json` `"license": "SEE LICENSE IN LICENSE"`; README "source-available" + the
  `last-mit-release` note; the footer says "source-available"; the License page explains both licences. No text
  calls DevQuest "open source" (a test checks the README, the licence files and every page).

## C2 answers (2026-12-14)

The owner accepted every recommendation: F107-2 keep the Bitnami chart text with attribution; F108-1…6 accept the
vendor-like console looks until the restyle (step 127); the accuracy doubts as recommended in
[accuracy-review.md](accuracy-review.md) (B and C fixed in step 111b).

## Decisions for the owner (C2)

- F107-2: keep the Bitnami chart text with attribution (recommended), or rewrite it?
- F108-1…6: accept the vendor-like look of the consoles until the step 127 restyle (recommended)?
