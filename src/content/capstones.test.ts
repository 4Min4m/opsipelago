import { describe, expect, it } from 'vitest';
import { Capstone, CapstoneSession, packsForCapstone } from '../game/capstone';
import { memoryCapstoneStorage } from '../game/capstoneStore';
import * as P from '../game/progress';
import { createProgressStore } from '../game/store';
import { withOnlyPacks } from '../sim/registry';
import { capstoneCatalog, capstonesOf } from './catalog';
import { capstones } from './index';
import { loadCapstone } from './load';
import { parseCapstone } from './parse';
import { assistedStageXp } from '../game/walkthrough';

const stderrOf = (r: { output: { stream: string; text: string; note?: boolean }[] }) => r.output.filter((c) => c.stream === 'stderr' && !c.note).map((c) => c.text).join('');

/** Play the reference solution of the current stage; returns the events of its last line. */
function solveStage(s: CapstoneSession) {
  const stage = s.current!;
  let passed = false;
  for (const line of stage.solution) {
    const { result, events } = s.run(line);
    expect(result.exitCode, `${stage.id}: exit code of '${line}'`).toBe(0);
    if (!/\|\| true$/.test(line)) expect(stderrOf(result), `${stage.id}: stderr of '${line}'`).toBe('');
    if (events.some((e) => e.type === 'guardBroken')) throw new Error(`${stage.id}: '${line}' broke a guard`);
    passed ||= events.some((e) => e.type === 'stagePassed');
  }
  return passed;
}

describe('capstone catalog', () => {
  it('lists the projects with their stages, matching the full content', () => {
    expect(capstoneCatalog).toEqual(
      capstones.map((c) => ({
        id: c.id,
        roadmap: c.roadmap,
        file: expect.stringMatching(new RegExp(`^\\./${c.roadmap}/capstones/.*\\.yaml$`)),
        title: c.title,
        stages: c.stages.map((s) => ({ id: s.id, xp: s.xp })),
      })),
    );
    expect(capstonesOf('devops').map((c) => c.id)).toEqual(['build-a-server', 'kube-platform', 'ship-the-shop']);
    expect(capstonesOf('ml-engineer').map((c) => c.id)).toEqual(['mlops']);
    expect(capstonesOf('ai-engineer').map((c) => c.id)).toEqual(['support-assistant']);
    expect(capstonesOf('sre').map((c) => c.id)).toEqual(['incident-week', 'build-a-server', 'kube-platform', 'slow-database']);
    expect(capstonesOf('dbre').map((c) => c.id)).toEqual(['slow-database', 'build-a-server', 'three-tier']);
    expect(capstonesOf('devsecops').map((c) => c.id)).toEqual(['breach-week', 'ship-the-shop']);
    expect(new Set(capstones.map((c) => c.id)).size).toBe(capstones.length);
  });

  it('loads one project on demand', async () => {
    expect((await loadCapstone('ship-the-shop')).stages).toHaveLength(6);
    await expect(loadCapstone('nope')).rejects.toThrow("Unknown capstone 'nope'");
  });

  it('rejects malformed projects with every problem listed', () => {
    expect(() => parseCapstone('id: x\ntitle: X\nsummary: s\nintro: i\ninitialState: {}\nstages:\n  - id: a\n    title: A\n    prompt: p\n    hints: []\n    xp: 0\n    solution: [ls]\n    validator: { checks: [{ type: teleport }] }\n', 'bad.yaml')).toThrow(
      /a capstone needs at least two stages[\s\S]*'xp' must be a positive number[\s\S]*unknown check type 'teleport'/,
    );
    expect(() => parseCapstone('id: x\ntitle: X\nstages:\n  - { id: a, postgres: [{ host: db1 }] }\n', 'bad.yaml')).toThrow(/'postgres' must be a list/);
  });
});

describe.each(capstones.map((c) => [c.id, c] as const))('capstone %s', (_id, capstone: Capstone) => {
  const packs = packsForCapstone(capstone);

  it(
    'is solved stage by stage by its reference solutions, on one machine',
    () =>
      withOnlyPacks(packs, () => {
        const s = new CapstoneSession(capstone);
        capstone.stages.forEach((stage, i) => {
          expect(s.stage).toBe(i);
          // Each stage starts unsolved, even though the earlier ones are done.
          expect(s.check().passed, `${stage.id} starts unsolved`).toBe(false);
          s.stagePassed = false;
          expect(solveStage(s), `${stage.id} is solved by its solution`).toBe(true);
          expect(s.advance()).toBe(true);
        });
        expect(s.finished).toBe(true);
        expect(s.advance()).toBe(false);
      }),
    60_000,
  );

  it(
    'can be saved after any stage and continued from the save',
    async () => {
      const storage = memoryCapstoneStorage();
      await withOnlyPacks(packs, async () => {
        let s = new CapstoneSession(capstone);
        for (let i = 0; i < capstone.stages.length; i++) {
          expect(solveStage(s), capstone.stages[i].id).toBe(true);
          // Save with the stage solved but not advanced, reload, and carry on from there.
          await storage.save(s.snapshot());
          const saved = await storage.load(capstone.id);
          expect(saved).toMatchObject({ v: 1, capstoneId: capstone.id, stage: i, stagePassed: true });
          s = new CapstoneSession(capstone, saved ?? undefined);
          expect(s.stage).toBe(i);
          expect(s.advance()).toBe(true);
        }
        expect(s.finished).toBe(true);
        expect(JSON.stringify(await storage.load(capstone.id)).length).toBeLessThan(8_000_000);
        await storage.clear(capstone.id);
        expect(await storage.load(capstone.id)).toBeNull();
      });
    },
    60_000,
  );
});

describe('the slow database: other ways through', () => {
  const capstone = capstones.find((c) => c.id === 'slow-database')!;
  const at = (stage: number) => {
    const s = new CapstoneSession(capstone);
    for (let i = 0; i < stage; i++) {
      solveStage(s);
      s.advance();
    }
    return s;
  };
  const psql = (host: string, sql: string) => `ssh ubuntu@${host} "sudo -u postgres psql -d shop -c \\"${sql}\\""`;
  const failing = (s: CapstoneSession) => s.check().results.filter((r) => !r.passed).map((r) => r.message);

  it('a plain index build does not count until it is rebuilt CONCURRENTLY', () =>
    withOnlyPacks(packsForCapstone(capstone), () => {
      const s = at(1);
      s.run(psql('db1', 'CREATE INDEX by_customer ON orders (customer_id)'));
      s.run(psql('db1', "EXPLAIN ANALYZE SELECT id, status, total FROM orders WHERE customer_id = 77 AND status = 'open' ORDER BY id DESC") + ' > ~/incident/after.txt');
      expect(failing(s)).toEqual([expect.stringContaining('CONCURRENTLY')]);
      s.run(psql('db1', 'DROP INDEX CONCURRENTLY by_customer'));
      s.run(psql('db1', 'CREATE INDEX CONCURRENTLY by_customer ON orders (customer_id)'));
      expect(failing(s)).toEqual([]);
    }));

  it('the lock queue opens with its stage, and an ended migration can be run by hand from its file', () =>
    withOnlyPacks(packsForCapstone(capstone), () => {
      const s = at(2);
      const waiting = "SELECT application_name FROM pg_stat_activity WHERE wait_event_type = 'Lock' ORDER BY query_start";
      const names = (r: ReturnType<typeof s.run>) => r.result.output.map((c) => c.text).join('').match(/migrate|checkout|web/g);
      expect(names(s.run(psql('db1', waiting)))).toEqual(['migrate', 'checkout', 'web', 'checkout']);
      s.run(psql('db1', "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'migrate'"));
      s.run(psql('db1', "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'order-export'"));
      expect(failing(s)).toContain('The migration should have added the column delivery_slot to orders.');
      s.run("sed -i \"2i SET lock_timeout = '5s';\" ~/shop/migrations/0052_delivery_slot.sql");
      s.run('ssh ubuntu@db1 "sudo -u postgres psql -d shop" < ~/shop/migrations/0052_delivery_slot.sql');
      s.run("ssh ubuntu@db1 \"echo 'idle_in_transaction_session_timeout = 5min' | sudo tee -a /etc/postgresql/16/main/postgresql.conf && sudo systemctl reload postgresql\"");
      expect(failing(s)).toEqual([]);
    }));

  it('a promoted standby is not the answer, and can be rebuilt', () =>
    withOnlyPacks(packsForCapstone(capstone), () => {
      const s = at(3);
      s.run('ssh ubuntu@db2 "sudo pg_ctlcluster 16 main promote"');
      expect(failing(s)).toContain('db2 should still be a standby of db1.');
      s.run('ssh ubuntu@db2 "sudo systemctl stop postgresql && sudo rm -rf /var/lib/postgresql/16/main"');
      s.run('ssh ubuntu@db2 "sudo -u postgres PGPASSWORD=rep-pw pg_basebackup -h db1 -U replicator -D /var/lib/postgresql/16/main -R -S db2"');
      s.run('ssh ubuntu@db2 "sudo systemctl start postgresql"');
      expect(failing(s).filter((m) => !m!.includes('replica-lag'))).toEqual([]);
    }));
});

describe('the support assistant: other ways through', () => {
  const capstone = capstones.find((c) => c.id === 'support-assistant')!;
  const at = (stage: number) => {
    const s = new CapstoneSession(capstone);
    for (let i = 0; i < stage; i++) {
      solveStage(s);
      s.advance();
    }
    return s;
  };
  const failing = (s: CapstoneSession) => s.check().results.filter((r) => !r.passed).map((r) => r.message);

  it('a query that filters by customer but pastes the number in is still open to injection', () =>
    withOnlyPacks(packsForCapstone(capstone), () => {
      const s = at(2);
      const [show, , ...rest] = capstone.stages[2].solution;
      s.run(show);
      s.run("cat > order-status.sh <<'EOF'\n#!/bin/bash\npsql -At -c \"SELECT status FROM orders WHERE customer = '$1' AND number = '$2'\"\nEOF");
      rest.forEach((l) => s.run(l));
      expect(failing(s)).toEqual([expect.stringContaining("customer's own orders")]);
      // Refusing anything that is no order number is as good as psql's variables.
      s.run("sed -i '1a [[ $2 =~ ^HK-[0-9]+$ ]] || exit 0' order-status.sh; git commit -qam 'Only order numbers'; git push -q");
      expect(failing(s)).toEqual([]);
    }));

  it('the attack: main takes no direct push, and a filter without its case is not enough', () =>
    withOnlyPacks(packsForCapstone(capstone), () => {
      const s = at(5);
      // A learner who exported the assistant's password can still finish: the checks bring their own.
      s.run('set -a; . ./assistant.env; set +a');
      const direct = s.run('git commit -q --allow-empty -m direct; git push; git reset -q --hard origin/main').result;
      expect(direct.output.map((c) => c.text).join('')).toContain('protected branch');
      s.run('curl -s -G localhost:3200/api/search --data-urlencode \'q={ span.app.sources =~ ".*review-47.*" } | select(span.enduser.id)\' | jq -r \'.traces[].spanSet.spans[].attributes[] | select(.key == "enduser.id") | .value.stringValue\' | sort -u > ~/incident/affected.txt');
      s.run("PGPASSWORD=shop-pw psql -h db1 -U shop shop -c 'UPDATE reviews SET approved = false WHERE id = 47'; (unset PGPASSWORD; ./load.sh)");
      s.run('git switch -qc fix');
      capstone.stages[5].solution.slice(7, 8).forEach((l) => s.run(l));
      s.run('git add -A && git commit -qm "Filter" && git push -qu origin fix && gh pr create --fill > /dev/null; sleep 120; gh pr merge --squash --delete-branch; git switch -q main; git pull -q; sleep 120');
      expect(failing(s)).toEqual([expect.stringContaining('a case whose `text` is the attack')]);
    }));
});

describe('capstone session', () => {
  const capstone = capstones[0];

  it('reveals hints, reports what is missing and does not advance early', () =>
    withOnlyPacks(packsForCapstone(capstone), () => {
      const s = new CapstoneSession(capstone);
      expect(s.advance()).toBe(false);
      const v = s.check();
      expect(v.passed).toBe(false);
      expect(v.results.filter((r) => !r.passed).length).toBe(capstone.stages[0].validator.checks.length);
      expect(s.revealHint()).toBe(capstone.stages[0].hints[0]);
      expect(s.hintsRevealed).toBe(1);
      // A snapshot of another project is ignored: the project starts fresh.
      const other = new CapstoneSession(capstone, { ...s.snapshot(), capstoneId: 'other' });
      expect(other.hintsRevealed).toBe(0);
    }));

  it('offers the walkthrough after two failed checks, keeps it in the save, and resets it per stage', () =>
    withOnlyPacks(packsForCapstone(capstone), () => {
      const s = new CapstoneSession(capstone);
      const stage = capstone.stages[0];
      expect(s.walkthroughAvailable).toBe(false);
      expect(s.showWalkthrough()).toEqual([]);
      s.check();
      expect(s.walkthroughAvailable).toBe(false);
      s.check();
      expect(s.walkthroughAvailable).toBe(true);
      expect(s.showWalkthrough()).toEqual(stage.solution);
      const resumed = new CapstoneSession(capstone, s.snapshot());
      expect([resumed.failedChecks, resumed.walkthroughShown]).toEqual([2, true]);
      // Every hint shown also opens it.
      const h = new CapstoneSession(capstone);
      stage.hints.forEach(() => h.revealHint());
      expect(h.walkthroughAvailable).toBe(stage.hints.length > 0);
      // The walkthrough's steps solve the stage; the next stage starts fresh.
      for (const line of stage.solution) s.run(line);
      expect(s.stagePassed).toBe(true);
      expect(s.walkthroughAvailable).toBe(false);
      s.advance();
      expect([s.failedChecks, s.walkthroughShown]).toEqual([0, false]);
      expect(assistedStageXp(stage.xp)).toBe(Math.ceil(stage.xp / 2));
    }));

  it('pays each stage once and awards the badge at the end', () => {
    const memory = () => {
      const data = new Map<string, string>();
      return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
    };
    const store = createProgressStore(memory(), []);
    const total = capstone.stages.length;
    expect(store.getState().completeCapstoneStage(capstone.id, 0, 60, total).awarded).toBe(60);
    expect(store.getState().completeCapstoneStage(capstone.id, 0, 60, total).awarded).toBe(0);
    for (let i = 1; i < total - 1; i++) store.getState().completeCapstoneStage(capstone.id, i, 10, total);
    const last = store.getState().completeCapstoneStage(capstone.id, total - 1, 150, total);
    expect(last.badges.map((b) => b.id)).toContain('shipped');
    const record = store.getState().progress.capstones[capstone.id];
    expect(record.stagesDone).toBe(total);
    expect(record.completedAt).toBeDefined();
    expect(P.importProgress(P.exportProgress(store.getState().progress)).capstones).toEqual(store.getState().progress.capstones);
  });
});
