import { describe, expect, it } from 'vitest';
import '../../game/packs/ml';
import '../../game/packs/ops';
import { buildInitialState } from '../../game/initialState';
import { makeShell } from '../testing';
import { PARAMS_YAML, TRAIN_PY } from '../ml/fixtures';
import { parseExposition } from './scrape';

const DIR = '/home/student/churn';
const RULE = `groups:
  - name: model
    rules:
      - alert: FeatureDrift
        expr: abs(model_feature_drift_zscore) > 1
        for: 1m
        labels: { severity: warning }
        annotations: { summary: "{{ $labels.feature }} drifted (z={{ $value }})" }
`;

function world() {
  const t = makeShell(
    buildInitialState({
      cwd: DIR,
      files: { [`${DIR}/train.py`]: TRAIN_PY, [`${DIR}/params.yaml`]: PARAMS_YAML, '/etc/prometheus/rules/model.yml': RULE },
      datasets: [
        { path: `${DIR}/data/churn.csv`, rows: 200 },
        { path: `${DIR}/data/production.csv`, rows: 120, seed: 7, drift: 40, json: `${DIR}/production.json` },
      ],
      observability: { series: [] },
    }),
  );
  t.setup('export MLFLOW_TRACKING_URI=./mlruns', 'python3 train.py', 'mlflow models build-docker -m models:/churn/1 -n churn-model', 'docker run -d --name churn -p 5001:8080 churn-model');
  return t;
}

const addJob = (t: ReturnType<typeof world>) =>
  t.setup(`printf '  - job_name: churn-model\\n    static_configs:\\n      - targets: ["localhost:5001"]\\n' | sudo tee -a /etc/prometheus/prometheus.yml > /dev/null`, 'sudo systemctl reload prometheus');

describe('live scrapes', () => {
  it('parses the text exposition format', () => {
    expect(parseExposition('# HELP x y\n# TYPE x gauge\nx{a="1",b="q\\"z"} 2.5\nup 1\nnan_metric NaN\n')).toEqual([
      { labels: { __name__: 'x', a: '1', b: 'q"z' }, value: 2.5 },
      { labels: { __name__: 'up' }, value: 1 },
      { labels: { __name__: 'nan_metric' }, value: NaN },
    ]);
  });

  it("scrapes a model server nobody modelled and fires a drift alert from its real metrics", () => {
    const t = world();
    addJob(t);
    const q = (e: string) => JSON.parse(t.run(`curl -s 'localhost:9090/api/v1/query' --data-urlencode 'query=${e}'`).out).data.result;
    expect(q('up{job="churn-model"}')).toMatchObject([{ metric: { instance: 'localhost:5001', job: 'churn-model' }, value: [expect.any(Number), '1'] }]);
    expect(q('model_requests_total')[0].value[1]).toBe('0');
    t.run("curl -s -H 'Content-Type: application/json' -d @production.json localhost:5001/invocations");
    t.run('sleep 20');
    expect(Number(q('model_requests_total')[0].value[1])).toBe(1);
    expect(q('abs(model_feature_drift_zscore) > 1').map((r: { metric: { feature: string } }) => r.metric.feature)).toEqual(['monthly_charges']);
    const alerts = () => JSON.parse(t.run('curl -s localhost:9090/api/v1/alerts').out).data.alerts;
    expect(alerts()).toMatchObject([{ labels: { alertname: 'FeatureDrift', feature: 'monthly_charges' }, state: 'pending' }]);
    t.run('sleep 90');
    expect(alerts()).toMatchObject([{ state: 'firing', annotations: { summary: expect.stringMatching(/^monthly_charges drifted \(z=\d/) } }]);
    // The server goes away: the target is DOWN with the error Prometheus would show, and the alert resolves.
    t.run('docker rm -f churn');
    t.run('sleep 30');
    const targets = JSON.parse(t.run('curl -s localhost:9090/api/v1/targets').out).data.activeTargets;
    expect(targets.find((x: { labels: { job: string } }) => x.labels.job === 'churn-model')).toMatchObject({ health: 'down', lastError: 'Get "http://localhost:5001/metrics": dial tcp localhost:5001: connect: connection refused' });
    expect(alerts()).toEqual([]);
  });

  it('keeps history: a range query sees the value before and after traffic', () => {
    const t = world();
    addJob(t);
    t.run('curl -s localhost:9090/api/v1/query?query=up');
    t.run('sleep 60');
    t.run("curl -s -H 'Content-Type: application/json' -d @production.json localhost:5001/invocations");
    t.run('sleep 60');
    const r = JSON.parse(t.run(`curl -s 'localhost:9090/api/v1/query' --data-urlencode 'query=max_over_time(model_requests_total[5m]) - min_over_time(model_requests_total[5m])'`).out).data.result;
    expect(r[0].value[1]).toBe('1');
  });
});
