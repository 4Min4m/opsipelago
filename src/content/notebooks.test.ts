import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { NotebookSession } from '../game/notebook';
import { packagesImported, PyNamespace, python, setPyodideLoader, type Pyodide } from '../py/runtime';
import { lessons } from './index';

/**
 * Notebook missions run real Python (Pyodide from public/pyodide/, put there by
 * `node scripts/fetch-pyodide.mjs`). Without it these tests are skipped locally; CI sets
 * REQUIRE_PYODIDE=1 so a missing download fails instead of hiding content bugs.
 */
const dir = resolve('public/pyodide');
const available = existsSync(resolve(dir, 'pyodide.asm.wasm'));
if (!available && process.env.REQUIRE_PYODIDE) throw new Error('public/pyodide is missing: run `node scripts/fetch-pyodide.mjs` first');

// The first import of a large package (scikit-learn, pandas, matplotlib) takes 4–6 s on a CI runner, over Vitest's
// 5 s default, so every test that runs Python gets a longer limit.
const PY_TIMEOUT = 60_000;

const notebooks = lessons.flatMap((l) => l.missions.filter((m) => m.notebook).map((m) => [`${l.id} / ${m.id}`, m] as const));

describe.skipIf(!available)('Python runtime', () => {
  beforeAll(async () => {
    setPyodideLoader(async () => {
      const { loadPyodide } = (await import('pyodide')) as unknown as { loadPyodide(o: { indexURL: string }): Promise<Pyodide> };
      return loadPyodide({ indexURL: dir + '/' });
    });
    await python(['numpy', 'pandas', 'scikit-learn', 'matplotlib']);
  }, 120_000);

  it('runs cells like a notebook: output, last value, errors, persistent variables', async () => {
    const ns = new PyNamespace(await python());
    expect(ns.run('x = 21\nprint("hi")\nx * 2')).toEqual({ stdout: 'hi\n', stderr: '', value: '42', images: [] });
    expect(ns.run('x + 1').value).toBe('22');
    expect(ns.run('y = 1').value).toBeUndefined();
    const err = ns.run('def f():\n    return 1 / 0\nf()');
    expect(err.error).toMatch(/^Traceback \(most recent call last\):\n/);
    expect(err.error).toContain('File "<cell>", line 3');
    expect(err.error).toMatch(/ZeroDivisionError: division by zero\n$/);
    expect(err.error).not.toContain('__dq_');
    expect(ns.run('import sys; print("warn", file=sys.stderr)').stderr).toBe('warn\n');
    expect(ns.run('if True print(1)').error).toContain('SyntaxError');
    // A chained exception shows its last traceback only.
    const chained = ns.run('try:\n    {}["a"]\nexcept KeyError as e:\n    raise ValueError("no a") from e');
    expect(chained.error?.match(/Traceback/g)).toHaveLength(1);
    expect(chained.error).toMatch(/ValueError: no a\n$/);
    // Namespaces are separate.
    expect(new PyNamespace(await python()).run('x').error).toContain("NameError: name 'x' is not defined");
  }, PY_TIMEOUT);

  it('evaluates checks safely and reads files', async () => {
    const ns = new PyNamespace(await python(['pandas']));
    ns.writeFiles({ '/data/t.csv': 'a,b\n1,2\n3,4\n' });
    ns.run('import pandas as pd\ndf = pd.read_csv("/data/t.csv")');
    expect(ns.check('df.shape == (2, 2)')).toBe(true);
    expect(ns.check('df.shape == (3, 2)')).toBe(false);
    expect(ns.check('undefined_name > 1')).toBe(false);
    expect(ns.run('df').html).toContain('<table');
  }, PY_TIMEOUT);

  it('finds the self-hosted packages a cell imports', () => {
    expect(packagesImported('import numpy as np\nfrom sklearn.linear_model import X\nimport os, matplotlib.pyplot as plt\n# import pandas')).toEqual(['numpy', 'scikit-learn', 'matplotlib']);
    expect(packagesImported('x = 1')).toEqual([]);
  });

  it('renders matplotlib figures as PNG', async () => {
    const ns = new PyNamespace(await python(['matplotlib']));
    const r = ns.run('import matplotlib.pyplot as plt\nplt.plot([1, 2, 3], [2, 4, 1])\nplt.title("t")');
    expect(r.error).toBeUndefined();
    expect(r.images).toHaveLength(1);
    expect(r.images[0].startsWith('iVBORw0KGgo')).toBe(true);
    expect(ns.run('1').images).toEqual([]);
    // plt.show() draws the figure without a warning about the backend, as in Jupyter.
    const shown = ns.run('plt.plot([1, 2])\nplt.show()');
    expect(shown.stderr).toBe('');
    expect(shown.images).toHaveLength(1);
  }, PY_TIMEOUT);

  describe.each(notebooks)('notebook mission %s', (_name, mission) => {
    it('starts unsolved, also after its starter cells', async () => {
      const s = await NotebookSession.create(mission);
      for (const cell of mission.notebook?.cells ?? []) expect((await s.run(cell)).result.error, cell).toBeUndefined();
      expect(s.check().passed).toBe(false);
    }, PY_TIMEOUT);

    it('is solved by its reference cells within par, without errors', async () => {
      const s = await NotebookSession.create(mission);
      for (const cell of mission.solution) {
        const { result } = await s.run(cell);
        expect(result.error, cell).toBeUndefined();
        expect(result.stderr, cell).toBe('');
      }
      expect(s.status).toBe('passed');
      expect(s.stats.failedChecks).toBe(0);
      expect(mission.solution.length).toBeLessThanOrEqual(mission.par);
    }, PY_TIMEOUT);

    it('offers its reference cells as a walkthrough to a stuck learner', async () => {
      const s = await NotebookSession.create(mission);
      expect(s.walkthroughAvailable).toBe(false);
      s.check();
      s.check();
      expect(s.walkthroughAvailable).toBe(true);
      expect(s.showWalkthrough()).toEqual(mission.solution);
      expect(s.stats.walkthrough).toBe(true);
    }, PY_TIMEOUT);
  });
});
