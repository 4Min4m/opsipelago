import { describe, expect, it } from 'vitest';
import { GroovyError, parseGroovy, runBlock, type Interp, type Scope, type Value } from './groovy';

/** Runs a script; `echo` collects its argument, `def`s land in the scope. */
function run(src: string): { out: string[]; vars: Record<string, Value> } {
  const out: string[] = [];
  const scope: Scope = { vars: new Map() };
  const interp: Interp = {
    global(name) {
      throw new Error(`No such property: ${name}`);
    },
    setGlobal(name, value) {
      scope.vars.set(name, value);
    },
    call(name, args, _closure, s) {
      if (name !== 'echo') throw new Error(`no ${name}`);
      out.push(String(runBlock({ stmts: [{ k: 'expr', e: args[0].value, pos: args[0].value.pos }] as never, pos: args[0].value.pos, end: args[0].value.pos }, s, interp)));
      return null;
    },
  };
  runBlock(parseGroovy(src), scope, interp);
  return { out, vars: Object.fromEntries(scope.vars) };
}

describe('the Groovy subset', () => {
  it('interpolates GStrings but not single-quoted strings', () => {
    expect(run('def n = 3\ndef a = "n=${n} and $n"\ndef b = \'n=${n}\'').vars).toMatchObject({ a: 'n=3 and 3', b: 'n=${n}' });
  });

  it('evaluates closures, list and map methods, the Elvis and safe-navigation operators', () => {
    const v = run(
      "def xs = [3, 1, 2].collect { it * 2 }.sort()\ndef m = [env: 'prod', n: 2]\ndef e = m.missing ?: 'none'\ndef s = m?.env?.toUpperCase()\ndef f = xs.findAll { x -> x > 2 }.join(',')\ndef t = 'v1.2.3'.replaceAll('v', '').tokenize('.')",
    ).vars;
    expect(v).toMatchObject({ xs: [2, 4, 6], e: 'none', s: 'PROD', f: '4,6', t: ['1', '2', '3'] });
  });

  it('runs if/else, for-in loops and try/catch', () => {
    const v = run("def total = 0\nfor (i in [1, 2, 3]) {\n  if (i == 2) { total += 10 } else { total += i }\n}\ndef caught = 'no'\ntry {\n  error('boom')\n} catch (err) {\n  caught = 'yes'\n}").vars;
    expect(v).toMatchObject({ total: 14, caught: 'yes' });
  });

  it('reports syntax errors with a position', () => {
    expect(() => parseGroovy("def x = 'unclosed")).toThrow(GroovyError);
    try {
      parseGroovy('stage {\n  steps { echo "x" }\n  }\n}');
    } catch (e) {
      expect((e as GroovyError).pos.line).toBe(4);
    }
  });
});
