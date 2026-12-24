import { describe, expect, it } from 'vitest';
import { bookmarks } from '../sim/browser';
import { createShell } from '../sim/index';
import { buildInitialState } from './initialState';
import { findPreset, SANDBOX_PRESETS } from './sandboxPresets';

function machine(id: string) {
  const state = buildInitialState(findPreset(id).spec);
  const sh = createShell(state);
  const run = (line: string) => {
    const r = sh.run(line);
    const text = (s: string) => r.output.filter((o) => o.stream === s).map((o) => o.text).join('');
    return { out: text('stdout'), err: text('stderr'), code: r.exitCode };
  };
  return { state, run, apps: () => bookmarks(state).map((b) => b.app) };
}

describe('sandbox presets', () => {
  it('have unique ids, a plain default and no stray fields', () => {
    expect(new Set(SANDBOX_PRESETS.map((p) => p.id)).size).toBe(SANDBOX_PRESETS.length);
    expect(findPreset(undefined).id).toBe('linux');
    expect(findPreset('nope').id).toBe('linux');
    for (const p of SANDBOX_PRESETS) expect(p.tips.length).toBeGreaterThan(0);
  });

  it('linux: a plain machine with no web UI', () => {
    const m = machine('linux');
    expect(m.apps()).toEqual([]);
    expect(m.run('docker run -d --name web -p 8080:80 nginx').code).toBe(0);
    expect(m.run('curl -s localhost:8080').out).toContain('nginx');
  });

  it('observability: Prometheus with a firing alert, Loki logs, Tempo traces, Grafana with the three data sources', () => {
    const m = machine('observability');
    expect(m.apps()).toEqual(expect.arrayContaining(['prometheus', 'grafana']));
    const q = m.run("promtool query instant http://localhost:9090 'sum by (service) (rate(http_requests_total[5m]))'");
    expect(q.err).toBe('');
    expect(q.out).toContain('payments');
    expect(m.run('amtool alert query').out).toContain('HighErrorRate');
    expect(m.run("logcli query -q '{app=\"checkout\"}'").out).toContain('order placed');
    const ds = m.run('curl -s -u admin:admin localhost:3000/api/datasources').out;
    expect(ds).toContain('"type":"prometheus"');
    expect(ds).toContain('"type":"loki"');
    expect(m.run('curl -s -u admin:admin localhost:3000/api/datasources/uid/loki/health').out).toContain('"status":"OK"');
    expect(m.run('curl -s -u admin:admin localhost:3000/api/datasources/uid/tempo/health').out).toContain('"status":"OK"');
    expect(JSON.parse(m.run("curl -s -G localhost:3200/api/search --data-urlencode 'q={ status = error }'").out).traces.length).toBeGreaterThan(0);
  });

  it('aws: the CLI is configured and the AWS Console is bookmarked', () => {
    const m = machine('aws');
    expect(m.apps()).toContain('aws-console');
    expect(m.run('aws sts get-caller-identity').out).toContain('user/student');
  });

  it('argocd: the repo deploys, and the UI appears after a port-forward', () => {
    const m = machine('argocd');
    expect(m.apps()).not.toContain('argocd');
    expect(m.run('argocd app create shop --repo https://github.com/acme/gitops.git --path apps/shop --dest-server https://kubernetes.default.svc --dest-namespace shop --sync-option CreateNamespace=true').code).toBe(0);
    expect(m.run('argocd app sync shop').code).toBe(0);
    m.run('sleep 30');
    expect(m.run('argocd app get shop').out).toMatch(/Health Status: +Healthy/);
    m.run('kubectl port-forward svc/argocd-server -n argocd 8080:443');
    expect(m.apps()).toContain('argocd');
    expect(m.run("kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d").out).toBe('tW8x3QpZr1eKvB2m');
  });

  it('headlamp: Headlamp is installed, the worker crash-loops, the UI appears after a port-forward', () => {
    const m = machine('headlamp');
    expect(m.run('kubectl get pods -n shop').out).toMatch(/worker-\S+ +0\/1 +CrashLoopBackOff/);
    expect(m.run('kubectl logs -n shop deploy/worker').out).toContain('no such host');
    expect(m.apps()).not.toContain('headlamp');
    m.run('kubectl port-forward -n kube-system svc/my-headlamp 8080:80');
    expect(m.apps()).toContain('headlamp');
    expect(m.run('kubectl create token my-headlamp -n kube-system').out).toMatch(/^eyJ/);
  });

  it('vault: an unsealed server with secrets, a policy and a reader, bookmarked in the browser', () => {
    const m = machine('vault');
    expect(m.apps()).toEqual(['vault']);
    expect(bookmarks(m.state)[0].url).toBe('http://vault.internal:8200/ui/');
    expect(m.run('vault kv list secret/shop').out).toBe('Keys\n----\ndb\nstripe\n');
    expect(m.run('vault kv get -field=password secret/shop/db').out).toBe('Sh0p-db-2027\n');
    expect(m.run('vault policy read shop-read').out).toContain('secret/data/shop/*');
    expect(m.run('vault login -method=userpass username=ana password=readonly-pw').code).toBe(0);
    expect(m.run('cat ~/vault-keys.txt').out).toMatch(/^Unseal Key 1: /);
  });

  it('mlflow: a tracking server with runs and a champion, and its UI bookmarked', () => {
    const m = machine('mlflow');
    expect(m.apps()).toEqual(['mlflow']);
    expect(m.run('mlflow runs list --experiment-id 1').out.trim().split('\n')).toHaveLength(7);
    const model = JSON.parse(m.run('curl -s "$MLFLOW_TRACKING_URI/api/2.0/mlflow/registered-models/get?name=churn"').out).registered_model;
    expect(model.aliases).toEqual([{ alias: 'champion', version: '3' }]);
    expect(m.run('python3 train.py').code).toBe(0);
  });

  it('llm: a scripted LLM server that answers, counts tokens and picks up new replies', () => {
    const m = machine('llm');
    expect(m.run('./ask.sh "What is a pod?" 0').out).toContain('smallest thing Kubernetes runs');
    expect(m.run('./ask.sh "Who won?"').out).toContain('opsipelago: scripted replies');
    m.run(`printf '  - ask: [won]\\n    say: [{ text: Nobody. }]\\n' | sudo tee -a /srv/models/lab/replies.yaml`);
    expect(m.run('./ask.sh "Who won?"').out).toBe('Nobody.\n');
    expect(m.run('curl -s localhost:8000/metrics').out).toContain('vllm:generation_tokens_total');
  });

  it('search: finds notes by meaning, with an index once the planner may use it', () => {
    const m = machine('search');
    const found = m.run('./search.sh "no room left on the drive" 2');
    expect(found.err).toBe('');
    expect(found.out).toContain('Free space on the root filesystem');
    expect(found.out).toContain('The disk of a server is full');
    expect(m.run('./search.sh "I forgot my password" 1').out).toContain('A user is locked out');
    expect(m.run('./search.sh "cloud costs are too expensive" 1').out).toContain('The bill of the cloud account doubled');
    expect(m.run('./search.sh "how do I revert a deploy" 1').out).toContain('Roll a bad release back');
    const sql = (q: string) => m.run(`psql -At -h db1 -U app docs <<'EOF'\n${q}\nEOF`).out;
    sql('CREATE INDEX ON notes USING hnsw (embedding vector_cosine_ops);');
    const near = "EXPLAIN SELECT body FROM notes ORDER BY embedding <=> (SELECT 1) LIMIT 3;".replace('(SELECT 1)', `'[${Array(64).fill(1).join(',')}]'`);
    expect(sql(near)).toContain('Seq Scan on notes');
    expect(sql(`SET enable_seqscan = off;\n${near}`)).toContain('Index Scan using notes_embedding_idx on notes');
  });
});
