# GitHub repository settings (by hand, at launch)

Step 139 prepared the repository files; step 145 checked them once the repository went public (December 2026). These
settings live on GitHub and only the owner can change them: the rename (§0), then the checklist (§2), before launch.

## 0. Rename the repository to `opsipelago` (step 143)

The code already points at `https://github.com/4Min4m/opsipelago` (`REPO_URL` in `src/config/site.ts`): the
README, "Report a mistake", "Suggest a lesson", the About page and the footer. In this order:

1. **Merge** the branch with the rename into `main`. Both hosts rebuild. Until step 2, the new issue and source links
   show GitHub's 404 page, so do step 2 right after.
2. **Rename:** GitHub → the repository → **Settings → General → Repository name** → `opsipelago` → **Rename**.
3. **Clones: nothing to do if you work only in the GitHub web UI** (no machine, no Codespace): there is no clone to
   update. GitHub forwards the old address, so an old clone or an open Claude session keeps pushing and pulling.
   Only if you later make a clone on a machine or in a Codespace from before the rename, run there
   `git remote set-url origin https://github.com/4Min4m/opsipelago.git` (`git remote -v` shows the result).
   A new Codespace or Claude session made after the rename already uses the new name.
4. **Deploys still trigger:** in the web UI, open `docs/HISTORY.md` on `main`, click the pencil (*Edit this file*),
   change one line (for example a date in "Changes"), and *Commit changes* directly to `main`; or use each dashboard's
   "retry deploy", then check that a new deploy appears in Cloudflare Pages
   (project → Deployments) and Netlify (site → Deploys). If one does not, reconnect the repository in that
   dashboard: Cloudflare Pages → Settings → Builds → Git repository; Netlify → Site configuration → Build & deploy →
   Link repository.
5. **Old address redirects:** open `https://github.com/4Min4m/DevQuest`; GitHub should forward you to
   `https://github.com/4Min4m/opsipelago`. Never create a new repository called `DevQuest` in your account: that
   would end the redirect.

What else the rename touches:

- **Nothing in the workflows** names the repository; `mirror.yml` reads `CODEBERG_REPO`, and the monitor reads
  `.env` and `vars.MIRROR_URL`. Variables and secrets stay with the repository.
- **Claude Code sessions** are tied to the repository name: after the rename, start a new session with
  `4Min4m/opsipelago` attached.
- **Links already shared** to the old repository (issues, files) keep working through GitHub's redirect.

## 1. The repository is public; the app knows it

Done (December 2026): the repository is public and `REPO_PUBLIC = true` in `src/config/site.ts`, so the About page
shows the source and licence links, and "Report a mistake" / "Suggest a lesson" open the GitHub issue forms (the
email stays as the fallback, under "Email instead").

## 2. Checklist for a public repository

Seen through the GitHub API on 16 December 2026: the repository is public, the issue forms are on `main`, there are
no tags, `main` has no protection, Discussions are off, the Wiki is on, and the description and topics are empty.
The labels `content` and `lesson-request` don't exist yet. Security settings can't be read with this session's token:
check them on the page.

Tick each one on GitHub (the repository → **Settings**):

- [ ] **Private vulnerability reporting:** *Security → Code security* (*Advanced Security* on newer pages) →
      *Private vulnerability reporting* → **Enable**. `SECURITY.md` sends reporters there.
- [ ] **Dependabot alerts** → **Enable**, and **Dependabot security updates** → **Enable** (same page). They open
      pull requests for vulnerable dependencies; CI runs on them like on any pull request.
- [ ] **Secret scanning** and **Push protection** → **Enable** (same page; free for public repositories). Mission
      secrets are assembled from placeholders (`FAKE_SECRETS` in `src/content/index.ts`), so they don't trigger it.
      A full-history gitleaks scan on 16 December 2026 found only lab values (step 145, `docs/prelaunch/PLAN.md`).
- [ ] **Actions → General → Workflow permissions:** **Read repository contents and packages permissions**, and leave
      "Allow GitHub Actions to create and approve pull requests" unticked. Every workflow already asks for what it
      needs (`permissions:`), so nothing breaks.
- [ ] **Actions → General → Fork pull request workflows from outside collaborators:** **Require approval for
      first-time contributors** (or "for all outside collaborators"). A stranger's first pull request then waits for
      your click before CI runs. CI uses `pull_request`, never `pull_request_target`, so fork runs get no secrets
      and a read-only token in any case.
- [ ] **Branch protection for `main`** (*Rules → Rulesets → New branch ruleset*): **Enforcement status: Active** (a
      new ruleset starts *Disabled*), target branches **Include default branch** (not *All branches*: that would also
      stop you deleting finished branches, Dependabot's included), **Restrict deletions** and **Block force pushes**. Recommended without "Require status checks": `ci.yml` skips
      documentation-only changes, so a required check would never report on such a pull request and it could not be
      merged. CI still shows on every pull request that changes code.
- [ ] **Topics** (the ⚙ next to "About"): `devops`, `learning`, `education`, `linux`, `docker`, `kubernetes`,
      `terraform`, `aws`, `sre`, `platform-engineering`, `gitops`, `ci-cd`, `observability`, `simulator`,
      `terminal`, `gamification`, `typescript`, `react`, `browser`, `hands-on-labs`.
- [ ] **Description** (same place): "Learn DevOps and more by doing, in a simulated terminal. Free, no account, runs in your browser." (the tagline, `APP_TAGLINE`). **Website:**
      `https://opsipelago.pages.dev`.
      The weekly drift check (`docs/ops/monitoring.md` §3) opens an issue when the topics, description or website
      differ from these.
- [ ] **Social preview:** *General → Social preview → Edit → Upload an image* → `.github/social-preview.png`
      (1280×640, made by `npm run og`; it already shows the name Opsipelago and `opsipelago.pages.dev`).
- [ ] **Labels** for the issue forms: create `content` and `lesson-request` (`bug` exists; the monitor creates
      `outage` itself), on *Issues → Labels → New label* or with the GitHub CLI:

      ```bash
      gh api repos/4Min4m/opsipelago/labels -f name=content -f color=0e8a16 -f description="A mistake in a lesson, mission, hint, quiz or simulated tool"
      ```

      ```bash
      gh api repos/4Min4m/opsipelago/labels -f name=lesson-request -f color=1d76db -f description="A lesson, tool or topic someone wants to practise"
      ```

- [ ] **Features:** keep **Issues** on; turn **Wiki** off (the docs live in `docs/`). **Discussions: on**
      (step 200, for "Ask the community"): *Settings → General → Features → Discussions → Set up discussions*. GitHub
      proposes a welcome post: publish it or write your own. Then on the *Discussions* tab, the pencil next to
      *Categories*: keep **Q&A**, **Ideas** and **Show and tell** (and *Announcements*, only you can post there), delete
      *General* and *Polls*. The app shows its "Ask the community" links once `COMMUNITY_OPEN` in `src/config/site.ts` is
      `true`, set after Discussions are on so the link never opens an error page.
- [ ] **Release** and **Packages** in the About box: leave them; harmless.
- [ ] **Variables** (*Secrets and variables → Actions → Variables*): `MIRROR_URL` = `https://opsipelago.netlify.app`
      (`cloudflare-pages-setup.md`).

Then test one report from the live site: open a lesson, *Report a mistake* → *Open a GitHub issue*; GitHub shows the
Content mistake form with the lesson, step and app version filled in. *Email instead* opens your mail app with the
same details. Close the test issue.
