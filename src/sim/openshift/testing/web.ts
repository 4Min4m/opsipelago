/** A small Node.js shop on GitHub and a project for it, for the tests of builds and pipelines. */
import '../../../game/packs/kube';
import { buildInitialState } from '../../../game/initialState';
import type { InitialStateSpec } from '../../../game/types';
import { createShell } from '../../index';
import type { SimState } from '../../state';

export const WEB = 'https://github.com/shop/web.git';
export const REG = 'image-registry.openshift-image-registry.svc:5000';

const files = (o: { say?: string; deps?: Record<string, string>} = {}) => ({
  'package.json': JSON.stringify({ name: 'web', version: '1.0.0', scripts: { start: 'node server.js', test: 'jest' }, dependencies: o.deps ?? { express: '^4.19.2' } }, null, 2),
  'server.js': `const express = require('express');\nconst app = express();\napp.get('/', (req, res) => res.send('${o.say ?? 'hello from web'}\\n'));\napp.listen(8080, () => console.log('listening on 8080'));\n`,
});

export interface World {
  state: SimState;
  run: (line: string) => { code: number; out: string; err: string; all: string };
}

export function world(o: Parameters<typeof files>[0] & { home?: Record<string, string>; spec?: InitialStateSpec; more?: Record<string, string> } = {}): World {
  const state = buildInitialState({
    openshift: { login: 'developer' },
    gitHosted: [{ url: WEB, branch: 'main', files: { ...files(o), ...(o.more ?? {}) } }],
    files: Object.fromEntries(Object.entries(o.home ?? {}).map(([k, v]) => [`/home/student/${k}`, v])),
    ...(o.spec ?? {}),
  });
  const shell = createShell(state);
  const run = (line: string) => {
    const r = shell.run(line, '');
    const pick = (s: 'stdout' | 'stderr') => r.output.filter((c) => (s === 'stdout') === (c.stream === 'stdout')).map((c) => c.text).join('');
    return { code: r.exitCode, out: pick('stdout'), err: pick('stderr'), all: r.output.map((c) => c.text).join('') };
  };
  run('oc new-project shop');
  return { state, run };
}
