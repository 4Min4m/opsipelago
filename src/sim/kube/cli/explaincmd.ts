/** `kubectl explain RESOURCE[.FIELD…] [--recursive]`. */
import { explain, ExplainError } from '../explain';
import { KCtx, KubectlError, parseFlags, resolveResource } from './common';

export function kubectlExplain(k: KCtx, argv: string[]): number {
  const f = parseFlags('explain', argv, { bool: ['recursive'], value: ['api-version', 'output', 'o'], alias: { o: 'output' } });
  const what = f.args[0];
  if (!what) throw new KubectlError("error: You must specify the type of resource to explain. Use \"kubectl api-resources\" for a complete list of supported resources.\n\nSee 'kubectl explain -h' for help and examples");
  if (f.args.length > 1) throw new KubectlError("error: We accept only this format: explain RESOURCE\n\nSee 'kubectl explain -h' for help and examples");
  const [word, ...path] = what.split('.');
  const res = resolveResource(word);
  try {
    k.out(explain(res.kind, path.filter(Boolean), !!f.flags.recursive));
  } catch (e) {
    if (e instanceof ExplainError) throw new KubectlError(e.message);
    throw e;
  }
  return 0;
}
