/** Scoring a model: the `/invocations` API of `mlflow models serve` (also used by `mlflow models predict`). */
import type { HttpResult } from '../net';
import type { Program } from '../docker/programs';
import { readFile, writeFile } from '../docker/programs';
import { deserializeModel, predictRow } from './trainer';
import type { FittedModel } from './types';
import { MLFLOW_VERSION } from './tracking';

export type Prediction = { predictions: number[] } | { error: string };

/** What a model server has seen: kept in the container so /metrics reflects real traffic. */
export interface ServingStats {
  requests: number;
  /** Requests refused with HTTP 400 (absent in machines saved before the counter existed). */
  errors?: number;
  rows: number;
  predictions: Record<string, number>;
  /** Sum of each feature over the rows scored. */
  sums: Record<string, number>;
}

export interface StatsStore {
  read(): ServingStats | null;
  write(s: ServingStats): void;
}

export const STATS_PATH = '/var/lib/mlserver/stats.json';

/** Prometheus exposition of a model server: traffic, predictions and drift against the training data. */
export function metricsText(model: FittedModel, s: ServingStats | null): string {
  const st: ServingStats = s ?? { requests: 0, rows: 0, predictions: {}, sums: {} };
  const lines = [
    '# HELP model_requests_total Scoring requests answered.',
    '# TYPE model_requests_total counter',
    `model_requests_total ${st.requests}`,
    '# HELP model_request_errors_total Scoring requests refused with an error.',
    '# TYPE model_request_errors_total counter',
    `model_request_errors_total ${st.errors ?? 0}`,
    '# HELP model_rows_scored_total Rows scored.',
    '# TYPE model_rows_scored_total counter',
    `model_rows_scored_total ${st.rows}`,
    '# HELP model_predictions_total Predictions by class.',
    '# TYPE model_predictions_total counter',
    ...['0', '1'].map((c) => `model_predictions_total{class="${c}"} ${st.predictions[c] ?? 0}`),
    '# HELP model_feature_reference_mean Mean of each feature in the training data.',
    '# TYPE model_feature_reference_mean gauge',
    ...model.features.map((f, j) => `model_feature_reference_mean{feature="${f}"} ${round(model.mu[j])}`),
    '# HELP model_feature_serving_mean Mean of each feature in the rows scored.',
    '# TYPE model_feature_serving_mean gauge',
    ...model.features.map((f) => `model_feature_serving_mean{feature="${f}"} ${st.rows ? round((st.sums[f] ?? 0) / st.rows) : 'NaN'}`),
    '# HELP model_feature_drift_zscore (serving mean - training mean) / training standard deviation.',
    '# TYPE model_feature_drift_zscore gauge',
    ...model.features.map((f, j) => `model_feature_drift_zscore{feature="${f}"} ${st.rows ? round(((st.sums[f] ?? 0) / st.rows - model.mu[j]) / model.sd[j]) : 'NaN'}`),
  ];
  return lines.join('\n') + '\n';
}

const round = (x: number) => Math.round(x * 1000) / 1000;

/** Rows from the JSON formats MLflow accepts: dataframe_split, dataframe_records, inputs/instances. */
export function rowsOf(body: unknown, model: FittedModel): Record<string, unknown>[] | { error: string } {
  if (!body || typeof body !== 'object') return { error: 'Invalid input. Ensure that input is a valid JSON formatted string.' };
  const b = body as Record<string, unknown>;
  const keys = Object.keys(b).filter((k) => k !== 'params');
  const known = ['dataframe_split', 'dataframe_records', 'instances', 'inputs'];
  if (keys.length !== 1 || !known.includes(keys[0])) {
    return { error: `Invalid input. The input must be a JSON dictionary with exactly one of the input fields {'dataframe_split', 'dataframe_records', 'instances', 'inputs'}. Received dictionary with input fields: [${keys.map((k) => `'${k}'`).join(', ')}].` };
  }
  const v = b[keys[0]];
  if (keys[0] === 'dataframe_split') {
    const s = v as { columns?: string[]; data?: unknown[][] };
    if (!Array.isArray(s?.columns) || !Array.isArray(s?.data)) return { error: "Invalid input. dataframe_split needs 'columns' and 'data'." };
    return s.data.map((row) => Object.fromEntries(s.columns!.map((c, i) => [c, (row as unknown[])[i]])));
  }
  if (keys[0] === 'dataframe_records') {
    if (!Array.isArray(v)) return { error: 'Invalid input. dataframe_records must be a list of records.' };
    return v as Record<string, unknown>[];
  }
  if (!Array.isArray(v)) return { error: `Invalid input. '${keys[0]}' must be a list.` };
  // Tensor-style input: positional features in training order.
  return (v as unknown[]).map((row) => (Array.isArray(row) ? Object.fromEntries(model.features.map((f, i) => [f, row[i]])) : (row as Record<string, unknown>)));
}

export function predict(model: FittedModel, body: unknown): Prediction {
  const rows = rowsOf(body, model);
  if ('error' in rows) return rows;
  const missing = model.features.filter((f) => rows.some((r) => !(f in r)));
  if (missing.length) {
    return { error: `Failed to predict data. Error: The feature names should match those that were passed during fit.\nFeature names seen at fit time, yet now missing:\n${missing.map((m) => `- ${m}`).join('\n')}\n` };
  }
  return { predictions: rows.map((r) => predictRow(model, r)) };
}

const json = (status: number, body: unknown): HttpResult => ({ kind: 'response', res: { status, body: JSON.stringify(body), headers: { Server: 'uvicorn', 'Content-Type': 'application/json' } } });

/** Answer a request to a model server whose model file has this content. */
export function scoreHttp(modelFile: string | null, path: string, method: string, headers: Record<string, string>, body: string | undefined, stats?: StatsStore): HttpResult {
  const model = deserializeModel(modelFile);
  if (path === '/ping' || path === '/health') return model ? { kind: 'response', res: { status: 200, body: '\n', headers: { Server: 'uvicorn' } } } : json(503, { error: 'model not loaded' });
  if (path === '/metrics' && model) return { kind: 'response', res: { status: 200, body: metricsText(model, stats?.read() ?? null), headers: { Server: 'uvicorn', 'Content-Type': 'text/plain; version=0.0.4' } } };
  if (path === '/version') return { kind: 'response', res: { status: 200, body: MLFLOW_VERSION, headers: { Server: 'uvicorn' } } };
  if (path !== '/invocations') return json(404, { detail: 'Not Found' });
  if (method !== 'POST') return json(405, { detail: 'Method Not Allowed' });
  const type = (headers['content-type'] ?? (body !== undefined ? 'application/x-www-form-urlencoded' : '')).split(';')[0].trim();
  if (type !== 'application/json') {
    return json(415, { error_code: 'BAD_REQUEST', message: `This predictor only supports the following content types: Types: ['application/json']. Got '${type}'.` });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body ?? '');
  } catch (e) {
    return json(400, { error_code: 'BAD_REQUEST', message: `Invalid input. Ensure that input is a valid JSON formatted string. Error: '${(e as Error).message}'` });
  }
  const r = predict(model!, parsed);
  if ('error' in r && stats) {
    const s = stats.read() ?? { requests: 0, rows: 0, predictions: {}, sums: {} };
    s.errors = (s.errors ?? 0) + 1;
    stats.write(s);
  }
  if (!('error' in r) && stats) {
    const rows = rowsOf(parsed, model!) as Record<string, unknown>[];
    const s = stats.read() ?? { requests: 0, rows: 0, predictions: {}, sums: {} };
    s.requests++;
    s.rows += rows.length;
    for (const p of r.predictions) s.predictions[p] = (s.predictions[p] ?? 0) + 1;
    for (const row of rows) for (const f of model!.features) s.sums[f] = (s.sums[f] ?? 0) + (Number(row[f]) || 0);
    stats.write(s);
  }
  return 'error' in r ? json(400, { error_code: 'BAD_REQUEST', message: r.error }) : json(200, r);
}

/** `mlflow models serve -m /opt/ml/model -h 0.0.0.0 -p 8080` inside a container. */
export function modelServerProgram(args: string[]): Program {
  const flag = (short: string, long: string, dflt: string) => {
    const i = args.findIndex((a) => a === short || a === long);
    return i >= 0 ? (args[i + 1] ?? dflt) : dflt;
  };
  const modelDir = flag('-m', '--model-uri', '/opt/ml/model').replace(/^file:\/\//, '');
  const port = Number(flag('-p', '--port', '5000'));
  const serving = args[0] === 'models' && args[1] === 'serve';
  return {
    termExit: 0,
    start(ctx) {
      if (!serving) {
        ctx.log('stderr', `Usage: mlflow [OPTIONS] COMMAND [ARGS]...\nTry 'mlflow --help' for help.\n`);
        return { kind: 'exited', code: 2 };
      }
      const model = deserializeModel(readFile(ctx.container, `${modelDir}/model.pkl`));
      if (!model) {
        ctx.log('stderr', `mlflow.exceptions.MlflowException: Could not find an "MLmodel" configuration file at "${modelDir}"\n`);
        return { kind: 'exited', code: 1 };
      }
      ctx.log('stderr', `INFO:     Started server process [1]\nINFO:     Waiting for application startup.\nINFO:     Application startup complete.\nINFO:     Uvicorn running on http://0.0.0.0:${port} (Press CTRL+C to quit)\n`);
      return { kind: 'running', listen: [port] };
    },
    http(ctx, path, _port, req) {
      const store: StatsStore = {
        read: () => {
          const t = readFile(ctx.container, STATS_PATH);
          return t ? (JSON.parse(t) as ServingStats) : null;
        },
        write: (s) => writeFile(ctx.container, STATS_PATH, JSON.stringify(s)),
      };
      const res = scoreHttp(readFile(ctx.container, `${modelDir}/model.pkl`), path, req?.method ?? 'GET', req?.headers ?? {}, req?.body, store);
      if (res.kind === 'response') ctx.log('stdout', `INFO:     172.17.0.1:51234 - "${req?.method ?? 'GET'} ${path} HTTP/1.1" ${res.res.status}\n`);
      return res;
    },
  };
}
