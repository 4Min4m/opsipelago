import { describe, expect, it } from 'vitest';
import '../../game/packs/ml';
import { buildInitialState } from '../../game/initialState';
import { evaluateMl, MlCheck } from '../../game/mlChecks';
import { makeShell } from '../testing';
import { generateChurn, parseCsv } from './data';
import { PARAMS_YAML, TRAIN_PY } from './fixtures';
import { md5 } from './md5';

const evaluate = (c: MlCheck, s: Parameters<typeof evaluateMl>[1]) => evaluateMl(c, s);

const DIR = '/home/student/churn';

function world(extra: Record<string, unknown> = {}) {
  const t = makeShell(
    buildInitialState({
      cwd: DIR,
      files: { [`${DIR}/train.py`]: TRAIN_PY, [`${DIR}/params.yaml`]: PARAMS_YAML },
      datasets: [{ path: `${DIR}/data/churn.csv`, rows: 160 }],
      mlflow: { servers: ['mlflow.internal:5000'] },
      ...extra,
    }),
  );
  return t;
}

describe('datasets and training', () => {
  it('generates the same data for the same seed, with missing values where asked', () => {
    expect(generateChurn({ path: 'x', rows: 50 })).toBe(generateChurn({ path: 'x', rows: 50 }));
    const t = parseCsv(generateChurn({ path: 'x', rows: 100, missing: 4 }));
    expect(t.rows.filter((r) => r.includes(null))).toHaveLength(4);
    expect(md5('abc')).toBe('900150983cd24fb0d6963f7d28e17f72');
  });

  it('trains from the script: prints its metrics, writes the model and metrics.json, logs locally by default', () => {
    const t = world();
    const r = t.run('python3 train.py');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^accuracy=0\.\d{4} f1=0\.\d{4}\n$/);
    const acc = Number(/accuracy=([\d.]+)/.exec(r.out)![1]);
    expect(acc).toBeGreaterThan(0.75);
    expect(JSON.parse(t.read(`${DIR}/metrics.json`)).accuracy).toBe(acc);
    expect(t.read(`${DIR}/models/model.pkl`)).toMatch(/^DEVQUEST-PICKLE sklearn LogisticRegression/);
    // No tracking URI: a file store in ./mlruns, as MLflow does.
    expect(r.err).toContain("Experiment with name 'churn' does not exist. Creating a new experiment.");
    expect(r.err).toContain("Successfully registered model 'churn'.");
    expect(t.run('ls mlruns').out).toContain('1');
    expect(t.run('mlflow experiments search').out).toMatch(/Experiment Id\s+Name\s+Artifact Location\n-+\s+-+\s+-+\n0\s+Default\s+file:\/\/\/home\/student\/churn\/mlruns\/0\n1\s+churn/);
    const runs = t.run('mlflow runs list --experiment-id 1').out.split('\n');
    expect(runs).toHaveLength(4);
    const id = runs[2].trim().split(/\s+/).pop()!;
    expect(t.run(`cat mlruns/1/${id}/metrics/accuracy`).out).toMatch(new RegExp(` ${acc} 0\n$`));
    expect(JSON.parse(t.run(`mlflow runs describe --run-id ${id}`).out).data.params).toEqual({ C: '1.0', max_iter: '200' });
  });

  it('is deterministic, and hyperparameters move the score', () => {
    const score = (params: string) => {
      const t = world();
      t.setup(`printf '${params}' > params.yaml`);
      return Number(/accuracy=([\d.]+)/.exec(t.run('python3 train.py').out)![1]);
    };
    const base = score('train:\\n  C: 1.0\\n  max_iter: 200\\n');
    expect(score('train:\\n  C: 1.0\\n  max_iter: 200\\n')).toBe(base);
    expect(score('train:\\n  C: 0.001\\n  max_iter: 200\\n')).toBeLessThan(base - 0.1);
    const t = world();
    t.setup("printf 'train:\\n  C: 1.0\\n  max_iter: 10\\n' > params.yaml");
    expect(t.run('python3 train.py').err).toContain('ConvergenceWarning: lbfgs failed to converge');
  });

  it('fails like Python: missing files, keys, NaN in the data, non-training scripts', () => {
    const t = world({ datasets: [{ path: `${DIR}/data/churn.csv`, rows: 80, missing: 3 }] });
    const nan = t.run('python3 train.py');
    expect(nan.code).toBe(1);
    expect(nan.err).toMatch(/^Traceback \(most recent call last\):\n  File "train.py", line \d+, in <module>\nValueError: Input X contains NaN\./);
    t.setup("printf 'train:\\n  C: 1.0\\n' > params.yaml");
    expect(t.run('python3 train.py').err).toContain("KeyError: 'max_iter'");
    t.setup('rm params.yaml');
    expect(t.run('python3 train.py').err).toContain("FileNotFoundError: [Errno 2] No such file or directory: 'params.yaml'");
    expect(t.run('python3 nope.py')).toMatchObject({ code: 2, err: "python3: can't open file '/home/student/churn/nope.py': [Errno 2] No such file or directory\n" });
    t.setup("echo 'print(1)' > hello.py");
    expect(t.run('python3 hello.py').err).toContain('opsipelago: python3 runs simulated scikit-learn training scripts only');
    expect(t.run('python3 --version').out).toBe('Python 3.12.7\n');
    expect(t.run('cd /tmp && python3 /home/student/churn/train.py').err).toContain("FileNotFoundError: [Errno 2] No such file or directory: 'params.yaml'");
  });
});

describe('MLflow tracking server and registry', () => {
  const SERVER = 'export MLFLOW_TRACKING_URI=http://mlflow.internal:5000';

  it('logs runs to the server and answers its REST API', () => {
    const t = world();
    t.setup(SERVER);
    const r = t.run('python3 train.py');
    expect(r.out).toMatch(/🏃 View run [a-z]+-[a-z]+-\d+ at: http:\/\/mlflow.internal:5000\/#\/experiments\/1\/runs\/[0-9a-f]{32}\n🧪 View experiment at: http:\/\/mlflow.internal:5000\/#\/experiments\/1\n$/);
    t.setup("printf 'train:\\n  C: 0.01\\n  max_iter: 200\\n' > params.yaml", 'python3 train.py');
    expect(t.run('ls mlruns 2>&1').out).toContain('No such file');
    expect(JSON.parse(t.run('curl -s mlflow.internal:5000/api/2.0/mlflow/experiments/get-by-name?experiment_name=churn').out).experiment.experiment_id).toBe('1');
    const search = JSON.parse(t.run(`curl -s -X POST mlflow.internal:5000/api/2.0/mlflow/runs/search -H 'Content-Type: application/json' -d '{"experiment_ids":["1"],"order_by":["metrics.accuracy DESC"]}'`).out);
    expect(search.runs).toHaveLength(2);
    expect(search.runs[0].data.metrics[0].value).toBeGreaterThan(search.runs[1].data.metrics[0].value);
    expect(search.runs[1].data.params).toContainEqual({ key: 'C', value: '0.01' });
    const filtered = JSON.parse(t.run(`curl -s -X POST mlflow.internal:5000/api/2.0/mlflow/runs/search -d '{"experiment_ids":["1"],"filter":"params.C = \\"0.01\\""}'`).out);
    expect(filtered.runs).toHaveLength(1);
    const model = JSON.parse(t.run('curl -s mlflow.internal:5000/api/2.0/mlflow/registered-models/get?name=churn').out).registered_model;
    expect(model.latest_versions[0].version).toBe('2');
    // Point the champion alias at version 1, the better model.
    expect(t.run(`curl -s -X POST mlflow.internal:5000/api/2.0/mlflow/registered-models/alias -d '{"name":"churn","alias":"champion","version":"1"}'`).out).toBe('{}');
    expect(JSON.parse(t.run("curl -s 'mlflow.internal:5000/api/2.0/mlflow/registered-models/alias?name=churn&alias=champion'").out).model_version.version).toBe('1');
    expect(evaluate({ type: 'mlModel', store: 'mlflow.internal:5000', name: 'churn', alias: 'champion', version: 1, metric: 'accuracy', min: 0.75 }, t.state)).toBe(true);
    expect(evaluate({ type: 'mlRun', store: 'mlflow.internal:5000', experiment: 'churn', minRuns: 2 }, t.state)).toBe(true);
    expect(evaluate({ type: 'mlRun', store: 'mlflow.internal:5000', experiment: 'churn', params: { C: '0.5' } }, t.state)).toBe(false);
    expect(JSON.parse(t.run(`curl -s -X POST mlflow.internal:5000/api/2.0/mlflow/registered-models/alias -d '{"name":"churn","alias":"champion","version":"9"}'`).out).error_code).toBe('RESOURCE_DOES_NOT_EXIST');
    expect(t.run('curl -s mlflow.internal:5000/health').out).toBe('OK');
  });

  it('reports a server it cannot reach', () => {
    const t = world();
    t.setup('export MLFLOW_TRACKING_URI=http://mlflow.internal:5001');
    const r = t.run('python3 train.py');
    expect(r.code).toBe(1);
    expect(r.err).toContain('[Errno 111] Connection refused');
    t.setup('export MLFLOW_TRACKING_URI=http://tracking.nowhere:5000');
    expect(t.run('mlflow experiments search').err).toContain('Max retries exceeded');
    expect(t.run('python3 train.py').err).toContain('Name or service not known');
    expect(t.run('mlflow server').err).toContain('runs in the foreground');
    expect(t.run('mlflow --version').out).toBe('mlflow, version 2.17.2\n');
  });

  it('counts refused requests, and trains without the columns the script drops', () => {
    const t = world();
    t.setup(SERVER, `awk -F, 'NR==1 {print $0 ",discount"} NR>1 {print $0 ",5"}' data/churn.csv > x && mv x data/churn.csv`, 'python3 train.py');
    t.setup('mlflow models build-docker -m models:/churn/1 -n m:1; docker run -d --name one -p 5001:8080 m:1');
    const ask = (port: number) => t.run(`curl -s localhost:${port}/invocations -H 'Content-Type: application/json' -d '{"dataframe_records": [{"tenure_months": 2, "monthly_charges": 115, "support_calls": 7, "contract_months": 1}]}'`).out;
    expect(JSON.parse(ask(5001)).message).toContain('- discount');
    expect(t.run('curl -s localhost:5001/metrics').out).toMatch(/^model_requests_total 0\n(#.*\n)+model_request_errors_total 1$/m);
    t.setup(`sed -i 's/"churned"\\])/"churned", "discount"])/' train.py`, 'python3 train.py', 'mlflow models build-docker -m models:/churn/2 -n m:2; docker run -d --name two -p 5002:8080 m:2');
    expect(ask(5002)).toBe('{"predictions":[1]}');
    t.setup(`sed -i 's/"discount"\\]/"rebate"]/' train.py`);
    expect(t.run('python3 train.py').err).toContain(`KeyError: "['rebate'] not found in axis"`);
  });

  it('builds a serving image from the registry and serves predictions', () => {
    const t = world();
    t.setup(SERVER, 'python3 train.py', `curl -s -X POST mlflow.internal:5000/api/2.0/mlflow/registered-models/alias -d '{"name":"churn","alias":"champion","version":"1"}'`);
    const b = t.run('mlflow models build-docker -m models:/churn@champion -n churn-model');
    expect(b.code).toBe(0);
    expect(t.run('docker images').out).toMatch(/^churn-model\s+latest/m);
    t.setup('docker run -d --name churn -p 5001:8080 churn-model');
    expect(t.run('docker logs churn').err).toContain('Uvicorn running on http://0.0.0.0:8080');
    expect(t.run('curl -s localhost:5001/ping').out).toBe('\n');
    const loyal = '[24, 25.0, 0, 24]';
    const risky = '[2, 115.0, 7, 1]';
    const body = `{"dataframe_split": {"columns": ["tenure_months", "monthly_charges", "support_calls", "contract_months"], "data": [${loyal}, ${risky}]}}`;
    expect(t.run(`curl -s localhost:5001/invocations -H 'Content-Type: application/json' -d '${body}'`).out).toBe('{"predictions":[0,1]}');
    // Without the header curl sends form data: the server says so.
    expect(t.run(`curl -s -w ' %{http_code}' localhost:5001/invocations -d '${body}'`).out).toMatch(/application\/x-www-form-urlencoded.* 415$/);
    expect(JSON.parse(t.run(`curl -s localhost:5001/invocations -H 'Content-Type: application/json' -d '{"inputs": [{"tenure_months": 3}]}'`).out).message).toContain('- support_calls');
    t.setup(`echo '${body}' > input.json`);
    expect(t.run(`curl -s localhost:5001/invocations -H 'Content-Type: application/json' -d @input.json`).out).toBe('{"predictions":[0,1]}');
    expect(t.run('mlflow models predict -m models:/churn/1 -i input.json -t json').out).toBe('{"predictions": [0, 1]}\n');
    expect(evaluate({ type: 'modelPredicts', url: 'http://localhost:5001/invocations', body, expect: [0, 1] }, t.state)).toBe(true);
    expect(t.run('mlflow models build-docker -m models:/churn@prod -n x').err).toContain('alias prod not found');
  });
});

describe('dvc', () => {
  function repo() {
    const t = world({ mlflow: undefined });
    t.setup('git init -q', 'git add train.py params.yaml', "git commit -qm 'training code'", 'dvc init', 'git commit -qm "Initialize DVC"');
    return t;
  }

  it('init needs git, creates .dvc and stages it', () => {
    const t = world();
    expect(t.run('dvc init').err).toContain('is not tracked by any supported SCM tool');
    t.setup('git init -q');
    expect(t.run('dvc init').out).toBe('Initialized DVC repository.\n\nYou can now commit the changes to git.\n\n');
    expect(t.run('git status --short').out).toBe('A  .dvc/.gitignore\nA  .dvc/config\nA  .dvcignore\n?? data/\n?? params.yaml\n?? train.py\n');
    expect(t.run('dvc status').out).toBe('Data and pipelines are up to date.\n');
    expect(t.run('cd / && dvc status').err).toBe("ERROR: you are not inside of a DVC repository (checked up to mount point '/')\n");
  });

  it('adds data to the cache, ignores it in git, pushes and pulls through a remote', () => {
    const t = repo();
    const a = t.run('dvc add data/churn.csv');
    expect(a.out).toBe('\nTo track the changes with git, run:\n\n\tgit add data/churn.csv.dvc data/.gitignore\n\nTo enable auto staging, run:\n\n\tdvc config core.autostage true\n');
    const hash = md5(t.read(`${DIR}/data/churn.csv`));
    expect(t.read(`${DIR}/data/churn.csv.dvc`)).toMatch(new RegExp(`^outs:\\n- md5: ${hash}\\n  size: \\d+\\n  hash: md5\\n  path: churn.csv\\n$`));
    expect(t.read(`${DIR}/data/.gitignore`)).toBe('/churn.csv\n');
    expect(t.run(`ls .dvc/cache/files/md5/${hash.slice(0, 2)}`).out).toBe(hash.slice(2) + '\n');
    t.setup('git add data/churn.csv.dvc data/.gitignore', 'git commit -qm "Track data with DVC"');
    expect(t.run('dvc push').err).toContain('no remote specified');
    expect(t.run('dvc remote add -d storage /tmp/dvc-storage').out).toBe("Setting 'storage' as a default remote.\n");
    expect(t.read(`${DIR}/.dvc/config`)).toBe("[core]\n    remote = storage\n['remote \"storage\"']\n    url = /tmp/dvc-storage\n");
    expect(t.run('dvc status -c').out).toBe('\tnew:                data/churn.csv\n');
    expect(t.run('dvc push').out).toBe('1 file pushed\n');
    expect(t.run('dvc push').out).toBe('Everything is up to date.\n');
    expect(evaluate({ type: 'dvcTracked', path: `${DIR}/data/churn.csv`, remote: true, committed: true }, t.state)).toBe(true);
    // A fresh clone has the pointer but not the data: dvc pull brings it.
    t.setup('rm -rf .dvc/cache data/churn.csv');
    expect(t.run('dvc status').out).toBe('data/churn.csv.dvc:\n\tchanged outs:\n\t\tdeleted:            data/churn.csv\n');
    expect(t.run('dvc pull').out).toBe('A       data/churn.csv\n1 file added and 1 file fetched\n');
    expect(md5(t.read(`${DIR}/data/churn.csv`))).toBe(hash);
    expect(t.run('git add data/churn.csv').err).toContain('ignored by one of your .gitignore files');
  });

  it('versions data with git: checkout an old pointer, dvc checkout restores the old data', () => {
    const t = repo();
    t.setup('dvc add data/churn.csv', 'git add data', 'git commit -qm "data v1"');
    const v1 = t.read(`${DIR}/data/churn.csv`);
    t.setup('echo "C9999,1,99.0,9,1,1" >> data/churn.csv');
    expect(t.run('dvc status').out).toContain('modified:           data/churn.csv');
    t.setup('dvc add data/churn.csv', 'git commit -qam "data v2"');
    t.setup('git checkout -q HEAD~1 -- data/churn.csv.dvc');
    expect(t.run('dvc checkout').out).toBe('M       data/churn.csv\n');
    expect(t.read(`${DIR}/data/churn.csv`)).toBe(v1);
    expect(t.run('dvc add old.csv').err).toContain("'old.csv' does not exist");
    expect(t.run('dvc add train.py').err).toContain("output 'train.py' is already tracked by SCM");
  });

  it('runs a pipeline: stage add, repro, skip when nothing changed, metrics and params diff', () => {
    const t = repo();
    t.setup('dvc add data/churn.csv');
    const add = t.run('dvc stage add -n train -d train.py -d data/churn.csv -p train.C,train.max_iter -o models/model.pkl -M metrics.json python3 train.py');
    expect(add.out).toContain("Added stage 'train' in 'dvc.yaml'");
    expect(t.read(`${DIR}/dvc.yaml`)).toBe('stages:\n  train:\n    cmd: python3 train.py\n    deps:\n    - train.py\n    - data/churn.csv\n    params:\n    - train.C\n    - train.max_iter\n    outs:\n    - models/model.pkl\n    metrics:\n    - metrics.json:\n        cache: false\n');
    expect(t.run('dvc status').out).toBe('train:\n\tchanged command\n');
    const r = t.run('dvc repro');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^Running stage 'train':\n> python3 train.py\naccuracy=0\.\d+ f1=0\.\d+\nUpdating lock file 'dvc.lock'\n\n\nTo track the changes with git, run:\n\n\tgit add dvc.lock\n/);
    expect(t.read(`${DIR}/dvc.lock`)).toContain("schema: '2.0'");
    expect(t.read(`${DIR}/models/.gitignore`)).toBe('/model.pkl\n');
    expect(t.run('dvc repro').out).toBe("Stage 'train' didn't change, skipping\nData and pipelines are up to date.\n");
    expect(evaluate({ type: 'dvcStage', dir: DIR, stage: 'train' }, t.state)).toBe(true);
    t.setup('git add -A', 'git commit -qm "train pipeline"');
    t.setup("sed -i 's/C: 1.0/C: 0.01/' params.yaml");
    expect(t.run('dvc status').out).toBe('train:\n\tchanged deps:\n\t\tparams.yaml:\n\t\t\tmodified:           train.C\n');
    expect(evaluate({ type: 'dvcStage', dir: DIR, stage: 'train' }, t.state)).toBe(true);
    expect(t.run('dvc params diff').out).toBe('Path           Param      HEAD    workspace\nparams.yaml    train.C    1.0     0.01\n');
    t.setup('dvc repro');
    const diff = t.run('dvc metrics diff').out.split('\n');
    expect(diff[0]).toMatch(/^Path\s+Metric\s+HEAD\s+workspace\s+Change$/);
    expect(diff[1]).toMatch(/^metrics\.json\s+accuracy\s+0\.\d+\s+0\.\d+\s+-0\.\d+$/);
    expect(t.run('dvc metrics show').out).toMatch(/^Path\s+accuracy\s+f1\nmetrics\.json\s+0\.\d+\s+0\.\d+\n$/);
    expect(t.run('dvc dag').out).toContain('| train |');
    // A failing command fails the stage.
    t.setup("printf 'train:\\n  C: 1.0\\n' > params.yaml");
    expect(t.run('dvc repro').err).toContain("ERROR: failed to reproduce 'train': failed to run: python3 train.py, exited with 1");
  });
});
