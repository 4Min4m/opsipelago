/**
 * Real Python (CPython compiled to WebAssembly by Pyodide), self-hosted in `public/pyodide/` by
 * `scripts/fetch-pyodide.mjs`. Loaded lazily and once per page, only when a notebook mission opens.
 * Cells run in a namespace that persists between cells; each run returns what a notebook shows:
 * stdout, stderr, the value of the last expression, the traceback of an error, and matplotlib figures.
 */
import config from '../../scripts/pyodide-packages.json';
import { HELPERS } from './helpers';
import { NETWORK, REQUESTS } from './network';
import { PSYCOPG } from './psycopg';

/** The part of the Pyodide API the app uses (structural, so tests can load Pyodide their own way). */
export interface Pyodide {
  runPython(code: string, options?: { globals?: unknown }): unknown;
  loadPackage(names: string | string[], options?: { messageCallback?: (msg: string) => void; errorCallback?: (msg: string) => void }): Promise<unknown>;
  globals: { get(name: string): unknown };
  FS: { writeFile(path: string, data: string): void; mkdirTree(path: string): void };
  toPy(value: unknown): unknown;
}

export interface CellResult {
  stdout: string;
  stderr: string;
  /** repr() of the last expression, when it is not None. */
  value?: string;
  /** HTML for values that have one (pandas DataFrames). */
  html?: string;
  /** The traceback, trimmed to the learner's code. */
  error?: string;
  /** PNG images (base64) of the matplotlib figures the cell drew. */
  images: string[];
}

export type PyodideLoader = () => Promise<Pyodide>;

/** In the browser: import the self-hosted `pyodide.mjs` next to the app. */
const browserLoader: PyodideLoader = async () => {
  const base = new URL(`${import.meta.env.BASE_URL}pyodide/`, window.location.origin).href;
  const mod = (await import(/* @vite-ignore */ `${base}pyodide.mjs`)) as { loadPyodide(options: { indexURL: string }): Promise<Pyodide> };
  return mod.loadPyodide({ indexURL: base });
};

let loader: PyodideLoader = browserLoader;
let instance: Promise<Pyodide> | null = null;
const loaded = new Set<string>();

/** Tests (Node) load Pyodide from the files on disk instead. */
export function setPyodideLoader(l: PyodideLoader): void {
  loader = l;
  instance = null;
  loaded.clear();
}

/** Where the modules we wrote ourselves live in Python's file system. */
const MODULES = '/lib/opsipelago';

/** The packages a notebook may ask for (what the build put next to the app). */
export const AVAILABLE_PACKAGES: readonly string[] = config.packages;

/** Start Pyodide (once) and load the packages; `onStatus` gets short progress lines for the UI. */
export async function python(packages: readonly string[] = [], onStatus?: (line: string) => void): Promise<Pyodide> {
  if (!instance) {
    onStatus?.('Starting Python (the first time downloads about 10 MB)…');
    instance = loader().then((py) => {
      py.runPython(HELPERS);
      py.runPython(NETWORK);
      for (const [path, text] of Object.entries(PSYCOPG)) {
        py.FS.mkdirTree(`${MODULES}/${path.replace(/\/[^/]*$/, '')}`);
        py.FS.writeFile(`${MODULES}/${path}`, text);
      }
      py.runPython(`import sys\nsys.path.append('${MODULES}')`);
      return py;
    });
    instance.catch(() => {
      instance = null;
    });
  }
  const py = await instance;
  const missing = packages.filter((p) => !loaded.has(p));
  if (missing.length) {
    onStatus?.(`Loading ${missing.join(', ')}…`);
    await py.loadPackage([...missing], { messageCallback: () => {}, errorCallback: () => {} });
    if (missing.includes('requests')) py.runPython(REQUESTS);
    for (const p of missing) loaded.add(p);
  }
  return py;
}

/** Import names of the self-hosted packages → their Pyodide package names. */
const IMPORTS: Record<string, string> = { numpy: 'numpy', pandas: 'pandas', sklearn: 'scikit-learn', matplotlib: 'matplotlib', scipy: 'scipy', requests: 'requests', urllib3: 'requests' };

/** The self-hosted packages a piece of code imports (so `import matplotlib` in any cell just works). */
export function packagesImported(code: string): string[] {
  const found = new Set<string>();
  for (const m of code.matchAll(/^\s*(?:import\s+([\w.]+(?:\s*,\s*[\w.]+)*)|from\s+([\w.]+)\s+import)/gm)) {
    for (const name of (m[1] ?? m[2]).split(',')) {
      const pkg = IMPORTS[name.trim().split('.')[0]];
      if (pkg) found.add(pkg);
    }
  }
  return [...found];
}

/** The machine behind a notebook: a call with JSON arguments, answered at once (`pyCall` in `src/sim/pyhost.ts`). */
export type Bridge = (name: string, json: string) => string;

/** A notebook's state: its own namespace in the shared interpreter. */
export class PyNamespace {
  private ns: unknown;

  constructor(
    private readonly py: Pyodide,
    private readonly bridge: Bridge | null = null,
  ) {
    this.ns = (py.globals.get('__dq_new_namespace') as () => unknown)();
  }

  /** Put files into the in-memory file system (datasets for pandas.read_csv). */
  writeFiles(files: Record<string, string>): void {
    for (const [path, content] of Object.entries(files)) {
      this.py.FS.mkdirTree(path.replace(/\/[^/]*$/, '') || '/');
      this.py.FS.writeFile(path, content);
    }
  }

  /** The interpreter is shared: before our code runs, the network is the one of our machine (or none). */
  private use(): void {
    (this.py.globals.get('__dq_use') as (b: Bridge | null) => void)(this.bridge);
  }

  run(code: string): CellResult {
    this.use();
    const run = this.py.globals.get('__dq_run') as (src: string, ns: unknown) => { toJs(o: { dict_converter: typeof Object.fromEntries }): CellResult; destroy(): void };
    const proxy = run(code, this.ns);
    const result = proxy.toJs({ dict_converter: Object.fromEntries });
    proxy.destroy();
    return { stdout: result.stdout, stderr: result.stderr, images: [...result.images], ...(result.value != null ? { value: result.value } : {}), ...(result.html ? { html: result.html } : {}), ...(result.error ? { error: result.error } : {}) };
  }

  /** Evaluate a check expression: true when it evaluates to something truthy without raising. */
  check(expr: string): boolean {
    this.use();
    const check = this.py.globals.get('__dq_check') as (expr: string, ns: unknown) => boolean;
    return check(expr, this.ns) === true;
  }
}
