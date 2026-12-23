import { useState } from 'react';
import { importGitObjects, repoName, type RouteTls } from '../../../../sim/openshift/console/forms';
import { Alert, Card, Check, Kind, Pick, Text, type Ctx } from './common';
import { collection, NAME, NeedProject, TlsFields } from './Forms';

interface Found {
  key: string;
  docker: boolean;
  language?: string;
  builder?: string;
}

const secret = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');

/** "Import from Git": source code to a running application, with a BuildConfig between them. */
export function ImportGit({ ctx, onCreateProject }: { ctx: Ctx; onCreateProject: () => void }) {
  const p = ctx.p;
  const builders = p.builders as { name: string; title: string; tags: string[] }[];
  const [url, setUrl] = useState('');
  const [ref, setRef] = useState('');
  const [dir, setDir] = useState('/');
  const [found, setFound] = useState<Found>();
  const [problem, setProblem] = useState('');
  const [strategy, setStrategy] = useState<'source' | 'docker'>('source');
  const [builder, setBuilder] = useState('');
  const [tag, setTag] = useState('');
  const [application, setApplication] = useState('');
  const [name, setName] = useState('');
  const [targetPort, setTargetPort] = useState('');
  const [createRoute, setCreateRoute] = useState(true);
  const [tls, setTls] = useState<RouteTls>({ secure: false, termination: '', insecure: '' });
  const [env, setEnv] = useState<{ name: string; value: string }[]>([]);
  const [error, setError] = useState('');
  const ns = p.scope;
  if (!ns) return <NeedProject ctx={ctx} onCreateProject={onCreateProject} />;
  const key = JSON.stringify([url.trim(), ref.trim(), dir.trim()]);
  const choose = (b: string) => {
    setBuilder(b);
    setTag(builders.find((x) => x.name === b)?.tags[0] ?? '');
  };
  const read = () => {
    if (!url.trim() || found?.key === key) return;
    const q = new URLSearchParams({ url: url.trim(), ref: ref.trim(), dir: dir.trim() });
    const r = ctx.api('GET', `/api/console/git?${q}`, undefined, { read: true });
    const d = (r.ok ? r.data : { error: r.error }) as Found & { error?: string };
    setFound(undefined);
    setProblem(d.error ?? '');
    if (d.error) return;
    setFound({ ...d, key });
    setStrategy(d.docker ? 'docker' : 'source');
    choose(d.builder ?? '');
    if (!name) {
      setName(repoName(url));
      setApplication(`${repoName(url)}-app`);
    }
  };
  const ready = found?.key === key && NAME.test(name) && (strategy === 'docker' ? found.docker : !!builder) && (!createRoute || !tls.secure || !!tls.termination);
  const create = () => {
    const objects = importGitObjects({ namespace: ns, url: url.trim(), ref: ref.trim(), dir: dir.trim(), strategy, builder, builderTag: tag, application: application.trim(), name, targetPort, createRoute, tls, env, secrets: [secret(), secret()] });
    for (const o of objects) {
      const r = ctx.api('POST', collection(o.apiVersion, `${o.kind.toLowerCase()}s`, ns), o);
      if (!r.ok) return setError(r.error);
    }
    ctx.navigate(`/topology/ns/${ns}`);
  };
  return (
    <form
      className="ocp-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) create();
        else read();
      }}
    >
      <h1>Import from Git</h1>
      <Card title="Git">
        <Text label="Git Repo URL" value={url} set={setUrl} placeholder="https://github.com/organization/repository.git" />
        <Text label="Git reference" value={ref} set={setRef} help="Optional branch, tag, or commit." />
        <Text label="Context dir" value={dir} set={setDir} help="Optional subdirectory for the source code, used as a context directory for build." />
        <button type="button" className="ocp-btn" onClick={read} disabled={!url.trim() || found?.key === key}>
          Validate
        </button>
        {problem && <Alert tone="error" title="Unable to read the repository">{problem}</Alert>}
        {found && found.key === key && (
          <Alert tone="ok" title="Validated">
            {found.docker ? 'A Dockerfile was found: the Dockerfile strategy is recommended.' : found.builder ? `Builder Image(s) detected: ${builders.find((b) => b.name === found.builder)?.title}.` : found.language ? `The code looks like ${found.language}; its Builder Image is not simulated.` : 'Unable to detect the Builder Image. Select the most appropriate one from the list to continue.'}
          </Alert>
        )}
      </Card>
      {found && found.key === key && (
        <>
          <Card title="Import Strategy">
            <Pick label="Import Strategy" value={strategy} set={(v) => setStrategy(v as 'source' | 'docker')} options={[['source', 'Builder Image'], ['docker', 'Dockerfile']]} />
            {strategy === 'source' ? (
              <>
                <Pick label="Builder Image" value={builder} set={choose} options={[['', 'Select a Builder Image'], ...builders.map((b) => [b.name, b.title] as [string, string])]} />
                {builder && <Pick label="Builder Image version" value={tag} set={setTag} options={builders.find((b) => b.name === builder)!.tags} />}
              </>
            ) : (
              !found.docker && <Alert tone="error" title="Dockerfile not detected">This repository has no Dockerfile in the context directory.</Alert>
            )}
          </Card>
          <Card title="General">
            <Text label="Application name" value={application} set={setApplication} help="A unique name given to the application grouping to label your resources." />
            <Text label="Name" value={name} set={setName} help="A unique name given to the component that will be used to name associated resources." />
          </Card>
          <Card title="Build and deploy">
            <p>
              Build option: <Kind kind="BuildConfig" /> BuildConfig · Resource type: <Kind kind="Deployment" /> Deployment
            </p>
            <Text label="Target port" value={targetPort} set={setTargetPort} placeholder="8080" help="Target port for traffic." />
            <Check label="Create a route" value={createRoute} set={setCreateRoute} help="Exposes your component at a public URL" />
            {createRoute && <TlsFields tls={tls} set={setTls} />}
            <h3>Environment variables (runtime only)</h3>
            {env.map((e, i) => (
              <div key={i} className="ocp-env">
                <input aria-label={`Name ${i + 1}`} placeholder="Name" value={e.name} onChange={(x) => setEnv(env.map((v, j) => (i === j ? { ...v, name: x.target.value } : v)))} />
                <input aria-label={`Value ${i + 1}`} placeholder="Value" value={e.value} onChange={(x) => setEnv(env.map((v, j) => (i === j ? { ...v, value: x.target.value } : v)))} />
              </div>
            ))}
            <button type="button" className="ocp-link" onClick={() => setEnv([...env, { name: '', value: '' }])}>
              ⊕ Add value
            </button>
          </Card>
        </>
      )}
      {error && <Alert tone="error" title="An error occurred">{error}</Alert>}
      <div className="ocp-actions">
        <button type="submit" className="ocp-btn primary" disabled={!ready}>
          Create
        </button>
        <button type="button" className="ocp-btn plain" onClick={() => ctx.navigate(`/topology/ns/${ns}`)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
