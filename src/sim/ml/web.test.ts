import { describe, expect, it } from 'vitest';
import '../../game/packs/ml';
import { buildInitialState } from '../../game/initialState';
import { evaluateMl } from '../../game/mlChecks';
import { apiCall, bookmarks, browse, type WebPage } from '../browser';
import { makeShell } from '../testing';
import { PARAMS_YAML, TRAIN_PY } from './fixtures';

const DIR = '/home/student/churn';
const UI = 'http://mlflow.internal:5000/';

/** A tracking server with three runs of `churn` (C = 0.01, 1.0, 0.001), each registered as a version. */
function world() {
  const t = makeShell(
    buildInitialState({
      cwd: DIR,
      env: { MLFLOW_TRACKING_URI: 'http://mlflow.internal:5000' },
      files: { [`${DIR}/train.py`]: TRAIN_PY, [`${DIR}/params.yaml`]: PARAMS_YAML },
      datasets: [{ path: `${DIR}/data/churn.csv`, rows: 200 }],
      mlflow: { servers: ['mlflow.internal:5000'] },
    }),
  );
  for (const c of ['0.01', '1.0', '0.001']) t.setup(`printf 'train:\\n  C: ${c}\\n  max_iter: 200\\n' > params.yaml`, 'python3 train.py > /dev/null 2>&1');
  const store = t.state.ml!.servers['mlflow.internal:5000'];
  const open = (route: string) => {
    const r = browse(t.state, UI + '#' + route);
    if (r.kind !== 'page') throw new Error(`${route}: ${r.kind} ${'detail' in r ? r.detail : ''}`);
    return r as { url: string; page: WebPage & Record<string, any> };
  };
  const call = (method: string, path: string, body?: unknown) => apiCall(t.state, UI, method, `/ajax-api/2.0/mlflow/${path}`, body);
  return { t, store, open, call };
}

describe('MLflow UI', () => {
  it('is bookmarked, sends curl the HTML shell, and lands on the experiment with the newest run', () => {
    const { t, open } = world();
    expect(bookmarks(t.state)).toContainEqual({ app: 'mlflow', title: 'MLflow', icon: '🧪', url: UI });
    expect(t.run('curl -s mlflow.internal:5000/').out).toContain('<div id="root"></div>');
    const home = open('/');
    expect(home.url).toBe(UI + '#/experiments/1');
    expect(home.page).toMatchObject({ app: 'mlflow', page: 'experiment', experiment: { name: 'churn' } });
    expect(open('/experiments/0').page).toMatchObject({ experiment: { name: 'Default' }, runs: [] });
    expect(home.page.experiments.map((e: { name: string }) => e.name)).toEqual(['Default', 'churn']);
  });

  it("an experiment's runs: columns, sort by a metric, a search filter, its errors, the chart view", () => {
    const { store, open } = world();
    const p = open('/experiments/1').page;
    expect(p.metricKeys).toEqual(['accuracy', 'f1']);
    expect(p.paramKeys).toEqual(['C', 'max_iter']);
    expect(p.runs.map((r: { params: { C: string } }) => r.params.C)).toEqual(['0.001', '1.0', '0.01']);
    expect(p.runs[0]).toMatchObject({ source: 'train.py', status: 'FINISHED', models: [{ name: 'churn', version: 3 }], loggedModels: ['model'] });
    const best = open('/experiments/1?orderByKey=metrics.%60accuracy%60&orderByAsc=false').page.runs;
    const accs = best.map((r: { metrics: { accuracy: number } }) => r.metrics.accuracy);
    expect(accs).toEqual([...accs].sort((a: number, b: number) => b - a));
    expect(open(`/experiments/1?searchFilter=${encodeURIComponent('params.C = "1.0"')}`).page.runs.map((r: { id: string }) => r.id)).toEqual([store.runs[1].id]);
    const bad = open('/experiments/1?searchFilter=accuracy%20%3E%200.5').page;
    expect(bad.runs).toEqual([]);
    expect(bad.error).toMatch(/^Invalid filter 'accuracy > 0.5'/);
    expect(open('/experiments/1?compareRunsMode=CHART').page.view).toBe('chart');
  });

  it('a run: overview, artifacts with a preview (none for a pickle), the model panel', () => {
    const { store, open } = world();
    const run = store.runs[1];
    const p = open(`/experiments/1/runs/${run.id}`).page;
    expect(p).toMatchObject({ page: 'run', tab: 'overview', run: { name: run.name, params: { C: '1.0' }, models: [{ name: 'churn', version: 2 }] } });
    expect(p.artifacts).toContain('model/MLmodel');
    const mlmodel = open(`/experiments/1/runs/${run.id}/artifacts/model/MLmodel`).page;
    expect(mlmodel.preview).toContain(`run_id: ${run.id}`);
    expect(open(`/experiments/1/runs/${run.id}/artifacts/model/model.pkl`).page.preview).toBeNull();
    expect(open(`/experiments/1/runs/${run.id}/artifacts/model`).page.selectedIsModel).toBe(true);
    expect(open(`/experiments/0/runs/${run.id}`).page).toMatchObject({ page: 'not-found' });
  });

  it('compare runs, the registry, a model and a version', () => {
    const { store, open } = world();
    const ids = store.runs.slice(0, 2).map((r) => r.id);
    const cmp = open(`/compare-runs?runs=${encodeURIComponent(JSON.stringify(ids))}&experiments=${encodeURIComponent('["1"]')}`).page;
    expect(cmp).toMatchObject({ page: 'compare', title: 'Comparing 2 MLflow Runs - MLflow', paramKeys: ['C', 'max_iter'], metricKeys: ['accuracy', 'f1'] });
    expect(open('/models').page.models).toEqual([expect.objectContaining({ name: 'churn', latestVersion: 3, aliases: [] })]);
    expect(open('/models?searchInput=nope').page.models).toEqual([]);
    const model = open('/models/churn').page;
    expect(model.versions.map((v: { version: number }) => v.version)).toEqual([3, 2, 1]);
    expect(open('/models/churn/versions/2').page.version).toMatchObject({ version: 2, run: { id: store.runs[1].id }, aliases: [], tags: {} });
    expect(open('/models/churn/versions/9').page.page).toBe('not-found');
  });

  it("the UI's buttons: rename, tag and delete a run; register a model; aliases, tags and descriptions", () => {
    const { t, store, open, call } = world();
    const run = store.runs[1];
    expect(call('POST', 'runs/update', { run_id: run.id, run_name: 'c-one' }).ok).toBe(true);
    expect(call('POST', 'runs/set-tag', { run_id: run.id, key: 'candidate', value: 'true' }).ok).toBe(true);
    expect(open(`/experiments/1/runs/${run.id}`).page.run).toMatchObject({ name: 'c-one', tags: { candidate: 'true' } });
    expect(evaluateMl({ type: 'mlRun', store: 'mlflow.internal:5000', experiment: 'churn', tags: { candidate: 'true' } }, t.state)).toBe(true);
    expect(call('POST', 'runs/delete', { run_id: store.runs[2].id }).ok).toBe(true);
    expect(open('/experiments/1').page.runs).toHaveLength(2);
    expect(open('/experiments/1?lifecycleFilter=Deleted').page.runs).toHaveLength(1);
    expect(t.run('mlflow runs list --experiment-id 1').out.trim().split('\n')).toHaveLength(4);

    // Register the run's model under a new name, then as a new version of churn.
    expect(call('POST', 'registered-models/create', { name: 'churn' })).toMatchObject({ ok: false, status: 400, error: 'Registered Model (name=churn) already exists.' });
    expect(call('POST', 'model-versions/create', { name: 'churn', run_id: run.id, source: `runs:/${run.id}/nope` })).toMatchObject({ ok: false, error: `Unable to find a logged_model with artifact_path nope under run ${run.id}` });
    const v = call('POST', 'model-versions/create', { name: 'churn', run_id: run.id, source: `mlflow-artifacts:/1/${run.id}/artifacts/model` });
    expect(v).toMatchObject({ ok: true, data: { model_version: { version: '4', run_id: run.id } } });
    expect(call('POST', 'registered-models/create', { name: 'churn-gbm' }).ok).toBe(true);

    expect(call('POST', 'registered-models/alias', { name: 'churn', alias: 'champion', version: '4' }).ok).toBe(true);
    expect(call('POST', 'model-versions/set-tag', { name: 'churn', version: '4', key: 'validation_status', value: 'approved' }).ok).toBe(true);
    expect(call('PATCH', 'model-versions/update', { name: 'churn', version: '4', description: 'C=1.0 retrain' }).ok).toBe(true);
    expect(call('POST', 'registered-models/set-tag', { name: 'churn', key: 'team', value: 'retention' }).ok).toBe(true);
    expect(call('PATCH', 'registered-models/update', { name: 'churn', description: 'Predicts churn for the retention team.' }).ok).toBe(true);
    expect(open('/models/churn/versions/4').page.version).toMatchObject({ aliases: ['champion'], tags: { validation_status: 'approved' }, description: 'C=1.0 retrain', createdBy: 'student' });
    const check = { type: 'mlModel' as const, store: 'mlflow.internal:5000', name: 'churn', alias: 'champion', version: 4, description: 'retention', modelTags: { team: 'retention' }, versionTags: { '4': { validation_status: 'approved' } }, fromRunParams: { C: '1.0' } };
    expect(evaluateMl(check, t.state)).toBe(true);
    expect(evaluateMl({ ...check, fromRunParams: { C: '0.01' } }, t.state)).toBe(false);
    expect(call('DELETE', 'model-versions/delete-tag', { name: 'churn', version: '4', key: 'validation_status' }).ok).toBe(true);
    expect(evaluateMl(check, t.state)).toBe(false);
    // The REST API under /api answers curl the same way.
    expect(JSON.parse(t.run('curl -s "mlflow.internal:5000/api/2.0/mlflow/model-versions/get?name=churn&version=4"').out).model_version).toMatchObject({ description: 'C=1.0 retrain', aliases: ['champion'] });
  });
});
