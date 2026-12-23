import { describe, expect, it } from 'vitest';
import '../../game/packs/all';
import { buildInitialState } from '../../game/initialState';
import type { InitialStateSpec } from '../../game/types';
import { createShell } from '../index';

const SHOP = 'https://github.com/acme/shop.git';
const CI = `name: CI
on:
  pull_request:
    branches: [main]
  push:
    branches: [main]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - run: grep -q ok status.txt
      - run: echo "head=$GITHUB_HEAD_REF base=$GITHUB_BASE_REF ref=$GITHUB_REF"
  lint:
    runs-on: ubuntu-latest
    steps:
      - run: echo lint
`;

function world(extra: InitialStateSpec = {}, files: Record<string, string> = {}) {
  const state = buildInitialState({
    gitHosted: [{ url: SHOP, files: { 'status.txt': 'ok\n', 'README.md': '# shop\n', '.github/workflows/ci.yml': CI, ...files } }],
    setup: [`git clone -q ${SHOP}`],
    cwd: '/home/student/shop',
    ...extra,
  });
  const sh = createShell(state);
  const run = (line: string) => {
    const r = sh.run(line);
    return { out: r.output.filter((o) => o.stream === 'stdout').map((o) => o.text).join(''), err: r.output.filter((o) => o.stream === 'stderr').map((o) => o.text).join(''), code: r.exitCode };
  };
  const ok = (line: string) => {
    const r = run(line);
    if (r.code !== 0) throw new Error(`${line}\n${r.err}`);
    return r;
  };
  /** A branch with one commit, pushed. */
  const branch = (name: string, file: string, text: string, msg = `Change ${file}`) => ok(`git checkout -qb ${name} main && printf '${text}' > ${file} && git add -A && git commit -qm "${msg}" && git push -q -u origin ${name}`);
  const repo = () => state.forge!.repos[SHOP];
  const remote = () => state.git!.remotes[SHOP];
  return { state, run, ok, branch, repo, remote };
}

describe('pushing a new branch', () => {
  it('prints where to open a pull request (GitHub) but not for the default branch', () => {
    const w = world();
    const r = w.run('git checkout -qb feature && git push -u origin feature');
    expect(r.err).toContain("remote: Create a pull request for 'feature' on GitHub by visiting:\nremote:      https://github.com/acme/shop/pull/new/feature\nremote: \nTo https://github.com/acme/shop.git");
    w.ok('echo x >> README.md && git commit -qam x && git checkout -q main && git merge -q feature');
    expect(w.run('git push origin main').err).not.toContain('Create a pull request');
  });
});

describe('gh pr create', () => {
  it('opens a pull request and starts its pull_request checks on the head commit', () => {
    const w = world();
    w.branch('fix-status', 'README.md', '# shop!\\n', 'Tidy the readme\n\nLonger description.');
    const r = w.run('gh pr create --fill');
    expect(r.code).toBe(0);
    expect(r.err).toBe('\nCreating pull request for fix-status into main in acme/shop\n\n');
    expect(r.out).toBe('https://github.com/acme/shop/pull/1\n');
    const pr = w.repo().pulls![0];
    expect(pr).toMatchObject({ number: 1, title: 'Tidy the readme', body: 'Longer description.', head: 'fix-status', base: 'main', author: 'student', state: 'open' });
    const runs = w.repo().runs.filter((x) => x.event === 'pull_request');
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ branch: 'fix-status', sha: pr.headSha, pr: { number: 1, base: 'main', head: 'fix-status' } });
    w.ok('sleep 120');
    expect(w.ok('gh run view ' + runs[0].id + ' --log').out).toContain('head=fix-status base=main ref=refs/pull/1/merge');
  });

  it('fails like gh: not pushed, no title, nothing to merge, already open', () => {
    const w = world();
    w.ok('git checkout -qb local-only');
    expect(w.run('gh pr create -t x -b y')).toMatchObject({ code: 1, err: 'aborted: you must first push the current branch to a remote, or use the --head flag\n' });
    w.ok('git push -q -u origin local-only');
    expect(w.run('gh pr create -t x -b y').err).toBe('pull request create failed: GraphQL: No commits between main and local-only (createPullRequest)\n');
    w.branch('feat', 'a.txt', 'a\\n');
    expect(w.run('gh pr create -t only-title').err).toBe('must provide `--title` and `--body` (or `--fill` or `fill-first` or `--fillverbose`) when not running interactively\n');
    expect(w.run('gh pr create -t T -b B -B nope').err).toBe('pull request create failed: GraphQL: Base ref must be a branch (createPullRequest)\n');
    expect(w.run('gh pr create -t T -b B -r student').err).toContain('Review cannot be requested from pull request author');
    w.ok('gh pr create -t T -b B');
    expect(w.run('gh pr create -t T -b B')).toMatchObject({ code: 1, err: 'a pull request for branch "feat" into branch "main" already exists:\nhttps://github.com/acme/shop/pull/1\n' });
  });

  it('--fill with several commits uses the branch name and lists the commits', () => {
    const w = world();
    w.branch('add-cart_page', 'a.txt', 'a\\n', 'Add a');
    w.ok('echo b > b.txt && git add b.txt && git commit -qm "Add b" && git push -q');
    w.ok('gh pr create --fill --draft -l ui -r alex-dev');
    expect(w.repo().pulls![0]).toMatchObject({ title: 'add cart page', body: '- Add a\n- Add b', draft: true, labels: ['ui'], requestedReviewers: ['alex-dev'] });
  });
});

describe('gh pr list / view / status / diff', () => {
  it('lists, shows and diffs pull requests', () => {
    const w = world();
    w.branch('one', 'a.txt', 'a\\n', 'Add a');
    w.ok('gh pr create -t "Add a" -b "Adds **a**." -l docs');
    w.branch('two', 'README.md', '# Shop\\n', 'Capitalise');
    w.ok('gh pr create -t Capitalise -b ""');
    const list = w.ok('gh pr list').out;
    expect(list).toBe('\nShowing 2 of 2 open pull requests in acme/shop\n\nID  TITLE       BRANCH  CREATED AT\n#2  Capitalise  two     less than a minute ago\n#1  Add a       one     less than a minute ago\n');
    expect(w.ok('gh pr list | cat').out).toMatch(/^2\tCapitalise\ttwo\tOPEN\t\d{4}-.*Z\n1\tAdd a\tone\tOPEN\t/);
    expect(w.ok('gh pr list -l docs').out).toContain('Showing 1 of 1 open pull request in acme/shop that match your search');
    expect(w.run('gh pr list -s merged')).toMatchObject({ code: 0, out: '', err: 'no merged pull requests in acme/shop\n' });
    expect(w.run('gh pr list -s bogus').err).toContain('valid values are {open|closed|merged|all}');
    w.ok('sleep 60');
    const view = w.ok('gh pr view 1').out;
    expect(view).toContain('Add a acme/shop#1\nOpen • student wants to merge 1 commit into main from one • about 1 minute ago\n+1 -0 • ✓ Checks passing\nLabels: docs\n\n  Adds **a**.\n\nView this pull request on GitHub: https://github.com/acme/shop/pull/1\n');
    expect(w.ok('gh pr view').out).toContain('Capitalise acme/shop#2'); // the current branch
    expect(w.ok('gh pr view 2').out).toContain('  No description provided');
    expect(w.ok('gh pr view one --json number,title,state,headRefName,isDraft').out).toBe(JSON.stringify({ number: 1, title: 'Add a', state: 'OPEN', headRefName: 'one', isDraft: false }, null, 2) + '\n');
    expect(w.ok("gh pr list --json number --jq '.[].number'").out).toBe('2\n1\n');
    expect(w.run('gh pr view 1 --json nope').err).toMatch(/^Unknown JSON field: "nope"\nAvailable fields:\n {2}additions\n/);
    expect(w.ok('gh pr diff 2').out).toBe('diff --git a/README.md b/README.md\nindex 4f2b2a1..d6b8b8a 100644\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-# shop\n+# Shop\n'.replace(/index \w+\.\.\w+/, w.ok('gh pr diff 2').out.match(/index \w+\.\.\w+/)![0]));
    expect(w.ok('gh pr diff 1 --name-only').out).toBe('a.txt\n');
    expect(w.ok('gh pr status').out).toContain('Current branch\n  #2  Capitalise [two]\n  ✓ Checks passing\n\nCreated by you\n  #1  Add a [one]');
    expect(w.run('gh pr view 9')).toMatchObject({ code: 1, err: 'GraphQL: Could not resolve to a PullRequest with the number of 9. (repository.pullRequest)\n' });
    w.ok('git checkout -q main');
    expect(w.run('gh pr view').err).toBe('no pull requests found for branch "main"\n');
    expect(w.run('gh pr view -R acme/shop').err).toBe('argument required when using the --repo flag\n');
    expect(w.ok('gh pr view https://github.com/acme/shop/pull/2 -R acme/shop').out).toContain('Capitalise');
  });
});

describe('gh pr checks', () => {
  it('reports pending (8), failing (1) and passing (0) like gh, and --watch waits', () => {
    const w = world();
    w.branch('broken', 'status.txt', 'bad\\n');
    w.ok('gh pr create --fill');
    const pending = w.run('gh pr checks');
    expect(pending.code).toBe(8);
    expect(pending.out).toMatch(/^Some checks are still pending\n0 cancelled, 0 failing, 0 successful, 0 skipped, and 2 pending checks\n\n {3}NAME/);
    const done = w.run('gh pr checks --watch');
    expect(done.code).toBe(1);
    expect(done.err).toBe('');
    expect(done.out).toMatch(/^Refreshing checks status every 10 seconds\. Press Ctrl\+C to quit\.\n\n/);
    expect(done.out).toContain('Some checks were not successful\n0 cancelled, 1 failing, 1 successful, 0 skipped, and 0 pending checks');
    expect(done.out).toMatch(/\nX  CI\/test \(pull_request\)\s+\d+s\s+https:\/\/github\.com\/acme\/shop\/actions\/runs\/\d+\/job\/\d+\n✓  CI\/lint \(pull_request\)/);
    expect(w.run('gh pr checks | cat').out).toMatch(/^CI\/test \(pull_request\)\tfail\t\d+s\thttps:/);
    w.ok('printf "ok\\n" > status.txt && git commit -qam fix && git push -q');
    expect(w.run('gh pr checks --watch').code).toBe(0);
    expect(w.run('gh pr checks --required').err).toBe("no required checks reported on the 'broken' branch\n");
  });

  it('gh run list / view --json and --jq, with gh\'s field names', () => {
    const w = world();
    w.branch('broken', 'status.txt', 'bad\\n');
    w.ok('gh pr create --fill && gh pr checks --watch || true');
    const runs = JSON.parse(w.ok('gh run list --json databaseId,event,headBranch,conclusion,workflowName').out);
    expect(runs[0]).toEqual({ databaseId: expect.any(Number), event: 'pull_request', headBranch: 'broken', conclusion: 'failure', workflowName: 'CI' });
    expect(w.ok('gh run list -L 1 --json databaseId -q ".[0].databaseId"').out).toBe(`${runs[0].databaseId}\n`);
    expect(w.ok(`gh run view ${runs[0].databaseId} --json status,url --jq .url`).out).toBe(`https://github.com/acme/shop/actions/runs/${runs[0].databaseId}\n`);
    expect(w.ok('curl -s -H "Authorization: token $(gh auth token)" https://api.github.com/repos/acme/shop/pulls/1 | jq -r .head.ref').out).toBe('broken\n');
    const bad = w.run('gh run list --json nope');
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/^Unknown JSON field: "nope"\nAvailable fields:\n  attempt\n/);
  });

  it('says when a branch has no checks', () => {
    const w = world({}, { '.github/workflows/ci.yml': CI.replace('pull_request:\n    branches: [main]\n  ', '') });
    w.branch('quiet', 'a.txt', 'a\\n');
    w.ok('gh pr create --fill');
    expect(w.run('gh pr checks')).toMatchObject({ code: 1, err: "no checks reported on the 'quiet' branch\n" });
  });

  it('runs only for the activity types and base branches a workflow asks for', () => {
    const wf = CI.replace('pull_request:\n    branches: [main]', 'pull_request:\n    types: [opened]\n    paths: ["src/**"]');
    const w = world({}, { '.github/workflows/ci.yml': wf });
    w.branch('docs', 'README.md', 'x\\n');
    w.ok('gh pr create --fill');
    expect(w.repo().runs.filter((r) => r.event === 'pull_request')).toHaveLength(0);
    w.ok('mkdir -p src && echo 1 > src/a.js && git add -A && git commit -qm src && git push -q');
    // synchronize is not in types: [opened]
    expect(w.repo().runs.filter((r) => r.event === 'pull_request')).toHaveLength(0);
    w.ok('git checkout -qb code main && mkdir -p src && echo 2 > src/b.js && git add -A && git commit -qm code && git push -q -u origin code && gh pr create --fill');
    expect(w.repo().runs.filter((r) => r.event === 'pull_request')).toHaveLength(1);
  });
});

describe('branch protection', () => {
  const rules = (r: object) => ({ branchProtection: { [SHOP]: { main: r } } });

  it('rejects direct pushes and deleting the branch', () => {
    const w = world(rules({ requiredApprovals: 1 }));
    w.ok('echo x >> README.md && git commit -qam direct');
    const r = w.run('git push');
    expect(r.code).toBe(1);
    expect(r.err).toBe(
      'remote: error: GH006: Protected branch update failed for refs/heads/main.\nremote: error: Changes must be made through a pull request.\nTo https://github.com/acme/shop.git\n ! [remote rejected] main -> main (protected branch hook declined)\nerror: failed to push some refs to \'https://github.com/acme/shop.git\'\n',
    );
    expect(w.run('git push origin --delete main').err).toContain('remote: error: Cannot delete this protected branch\n');
  });

  it('without a pull request rule, a push still needs its required checks', () => {
    const w = world(rules({ requirePullRequest: false, requiredChecks: ['test'] }));
    w.ok('echo x >> README.md && git commit -qam direct');
    expect(w.run('git push').err).toContain('remote: error: Required status check "test" is expected.\n');
  });

  it('blocks the merge until the required check passes and a reviewer approves', () => {
    const w = world(rules({ requiredChecks: ['test'], requiredApprovals: 1 }));
    w.branch('feature', 'status.txt', 'bad\\n');
    w.ok('gh pr create --fill && gh pr checks --watch || true');
    const r = w.run('gh pr merge --merge');
    expect(r.code).toBe(1);
    expect(r.err).toBe(
      'X Pull request acme/shop#1 is not mergeable: the base branch policy prohibits the merge.\nTo have the pull request merged after all the requirements have been met, add the `--auto` flag.\nTo use administrator privileges to immediately merge the pull request, add the `--admin` flag.\nopsipelago: At least 1 approving review is required by reviewers with write access.\nopsipelago: Required status check "test" has failed.\n',
    );
    expect(w.run('gh pr review --approve').err).toBe('failed to create review: GraphQL: Review Can not approve your own pull request (addPullRequestReview)\n');
    // A teammate approves; the check still fails.
    w.state.forge!.repos[SHOP].pulls![0].reviews.push({ id: 1, user: 'alex-dev', state: 'APPROVED', body: '', sha: w.repo().pulls![0].headSha, at: w.state.clock });
    expect(w.run('gh pr merge --merge').err).not.toContain('approving review');
    w.ok('printf "ok\\n" > status.txt && git commit -qam fix && git push -q && gh pr checks --watch');
    expect(w.ok('gh pr merge --merge').err).toBe('✓ Merged pull request acme/shop#1 (Change status.txt)\n');
    expect(w.ok('gh pr view 1').out).toContain('Merged • student wants to merge 2 commits into main from feature');
  });

  it('--admin bypasses the rule unless it applies to administrators', () => {
    const w = world(rules({ requiredApprovals: 2 }));
    w.branch('hotfix', 'a.txt', 'a\\n');
    w.ok('gh pr create --fill');
    expect(w.ok('gh pr merge -s --admin').err).toContain('✓ Squashed and merged pull request acme/shop#1');
    const v = world(rules({ requiredApprovals: 2, enforceAdmins: true }));
    v.branch('hotfix', 'a.txt', 'a\\n');
    v.ok('gh pr create --fill');
    const r = v.run('gh pr merge -s --admin');
    expect(r.code).toBe(1);
    expect(r.err).not.toContain('--admin');
  });

  it('a new push dismisses stale approvals, and changes requested block', () => {
    const w = world({
      ...rules({ requiredApprovals: 1, dismissStaleReviews: true }),
      gitHosted: [{ url: SHOP, files: { 'status.txt': 'ok\n', '.github/workflows/ci.yml': CI }, branches: [{ name: 'alex/feature', files: { 'feature.txt': 'v1\n' }, message: 'Add the feature', author: 'alex-dev' }] }],
      pullRequests: { [SHOP]: [{ title: 'Add the feature', head: 'alex/feature', author: 'alex-dev' }] },
    });
    expect(w.ok('gh pr review 1 --approve').err).toBe('✓ Approved pull request acme/shop#1\n');
    expect(w.repo().pulls![0].reviews[0]).toMatchObject({ user: 'student', state: 'APPROVED' });
    w.ok('git fetch -q && git checkout -q alex/feature && echo v2 > feature.txt && git commit -qam v2 && git push -q');
    expect(w.repo().pulls![0].reviews[0].state).toBe('DISMISSED');
    expect(w.run('gh pr merge 1 -m').err).toContain('the base branch policy prohibits the merge');
    expect(w.run('gh pr review 1 -r').err).toBe('body cannot be blank for request-changes review\n');
    expect(w.ok('gh pr review 1 -r -b "Please add tests"').err).toBe('+ Requested changes to pull request acme/shop#1\n');
    expect(w.run('gh pr merge 1 -m').err).toContain('opsipelago: Changes requested');
    expect(w.ok('gh pr review 1 -a').err).toBe('✓ Approved pull request acme/shop#1\n');
    expect(w.ok('gh pr merge 1 -m').code).toBe(0);
    expect(w.run('gh pr review 1 --approve --comment').err).toBe('need exactly one of --approve, --request-changes, or --comment\n');
  });

  it('strict: the head branch must be up to date with the base', () => {
    const w = world(rules({ strict: true, requirePullRequest: true }));
    w.branch('a', 'a.txt', 'a\\n');
    w.ok('gh pr create --fill');
    w.branch('b', 'b.txt', 'b\\n');
    w.ok('gh pr create --fill && gh pr merge b -m');
    const r = w.run('gh pr merge a -m');
    expect(r.err).toContain('X Pull request acme/shop#1 is not mergeable: the head branch is not up to date with the base branch.');
    w.ok('git checkout -q a && git pull -q --no-rebase origin main && git push -q');
    expect(w.ok('gh pr merge a -m').code).toBe(0);
  });
});

describe('gh pr merge', () => {
  it('needs a method; --merge writes a merge commit GitHub-style', () => {
    const w = world();
    w.branch('feature', 'a.txt', 'a\\n', 'Add a');
    w.ok('gh pr create -t "Add the a file" -b ""');
    expect(w.run('gh pr merge').err).toBe('--merge, --rebase, or --squash required when not running interactively\n');
    expect(w.run('gh pr merge -m -s').err).toBe('only one of --merge, --rebase, or --squash can be enabled\n');
    expect(w.ok('gh pr merge -m').err).toBe('✓ Merged pull request acme/shop#1 (Add the a file)\n');
    const tip = w.remote().heads.main;
    const c = w.remote().objects.commits[tip];
    expect(c.parents).toHaveLength(2);
    expect(c.message).toBe('Merge pull request #1 from acme/feature\n\nAdd the a file\n');
    expect(c.committer.name).toBe('GitHub');
    expect(w.run('gh pr merge 1 -m').err).toBe('X Pull request acme/shop#1 (Add the a file) was already merged\n');
    // The merge to main is a push: main's push workflow runs.
    expect(w.repo().runs.some((r) => r.event === 'push' && r.sha === tip)).toBe(true);
  });

  it('--squash makes one commit, --rebase replays the commits', () => {
    const w = world();
    w.branch('sq', 'a.txt', 'a\\n', 'Add a');
    w.ok('echo b > b.txt && git add b.txt && git commit -qm "Add b" && git push -q && gh pr create -t "Two files" -b x');
    w.ok('gh pr merge -s -d');
    let c = w.remote().objects.commits[w.remote().heads.main];
    expect(c.parents).toHaveLength(1);
    expect(c.message).toBe('Two files (#1)\n\n* Add a\n\n* Add b\n');
    expect(w.remote().heads.sq).toBeUndefined();
    w.branch('rb', 'c.txt', 'c\\n', 'Add c');
    w.ok('echo d > d.txt && git add d.txt && git commit -qm "Add d" && git push -q && gh pr create --fill');
    expect(w.ok('gh pr merge -r').err).toBe('✓ Rebased and merged pull request acme/shop#2 (rb)\n');
    c = w.remote().objects.commits[w.remote().heads.main];
    expect(c.message).toBe('Add d\n');
    expect(w.remote().objects.commits[c.parents[0]].message).toBe('Add c\n');
  });

  it('refuses a pull request with conflicts', () => {
    const w = world();
    w.branch('left', 'README.md', 'left\\n');
    w.branch('right', 'README.md', 'right\\n');
    w.ok('gh pr create --fill -H left && gh pr create --fill -H right');
    w.ok('gh pr merge 1 -m');
    expect(w.run('gh pr merge 2 -m')).toMatchObject({ code: 1, err: 'X Pull request acme/shop#2 is not mergeable: the merge commit cannot be cleanly created.\n' });
    expect(w.ok('gh pr view 2 --json mergeable,mergeStateStatus').out).toBe(JSON.stringify({ mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }, null, 2) + '\n');
  });

  it('--auto merges once the rules are met', () => {
    const w = world({ branchProtection: { [SHOP]: { main: { requiredChecks: ['test'] } } } });
    w.branch('auto', 'a.txt', 'a\\n');
    w.ok('gh pr create --fill');
    expect(w.ok('gh pr merge --auto --squash').err).toBe('✓ Pull request acme/shop#1 will be automatically merged via squash when all requirements are met\n');
    expect(w.repo().pulls![0].state).toBe('open');
    w.ok('sleep 120');
    expect(w.ok('gh pr view 1').out).toContain('Merged •');
  });

  it('a draft cannot be merged until it is ready', () => {
    const w = world();
    w.branch('wip', 'a.txt', 'a\\n');
    w.ok('gh pr create --fill --draft');
    expect(w.run('gh pr merge -m').err).toBe('X Pull request acme/shop#1 is still a draft\n');
    expect(w.ok('gh pr ready').err).toBe('✓ Pull request acme/shop#1 is marked as "ready for review"\n');
    expect(w.ok('gh pr ready').err).toBe('! Pull request acme/shop#1 is already "ready for review"\n');
    expect(w.ok('gh pr merge -m -d').err).toBe('✓ Merged pull request acme/shop#1 (Change a.txt)\n✓ Deleted local branch wip and switched to branch main\n✓ Deleted remote branch wip\n');
    expect(w.ok('git branch --show-current && cat a.txt').out).toBe('main\na\n');
  });
});

describe('close, reopen, comment, edit, checkout', () => {
  it('works like gh', () => {
    const w = world();
    w.branch('idea', 'a.txt', 'a\\n');
    w.ok('gh pr create --fill');
    expect(w.ok('gh pr comment 1 -b "Looks good"').out).toMatch(/^https:\/\/github\.com\/acme\/shop\/pull\/1#issuecomment-\d+\n$/);
    expect(w.run('gh pr comment 1').err).toBe('`--body`, `--body-file` or `--web` required when not running interactively\n');
    expect(w.ok('gh pr edit 1 --title "A better idea" --add-label enhancement --add-reviewer sam').out).toBe('https://github.com/acme/shop/pull/1\n');
    expect(w.repo().pulls![0]).toMatchObject({ title: 'A better idea', labels: ['enhancement'], requestedReviewers: ['sam'] });
    expect(w.ok('gh pr view 1').out).toContain('Reviewers: sam (Requested)\nLabels: enhancement\n');
    expect(w.ok('gh pr view 1').out).toContain('student • less than a minute ago • Newest comment\n\n  Looks good\n');
    expect(w.ok('gh pr close 1 -c "Not now"').err).toBe('✓ Closed pull request acme/shop#1 (A better idea)\n');
    expect(w.ok('gh pr close 1').err).toBe('! Pull request acme/shop#1 (A better idea) is already closed\n');
    expect(w.ok('gh pr list -s closed').out).toContain('#1  A better idea  idea');
    expect(w.ok('gh pr reopen 1').err).toBe('✓ Reopened pull request acme/shop#1 (A better idea)\n');
    w.ok('git checkout -q main && git branch -D idea');
    const co = w.run('gh pr checkout 1');
    expect(co.code).toBe(0);
    expect(w.ok('git branch --show-current').out).toBe('idea\n');
    expect(w.run('gh pr nope').err).toBe('unknown command "nope" for "gh pr"\n\nUsage:  gh pr <command> [flags]\n');
  });
});

describe('seeded pull requests', () => {
  it('a teammate pull request with finished checks, reviews and comments', () => {
    const w = world({
      gitHosted: [
        { url: SHOP, files: { 'status.txt': 'ok\n', '.github/workflows/ci.yml': CI }, branches: [{ name: 'sam/break', files: { 'status.txt': 'bad\n' }, message: 'Speed up the build', author: 'sam' }] },
      ],
      pullRequests: { [SHOP]: [{ title: 'Speed up the build', head: 'sam/break', author: 'sam', ageMinutes: 45, reviews: [{ user: 'alex-dev', state: 'COMMENTED', body: 'Why is test red?' }] }] },
    });
    const r = w.run('gh pr checks 1');
    expect(r.code).toBe(1);
    expect(r.out).toContain('X  CI/test (pull_request)');
    expect(w.ok('gh pr view 1').out).toContain('Open • sam wants to merge 1 commit into main from sam/break • about 45 minutes ago\n+1 -1 • × 1/2 checks failing\nReviewers: alex-dev (Commented)\n');
    expect(w.ok('gh pr list --author sam').out).toContain('#1  Speed up the build  sam/break');
  });
});

describe('mission checks', () => {
  it('pullRequest and branchProtection', async () => {
    const { evaluateCi, describeCi } = await import('../../game/ciChecks');
    const w = world({ branchProtection: { [SHOP]: { main: { requiredChecks: ['test'], requiredApprovals: 1 } } } });
    w.branch('feat', 'status.txt', 'bad\\n');
    w.ok('gh pr create --fill -l bug');
    const pr = { type: 'pullRequest' as const, repo: SHOP, head: 'feat' };
    expect(evaluateCi(pr, w.state)).toBe(true);
    expect(evaluateCi({ ...pr, checks: 'pending' }, w.state)).toBe(true);
    w.ok('sleep 60');
    expect(evaluateCi({ ...pr, checks: 'fail', review: 'REVIEW_REQUIRED', label: 'bug' }, w.state)).toBe(true);
    expect(evaluateCi({ ...pr, state: 'merged' }, w.state)).toBe(false);
    w.ok('gh pr merge -s --admin');
    expect(evaluateCi({ ...pr, state: 'merged', method: 'squash' }, w.state)).toBe(true);
    expect(evaluateCi({ type: 'branchProtection', repo: SHOP, branch: 'main', requiredChecks: ['test'], requiredApprovals: 1 }, w.state)).toBe(true);
    expect(evaluateCi({ type: 'branchProtection', repo: SHOP, branch: 'main', requiredApprovals: 2 }, w.state)).toBe(false);
    expect(evaluateCi({ type: 'branchProtection', repo: SHOP, branch: 'main', notRequiredChecks: ['build'] }, w.state)).toBe(true);
    expect(evaluateCi({ type: 'branchProtection', repo: SHOP, branch: 'main', notRequiredChecks: ['test'] }, w.state)).toBe(false);
    expect(describeCi({ type: 'branchProtection', repo: SHOP, branch: 'main', notRequiredChecks: ['build'] })).toBe('`main` should be protected: not requiring `build`');
    expect(describeCi({ ...pr, state: 'merged', method: 'squash', checks: 'pass' })).toBe('a pull request from `feat` should be merged (squash), checks passing');
    expect(describeCi({ type: 'branchProtection', repo: SHOP, branch: 'main', requiredChecks: ['test'], requiredApprovals: 1 })).toBe('`main` should be protected: 1 approving review, required checks `test`');
  });
});
