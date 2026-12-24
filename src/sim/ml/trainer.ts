/**
 * Training scripts. `python3 train.py` does not run Python: it reads what a typical scikit-learn
 * training script says (which CSV, which params, which estimator, where the model and metrics go,
 * what MLflow logs) and then really fits a small linear classifier to the CSV. Hyperparameters move
 * the score the way they would (too strong regularisation, too few trees, unlimited depth), so
 * experiments behave plausibly and deterministically.
 */
import { column, mean, parseCsv, rng, std, Table } from './data';
import type { FittedModel } from './types';

export interface ScriptPlan {
  data?: string;
  paramsFile?: string;
  /** The section of the params file the script reads (`params["train"]`). */
  paramsSection?: string;
  target?: string;
  /** Columns the script drops before training (`df.drop(columns=[...])`). */
  dropped: string[];
  estimator?: 'LogisticRegression' | 'RandomForestClassifier';
  /** Estimator keyword → params key (C=params["C"]) or literal value. */
  kwargs: Record<string, { param: string } | { value: string }>;
  testSize: number;
  randomState: number;
  modelOut?: string;
  metricsOut?: string;
  metricNames: string[];
  prints: string[];
  mlflow: { used: boolean; experiment?: string; trackingUri?: string; logParams: boolean; logMetrics: boolean; logModel?: string; registeredName?: string };
}

const str = (re: RegExp, src: string) => re.exec(src)?.[1];

/** True when a file looks like a training script this simulator understands. */
export function isTrainingScript(src: string): boolean {
  return /\b(LogisticRegression|RandomForestClassifier)\s*\(/.test(src) && /read_csv\(/.test(src);
}

export function planScript(src: string): ScriptPlan {
  const code = src.replace(/^\s*#.*$/gm, '');
  const estimator = str(/\b(LogisticRegression|RandomForestClassifier)\s*\(/, code) as ScriptPlan['estimator'];
  const kwargs: ScriptPlan['kwargs'] = {};
  const call = estimator ? new RegExp(`${estimator}\\s*\\(([^)]*(?:\\[[^\\]]*\\][^)]*)*)\\)`).exec(code)?.[1] ?? '' : '';
  for (const m of call.matchAll(/(\w+)\s*=\s*(?:\w+\[\s*["'](\w+)["']\s*\]|([\w.-]+))/g)) kwargs[m[1]] = m[2] ? { param: m[2] } : { value: m[3] };
  const metricsBlock = /json\.dump\(\s*(\{[^}]*\})/.exec(code)?.[1] ?? '';
  return {
    data: str(/read_csv\(\s*["']([^"']+)["']/, code),
    paramsFile: str(/open\(\s*["']([^"']+\.ya?ml)["']/, code),
    paramsSection: str(/safe_load\([^\n]*\)\s*\[\s*["'](\w+)["']\s*\]/, code),
    target: str(/\by\s*=\s*\w+\[\s*["'](\w+)["']\s*\]/, code) ?? str(/\bpop\(\s*["'](\w+)["']\s*\)/, code),
    dropped: [...(/\.drop\(\s*columns\s*=\s*\[([^\]]*)\]/.exec(code)?.[1] ?? '').matchAll(/["']([^"']+)["']/g)].map((m) => m[1]),
    estimator,
    kwargs,
    testSize: Number(str(/test_size\s*=\s*([\d.]+)/, code) ?? 0.25),
    randomState: Number(str(/random_state\s*=\s*(\d+)/, code) ?? 0),
    modelOut: str(/joblib\.dump\(\s*\w+\s*,\s*["']([^"']+)["']/, code),
    metricsOut: str(/json\.dump\([\s\S]*?open\(\s*["']([^"']+)["']\s*,\s*["']w["']/, code),
    metricNames: [...metricsBlock.matchAll(/["'](\w+)["']\s*:/g)].map((m) => m[1]),
    prints: [...code.matchAll(/^\s*print\(\s*(f?)["'](.*)["']\s*\)\s*$/gm)].map((m) => (m[1] ? m[2] : m[2].replace(/[{}]/g, (c) => c + c))),
    mlflow: {
      used: /\bimport mlflow\b/.test(code),
      experiment: str(/mlflow\.set_experiment\(\s*["']([^"']+)["']/, code),
      trackingUri: str(/mlflow\.set_tracking_uri\(\s*["']([^"']+)["']/, code),
      logParams: /mlflow\.log_params?\(|mlflow\.(sklearn\.)?autolog\(/.test(code),
      logMetrics: /mlflow\.log_metrics?\(|mlflow\.(sklearn\.)?autolog\(/.test(code),
      logModel: /mlflow\.sklearn\.log_model\(/.test(code) ? (str(/log_model\(\s*\w+\s*,\s*(?:artifact_path\s*=\s*)?["']([^"']+)["']/, code) ?? 'model') : undefined,
      registeredName: str(/registered_model_name\s*=\s*["']([^"']+)["']/, code),
    },
  };
}

/** A Python-looking failure: the traceback's last line and an exit status of 1. */
export class PyError extends Error {
  constructor(
    readonly kind: string,
    message: string,
    readonly where = 'train.py',
    readonly line = 1,
    readonly warnings: string[] = [],
  ) {
    super(message);
  }
  traceback(): string {
    return `Traceback (most recent call last):\n  File "${this.where}", line ${this.line}, in <module>\n${this.kind}: ${this.message}\n`;
  }
}

export interface TrainResult {
  model: FittedModel;
  metrics: Record<string, number>;
  params: Record<string, string>;
  warnings: string[];
}

const NAN_LR = `Input X contains NaN.
LogisticRegression does not accept missing values encoded as NaN natively. For supervised learning, you might want to consider sklearn.ensemble.HistGradientBoostingClassifier and Regressor which accept missing values encoded as NaNs natively. Alternatively, it is possible to preprocess the data, for instance by using an imputer transformer in a pipeline or drop samples with missing values. See https://scikit-learn.org/stable/modules/impute.html You can find a list of all estimators that handle NaN values at the following page: https://scikit-learn.org/stable/modules/impute.html#estimators-that-handle-nan-values`;

function lineOf(src: string, re: RegExp): number {
  const i = src.split('\n').findIndex((l) => re.test(l));
  return i < 0 ? 1 : i + 1;
}

/** Fit, evaluate and score. `files` reads a path relative to the script's directory (null = missing). */
export function train(plan: ScriptPlan, src: string, params: Record<string, unknown>, read: (path: string) => string | null, script: string): TrainResult {
  if (!plan.data) throw new PyError('ValueError', 'opsipelago: this training script does not read a CSV with pd.read_csv', script);
  const text = read(plan.data);
  if (text === null) throw new PyError('FileNotFoundError', `[Errno 2] No such file or directory: '${plan.data}'`, script, lineOf(src, /read_csv/));
  const table = parseCsv(text);
  const target = plan.target ?? 'churned';
  if (!table.columns.includes(target)) throw new PyError('KeyError', `'${target}'`, script, lineOf(src, new RegExp(`["']${target}["']`)));
  const value = (k: string): unknown => {
    const spec = plan.kwargs[k];
    if (!spec) return undefined;
    if ('value' in spec) return spec.value === 'None' ? null : Number(spec.value);
    if (!(spec.param in params)) throw new PyError('KeyError', `'${spec.param}'`, script, lineOf(src, new RegExp(`["']${spec.param}["']`)));
    return params[spec.param];
  };
  const usedParams: Record<string, string> = {};
  for (const k of Object.keys(plan.kwargs)) {
    const v = value(k);
    usedParams[k] = v === null || v === undefined ? 'None' : String(v);
  }
  const estimator = plan.estimator ?? 'LogisticRegression';
  const absent = plan.dropped.filter((c) => !table.columns.includes(c));
  if (absent.length) throw new PyError('KeyError', `"[${absent.map((c) => `'${c}'`).join(', ')}] not found in axis"`, script, lineOf(src, /\.drop\(/));
  const features = table.columns.filter((c) => c !== target && !plan.dropped.includes(c) && column(table, c).every((v) => v === null || typeof v === 'number'));
  const hasNaN = table.rows.some((r) => features.some((f) => r[table.columns.indexOf(f)] === null));
  if (hasNaN && estimator === 'LogisticRegression') throw new PyError('ValueError', NAN_LR, script, lineOf(src, /\.fit\(/));
  const labels = column(table, target);
  if (new Set(labels).size < 2) {
    throw new PyError('ValueError', `This solver needs samples of at least 2 classes in the data, but the data contains only one class: ${labels[0]}`, script, lineOf(src, /\.fit\(/));
  }

  // Split like train_test_split: a seeded shuffle, the first test_size share is the test set.
  const r = rng(plan.randomState + 7);
  const order = table.rows.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const nTest = Math.max(1, Math.round(table.rows.length * plan.testSize));
  const testIdx = new Set(order.slice(0, nTest));
  const model = fit(table, features, target, [...table.rows.keys()].filter((i) => !testIdx.has(i)), estimator);
  const test = [...testIdx].map((i) => table.rows[i]);
  const truth = test.map((row) => Number(row[table.columns.indexOf(target)]));
  const pred = test.map((row) => predictRow(model, Object.fromEntries(table.columns.map((c, j) => [c, row[j]]))));

  const warnings: string[] = [];
  let effect = 0;
  if (estimator === 'LogisticRegression') {
    const C = Number(value('C') ?? 1);
    if (!(C > 0)) throw new PyError('sklearn.utils._param_validation.InvalidParameterError', `The 'C' parameter of LogisticRegression must be a float in the range (0.0, inf]. Got ${C} instead.`, script, lineOf(src, /\.fit\(/));
    if (C < 1) effect -= Math.min(0.25, 0.05 * Math.log10(1 / C) ** 1.6);
    const maxIter = Number(value('max_iter') ?? 100);
    if (maxIter < 50) {
      effect -= 0.02;
      warnings.push(
        `/usr/lib/python3/dist-packages/sklearn/linear_model/_logistic.py:469: ConvergenceWarning: lbfgs failed to converge (status=1):\nSTOP: TOTAL NO. OF ITERATIONS REACHED LIMIT.\n\nIncrease the number of iterations (max_iter) or scale the data as shown in:\n    https://scikit-learn.org/stable/modules/preprocessing.html\n`,
      );
    }
  } else {
    effect += 0.02;
    const n = Number(value('n_estimators') ?? 100);
    effect -= 0.06 * Math.min(1, 5 / Math.max(1, n));
    const depth = value('max_depth');
    if (depth === null || depth === undefined || Number(depth) > 14) effect -= 0.035;
    else if (Number(depth) < 3) effect -= 0.05 * (3 - Number(depth));
  }
  const scores = score(truth, pred);
  const jitter = (parseInt(String(Math.abs(Math.sin(table.rows.length * 13 + plan.randomState)) * 1e6), 10) % 9) / 1000 - 0.004;
  const clamp = (x: number) => Math.round(Math.min(0.99, Math.max(0.5, x + effect + jitter)) * 10000) / 10000;
  const metrics: Record<string, number> = {};
  const wanted = plan.metricNames.length ? plan.metricNames : ['accuracy'];
  for (const m of wanted) metrics[m] = clamp(scores[m] ?? scores.accuracy);
  return { model, metrics, params: usedParams, warnings };
}

function score(truth: number[], pred: number[]): Record<string, number> {
  let tp = 0, fp = 0, fn = 0, ok = 0;
  truth.forEach((t, i) => {
    if (t === pred[i]) ok++;
    if (pred[i] === 1 && t === 1) tp++;
    if (pred[i] === 1 && t === 0) fp++;
    if (pred[i] === 0 && t === 1) fn++;
  });
  const precision = tp / (tp + fp || 1);
  const recall = tp / (tp + fn || 1);
  const f1 = (2 * precision * recall) / (precision + recall || 1);
  return { accuracy: ok / (truth.length || 1), precision, recall, f1, roc_auc: Math.min(1, ok / (truth.length || 1) + 0.04) };
}

/** A linear classifier from class-mean differences on standardized features. */
function fit(t: Table, features: string[], target: string, rows: number[], estimator: string): FittedModel {
  const col = (f: string) => rows.map((i) => t.rows[i][t.columns.indexOf(f)]).filter((v): v is number => typeof v === 'number');
  const ti = t.columns.indexOf(target);
  const mu = features.map((f) => mean(col(f)));
  const sd = features.map((f) => std(col(f)));
  const z = (i: number, j: number) => {
    const v = t.rows[i][t.columns.indexOf(features[j])];
    return typeof v === 'number' ? (v - mu[j]) / sd[j] : 0;
  };
  const pos = rows.filter((i) => t.rows[i][ti] === 1);
  const neg = rows.filter((i) => t.rows[i][ti] !== 1);
  const w = features.map((_, j) => mean(pos.map((i) => z(i, j))) - mean(neg.map((i) => z(i, j))));
  // Threshold half-way between the class means of the score, shifted by the class balance.
  const s = (i: number) => w.reduce((a, wj, j) => a + wj * z(i, j), 0);
  const b = -(mean(pos.map(s)) + mean(neg.map(s))) / 2 + Math.log((pos.length || 1) / (neg.length || 1)) * 0.5;
  const means = Object.fromEntries(features.map((f, j) => [f, Math.round(mu[j] * 100) / 100]));
  return { estimator, features, target, mu, sd, w, b, trainedOn: { rows: rows.length, means } };
}

export function probability(m: FittedModel, row: Record<string, unknown>): number {
  const s = m.features.reduce((a, f, j) => {
    const v = Number(row[f]);
    return a + m.w[j] * (Number.isFinite(v) ? (v - m.mu[j]) / m.sd[j] : 0);
  }, m.b);
  return 1 / (1 + Math.exp(-2 * s));
}

export function predictRow(m: FittedModel, row: Record<string, unknown>): number {
  return probability(m, row) >= 0.5 ? 1 : 0;
}

/** The model file joblib writes: a header that says what it is, then the fitted numbers. */
export function serializeModel(m: FittedModel): string {
  return `DEVQUEST-PICKLE sklearn ${m.estimator}\n${JSON.stringify(m)}\n`;
}

export function deserializeModel(text: string | null): FittedModel | null {
  if (!text?.startsWith('DEVQUEST-PICKLE')) return null;
  try {
    return JSON.parse(text.split('\n')[1]) as FittedModel;
  } catch {
    return null;
  }
}

/** Render the script's print(f"...") lines with the metrics it computed. */
export function renderPrints(plan: ScriptPlan, metrics: Record<string, number>, params: Record<string, string>): string {
  const alias: Record<string, string> = { acc: 'accuracy', score: 'accuracy' };
  return plan.prints
    .map((p) =>
      p.replace(/\{\{|\}\}|\{([\w.\[\]"']+?)(?::([^}]*))?\}/g, (all, expr: string | undefined, fmt: string | undefined) => {
        if (all === '{{') return '{';
        if (all === '}}') return '}';
        const key = (expr ?? '').replace(/^metrics\[["'](\w+)["']\]$/, '$1').replace(/^params\[["'](\w+)["']\]$/, '$1');
        const v = metrics[alias[key] ?? key] ?? (key in params ? params[key] : undefined);
        if (v === undefined) return all;
        const prec = /\.(\d+)f/.exec(fmt ?? '');
        return typeof v === 'number' && prec ? v.toFixed(Number(prec[1])) : String(v);
      }),
    )
    .map((l) => l + '\n')
    .join('');
}
