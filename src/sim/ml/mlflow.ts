/** The `mlflow` CLI: experiments, runs, artifacts and models against MLFLOW_TRACKING_URI. */
import type { CommandContext, CommandDef } from '../shell/types';
import { stamp } from './log';
import { predict } from './serve';
import { runJson } from './server';
import { createExperiment, experimentByName, artifactRoot, findRun, MLFLOW_VERSION, openStore, resolveModelUri, storeRef } from './tracking';
import { deserializeModel } from './trainer';
import type { TrackingStore } from './types';

const USAGE = `Usage: mlflow [OPTIONS] COMMAND [ARGS]...
Try 'mlflow --help' for help.
`;

const HELP = `Usage: mlflow [OPTIONS] COMMAND [ARGS]...

Options:
  --version  Show the version and exit.
  --help     Show this message and exit.

Commands:
  artifacts    Upload, list, and download artifacts from an MLflow...
  experiments  Manage experiments.
  models       Deploy MLflow models locally.
  runs         Manage runs.
  server       Run the MLflow tracking server.
  ui           Launch the MLflow tracking UI for local viewing of run...
`;

/** tabulate's "simple" format, as the mlflow CLI prints tables. */
export function table(headers: string[], rows: string[][]): string {
  const w = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(w[i]))).join('  ') + '\n';
  return line(headers) + line(w.map((n) => '-'.repeat(n))) + rows.map(line).join('');
}

function opt(args: string[], ...names: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    for (const n of names) {
      if (args[i] === n) return args[i + 1];
      if (args[i].startsWith(n + '=')) return args[i].slice(n.length + 1);
    }
  }
  return undefined;
}

function missing(ctx: CommandContext, cmd: string, name: string): number {
  ctx.err(`Usage: mlflow ${cmd} [OPTIONS]\nTry 'mlflow ${cmd} --help' for help.\n\nError: Missing option '${name}'.\n`);
  return 2;
}

function store(ctx: CommandContext): { s: TrackingStore; root: string } | null {
  const ref = storeRef(ctx.env.MLFLOW_TRACKING_URI, ctx.state.cwd);
  if ('error' in ref) {
    ctx.err(`mlflow.exceptions.MlflowException: ${ref.error}\n`);
    return null;
  }
  const s = openStore(ctx.state, ref, (p) => ctx.vfs.exists(p));
  if (!s) {
    const [host, port] = (ref as { key: string }).key.split(':');
    ctx.err(`mlflow.exceptions.MlflowException: API request to ${(ref as { url: string }).url}/api/2.0/mlflow/experiments/search failed with exception HTTPConnectionPool(host='${host}', port=${port}): Max retries exceeded with url: /api/2.0/mlflow/experiments/search (Caused by NewConnectionError('<urllib3.connection.HTTPConnection object at 0x7f3c2a1b5e50>: Failed to establish a new connection: [Errno 111] Connection refused'))\n`);
    return null;
  }
  return { s, root: artifactRoot(ref) };
}

function experiments(ctx: CommandContext, args: string[]): number {
  const sub = args[0];
  if (sub === 'search' || sub === 'list') {
    const st = store(ctx);
    if (!st) return 1;
    const view = opt(args, '--view', '-v') ?? 'active_only';
    const exps = st.s.experiments.filter((e) => view === 'all' || (view === 'deleted_only' ? e.lifecycle === 'deleted' : e.lifecycle === 'active'));
    ctx.out(table(['Experiment Id', 'Name', 'Artifact Location'], exps.map((e) => [e.id, e.name, e.artifactLocation])));
    return 0;
  }
  if (sub === 'create') {
    const name = opt(args, '--experiment-name', '-n');
    if (!name) return missing(ctx, 'experiments create', '--experiment-name');
    const st = store(ctx);
    if (!st) return 1;
    if (experimentByName(st.s, name)) {
      ctx.err(`mlflow.exceptions.MlflowException: Experiment '${name}' already exists.\n`);
      return 1;
    }
    const e = createExperiment(st.s, name, st.root, ctx.state.clock);
    ctx.out(`Created experiment '${name}' with id ${e.id}\n`);
    return 0;
  }
  if (sub === 'delete') {
    const id = opt(args, '--experiment-id', '-x');
    if (!id) return missing(ctx, 'experiments delete', '--experiment-id');
    const st = store(ctx);
    if (!st) return 1;
    const e = st.s.experiments.find((x) => x.id === id);
    if (!e) {
      ctx.err(`mlflow.exceptions.MlflowException: No Experiment with id=${id} exists\n`);
      return 1;
    }
    e.lifecycle = 'deleted';
    ctx.out(`Experiment with ID ${id} has been deleted.\n`);
    return 0;
  }
  ctx.err(`opsipelago: mlflow experiments ${sub ?? ''} is not simulated (search, create, delete)\n`);
  return 2;
}

function runs(ctx: CommandContext, args: string[]): number {
  const sub = args[0];
  if (sub === 'list') {
    const id = opt(args, '--experiment-id');
    if (!id) return missing(ctx, 'runs list', '--experiment-id');
    const st = store(ctx);
    if (!st) return 1;
    if (!st.s.experiments.some((e) => e.id === id)) {
      ctx.err(`mlflow.exceptions.MlflowException: No Experiment with id=${id} exists\n`);
      return 1;
    }
    const rs = st.s.runs.filter((r) => r.experimentId === id && r.lifecycle !== 'deleted').sort((a, b) => b.start - a.start);
    ctx.out(table(['Date', 'Name', 'ID'], rs.map((r) => [stamp(r.start).replace(/\//g, '-'), r.name, r.id])));
    return 0;
  }
  if (sub === 'describe') {
    const id = opt(args, '--run-id');
    if (!id) return missing(ctx, 'runs describe', '--run-id');
    const st = store(ctx);
    if (!st) return 1;
    const r = findRun(st.s, id);
    if (!r) {
      ctx.err(`mlflow.exceptions.MlflowException: Run '${id}' not found\n`);
      return 1;
    }
    const j = runJson(r);
    const flat = {
      info: j.info,
      data: { metrics: r.metrics, params: r.params, tags: r.tags },
      inputs: { dataset_inputs: [] },
    };
    ctx.out(JSON.stringify(flat, null, 2) + '\n');
    return 0;
  }
  ctx.err(`opsipelago: mlflow runs ${sub ?? ''} is not simulated (list, describe)\n`);
  return 2;
}

function artifacts(ctx: CommandContext, args: string[]): number {
  const sub = args[0];
  const id = opt(args, '--run-id', '-r');
  if (sub !== 'list' && sub !== 'download') {
    ctx.err(`opsipelago: mlflow artifacts ${sub ?? ''} is not simulated (list, download)\n`);
    return 2;
  }
  if (!id) return missing(ctx, `artifacts ${sub}`, '--run-id');
  const st = store(ctx);
  if (!st) return 1;
  const r = findRun(st.s, id);
  if (!r) {
    ctx.err(`mlflow.exceptions.MlflowException: Run '${id}' not found\n`);
    return 1;
  }
  const prefix = (opt(args, '--artifact-path', '-a') ?? '').replace(/\/$/, '');
  const under = Object.keys(r.artifacts).filter((p) => !prefix || p === prefix || p.startsWith(prefix + '/'));
  if (sub === 'list') {
    const level = new Map<string, boolean>();
    for (const p of under) {
      const rest = prefix ? p.slice(prefix.length + 1) : p;
      const head = rest.split('/')[0];
      level.set((prefix ? prefix + '/' : '') + head, rest.includes('/'));
    }
    const list = [...level].sort().map(([path, dir]) => (dir ? { path, is_dir: true } : { path, is_dir: false, file_size: r.artifacts[path].length }));
    ctx.out(JSON.stringify(list, null, 2) + '\n');
    return 0;
  }
  const dst = ctx.resolve(opt(args, '--dst-path', '-d') ?? '.');
  for (const p of under) {
    const abs = `${dst === '/' ? '' : dst}/${p}`;
    ctx.vfs.mkdir(abs.replace(/\/[^/]+$/, ''), { parents: true });
    ctx.vfs.writeFile(abs, r.artifacts[p]);
  }
  ctx.out(`${dst === '/' ? '' : dst}/${prefix}\n`);
  return 0;
}

function models(ctx: CommandContext, args: string[]): number {
  const sub = args[0];
  if (sub === 'serve') {
    ctx.err('opsipelago: `mlflow models serve` runs in the foreground, which this terminal cannot do; build an image with `mlflow models build-docker` and `docker run -d` it\n');
    return 2;
  }
  if (sub !== 'build-docker' && sub !== 'predict') {
    ctx.err(`opsipelago: mlflow models ${sub ?? ''} is not simulated (build-docker, predict)\n`);
    return 2;
  }
  const uri = opt(args, '--model-uri', '-m');
  if (!uri) return missing(ctx, `models ${sub}`, '--model-uri');
  const st = store(ctx);
  if (!st) return 1;
  const found = resolveModelUri(st.s, uri);
  if ('error' in found) {
    ctx.err(`mlflow.exceptions.MlflowException: ${found.error}\n`);
    return 1;
  }
  const files = Object.entries(found.run.artifacts).filter(([p]) => p.startsWith(found.path + '/'));
  if (sub === 'predict') {
    const input = opt(args, '--input-path', '-i');
    if (!input) return missing(ctx, 'models predict', '--input-path');
    const type = opt(args, '--content-type', '-t') ?? 'json';
    if (type !== 'json') {
      ctx.err(`opsipelago: mlflow models predict -t ${type} is not simulated (json)\n`);
      return 2;
    }
    let text: string;
    try {
      text = ctx.vfs.readFile(ctx.resolve(input));
    } catch {
      ctx.err(`FileNotFoundError: [Errno 2] No such file or directory: '${input}'\n`);
      return 1;
    }
    const model = deserializeModel(files.find(([p]) => p.endsWith('/model.pkl'))?.[1] ?? null)!;
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch (e) {
      ctx.err(`mlflow.exceptions.MlflowException: Invalid input. Ensure that input is a valid JSON formatted string. Error: '${(e as Error).message}'\n`);
      return 1;
    }
    const r = predict(model, body);
    if ('error' in r) {
      ctx.err(`mlflow.exceptions.MlflowException: ${r.error}\n`);
      return 1;
    }
    ctx.out(JSON.stringify(r).replace(/,/g, ', ').replace(/:/g, ': ') + '\n');
    return 0;
  }
  const name = opt(args, '--name', '-n') ?? 'mlflow-pyfunc-servable';
  if (!ctx.state.docker) {
    ctx.err('docker: command not found\nmlflow.exceptions.MlflowException: Docker is required to build an image, but `docker` was not found.\n');
    return 1;
  }
  const dir = `/tmp/mlflow-build-${found.run.id.slice(0, 8)}`;
  ctx.vfs.mkdir(`${dir}/model_dir/model`, { parents: true });
  for (const [p, content] of files) ctx.vfs.writeFile(`${dir}/model_dir/model/${p.slice(found.path.length + 1)}`, content);
  ctx.vfs.writeFile(
    `${dir}/Dockerfile`,
    `FROM python:3.12-slim\nRUN pip install mlflow==${MLFLOW_VERSION} scikit-learn==1.5.2\nCOPY model_dir/model /opt/ml/model\nENV MLFLOW_DISABLE_ENV_CREATION=true\nEXPOSE 8080\nCMD ["mlflow", "models", "serve", "-m", "/opt/ml/model", "-h", "0.0.0.0", "-p", "8080", "--env-manager", "local"]\n`,
  );
  ctx.note(`${stamp(ctx.state.clock)} INFO mlflow.models.flavor_backend_registry: Selected backend for flavor 'python_function'\n${stamp(ctx.state.clock)} INFO mlflow.pyfunc.backend: Building docker image with name ${name}\n`);
  const code = ctx.shell.exec(['docker', 'build', '-q', '-t', name, dir]);
  ctx.vfs.remove(dir, { recursive: true });
  return code;
}

export const mlflow: CommandDef = {
  name: 'mlflow',
  summary: 'MLflow tracking, registry and model tools',
  run(ctx) {
    const [cmd, ...rest] = ctx.args;
    if (cmd === '--version') {
      ctx.out(`mlflow, version ${MLFLOW_VERSION}\n`);
      return 0;
    }
    if (cmd === '--help' || cmd === undefined) {
      (cmd ? ctx.out : ctx.err)(cmd ? HELP : USAGE);
      return cmd ? 0 : 2;
    }
    switch (cmd) {
      case 'experiments':
        return experiments(ctx, rest);
      case 'runs':
        return runs(ctx, rest);
      case 'artifacts':
        return artifacts(ctx, rest);
      case 'models':
        return models(ctx, rest);
      case 'server':
      case 'ui': {
        const uri = ctx.env.MLFLOW_TRACKING_URI;
        ctx.err(`opsipelago: \`mlflow ${cmd}\` runs in the foreground, which this terminal cannot do${uri?.startsWith('http') ? `; the team's tracking server is ${uri}` : ''}\n`);
        return 2;
      }
    }
    ctx.err(`${USAGE}\nError: No such command '${cmd}'.\n`);
    return 2;
  },
};
