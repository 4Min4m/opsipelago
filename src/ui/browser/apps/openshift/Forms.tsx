import { useState } from 'react';
import { parseAllDocuments } from 'yaml';
import { deployImageObjects, imageParts, roleBindingObject, routeObject, type RouteTls } from '../../../../sim/openshift/console/forms';
import { Alert, Card, Check, Kind, Link, Pick, Text, type Ctx } from './common';

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function NeedProject({ ctx, onCreateProject }: { ctx: Ctx; onCreateProject: () => void }) {
  return (
    <>
      <h1>{ctx.p.title}</h1>
      <p>
        Select a Project at the top to start adding to it, or <button type="button" className="ocp-link" onClick={onCreateProject}>create a Project</button>.
      </p>
    </>
  );
}

export function Add({ ctx, onCreateProject }: { ctx: Ctx; onCreateProject: () => void }) {
  const ns = ctx.p.scope;
  if (!ns) return <NeedProject ctx={ctx} onCreateProject={onCreateProject} />;
  return (
    <>
      <h1>Add</h1>
      <div className="ocp-cols">
        <Card title="Container images">
          <p>Deploy an existing Image from an Image registry.</p>
          <Link ctx={ctx} to={`/deploy-image/ns/${ns}`}>Deploy an image</Link>
        </Card>
        <Card title="Import YAML">
          <p>Create resources from their YAML or JSON definitions.</p>
          <Link ctx={ctx} to={`/k8s/ns/${ns}/import`}>Open the editor</Link>
        </Card>
        <Card title="Git Repository">
          <p>Build an application from its source code.</p>
          <Link ctx={ctx} to={`/import/ns/${ns}`}>Import from Git</Link>
        </Card>
      </div>
    </>
  );
}

/** Termination and insecure traffic, as both forms with a route ask for them. */
export function TlsFields({ tls, set }: { tls: RouteTls; set: (t: RouteTls) => void }) {
  return (
    <>
      <Check label="Secure Route" value={tls.secure} set={(secure) => set(secure ? { secure, termination: tls.termination, insecure: tls.insecure } : { secure, termination: '', insecure: '' })} help="Routes can be secured using several TLS termination types for serving certificates." />
      {tls.secure && (
        <>
          <Pick label="TLS termination" value={tls.termination} set={(v) => set({ ...tls, termination: v as RouteTls['termination'], insecure: v === 'passthrough' && tls.insecure === 'Allow' ? '' : tls.insecure })} options={[['', 'Select termination type'], ['edge', 'Edge'], ['passthrough', 'Passthrough'], ['reencrypt', 'Re-encrypt']]} />
          <Pick label="Insecure traffic" value={tls.insecure} set={(v) => set({ ...tls, insecure: v as RouteTls['insecure'] })} options={[['', 'Select insecure traffic type'], 'None', ...(tls.termination === 'passthrough' ? [] : ['Allow']), 'Redirect']} help="Policy for traffic on insecure schemes like HTTP." />
        </>
      )}
    </>
  );
}

export const NAME = /^[a-z]([-a-z0-9]*[a-z0-9])?$/;

export function DeployImage({ ctx, onCreateProject }: { ctx: Ctx; onCreateProject: () => void }) {
  const p = ctx.p;
  const [image, setImage] = useState('');
  const [found, setFound] = useState<{ image: string; ports: number[]; root: boolean }>();
  const [error, setError] = useState('');
  const [application, setApplication] = useState('');
  const [name, setName] = useState('');
  const [targetPort, setTargetPort] = useState('');
  const [createRoute, setCreateRoute] = useState(true);
  const [hostname, setHostname] = useState('');
  const [path, setPath] = useState('');
  const [tls, setTls] = useState<RouteTls>({ secure: false, termination: '', insecure: '' });
  const [replicas, setReplicas] = useState('1');
  const [env, setEnv] = useState<{ name: string; value: string }[]>([]);
  const ns = p.scope;
  if (!ns) return <NeedProject ctx={ctx} onCreateProject={onCreateProject} />;
  const api = `/api/kubernetes/apis/image.openshift.io/v1/namespaces/${ns}/imagestreamimports`;
  const validate = () => {
    const ref = image.trim();
    setFound(undefined);
    if (!ref) return;
    const r = ctx.api('POST', api, { image: ref }, { read: true });
    if (!r.ok) return setError(r.error);
    setError('');
    const s = (r.data as Obj).status.images[0];
    setFound({ image: ref, ports: s.ports, root: s.root });
    const parts = imageParts(ref);
    setName(parts.name);
    setApplication(application || `${parts.name}-app`);
  };
  const ready = found?.image === image.trim() && NAME.test(name) && /^\d+$/.test(replicas) && (!createRoute || !tls.secure || !!tls.termination);
  const create = () => {
    const objects = deployImageObjects({ namespace: ns, image: found!.image, tag: imageParts(found!.image).tag, ports: [...found!.ports], application, name, targetPort, createRoute, hostname, path, tls, replicas: Number(replicas), env });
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
        else if (found?.image !== image.trim()) validate();
      }}
    >
      <h1>Deploy Image</h1>
      <Card title="Image">
        <Text label="Image name from external registry" value={image} set={setImage} placeholder="Enter an image name" />
        <button type="button" className="ocp-btn" onClick={validate} disabled={!image.trim()}>
          Validate
        </button>
        {found && (
          <Alert tone="ok" title="Validated">
            {found.ports.length ? `Listens on port ${found.ports.join(', ')}.` : 'The image names no port.'}
          </Alert>
        )}
      </Card>
      {found && (
        <>
          <Card title="General">
            <Text label="Application name" value={application} set={setApplication} help="A unique name given to the application grouping to label your resources." />
            <Text label="Name" value={name} set={setName} help="A unique name given to the component that will be used to name associated resources." />
          </Card>
          <Card title="Deploy">
            <p>
              Resource type: <Kind kind="Deployment" /> Deployment
            </p>
            <Text label="Replicas" type="number" value={replicas} set={setReplicas} />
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
          <Card title="Advanced options">
            <Text label="Target port" value={targetPort} set={setTargetPort} placeholder={String(found.ports[0] ?? 8080)} help="Target port for traffic." />
            <Check label="Create a route" value={createRoute} set={setCreateRoute} help="Exposes your component at a public URL" />
            {createRoute && (
              <>
                <Text label="Hostname" value={hostname} set={setHostname} help="Public hostname for the route. If not specified, a hostname is generated." />
                <Text label="Path" value={path} set={setPath} placeholder="/" help="Path that the router watches to route traffic to the service." />
                <TlsFields tls={tls} set={setTls} />
              </>
            )}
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

export const collection = (apiVersion: string, plural: string, ns?: string) => `/api/kubernetes/${apiVersion.includes('/') ? 'apis' : 'api'}/${apiVersion}${ns ? `/namespaces/${ns}` : ''}/${plural}`;

export function RouteFormPage({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  const spec: Obj = p.object?.spec ?? {};
  const services = p.services as { name: string; ports: { value: string | number; text: string }[]; labels?: Record<string, string> }[];
  const [name, setName] = useState<string>(p.object?.metadata.name ?? '');
  const [hostname, setHostname] = useState<string>(spec.host ?? '');
  const [path, setPath] = useState<string>(spec.path ?? '');
  const [backends, setBackends] = useState<{ name: string; weight: string }[]>(spec.to ? [spec.to, ...(spec.alternateBackends ?? [])].map((b: Obj) => ({ name: b.name, weight: String(b.weight ?? 100) })) : [{ name: '', weight: '100' }]);
  const [port, setPort] = useState(String(spec.port?.targetPort ?? ''));
  const [tls, setTls] = useState<RouteTls>({ secure: !!spec.tls, termination: spec.tls?.termination ?? '', insecure: spec.tls?.insecureEdgeTerminationPolicy ?? '' });
  const [error, setError] = useState('');
  const main = services.find((s) => s.name === backends[0].name);
  const ports = main?.ports ?? [];
  const known = ports.some((x) => String(x.value) === port);
  const ready = NAME.test(name) && backends.every((b) => b.name && /^\d+$/.test(b.weight)) && !!port && (!tls.secure || !!tls.termination);
  const back = `/k8s/ns/${p.scope}/routes`;
  const save = () => {
    const value = ports.find((x) => String(x.value) === port)?.value ?? port;
    const o = routeObject({ namespace: p.scope, name, hostname, path, targetPort: value, services: backends.map((b) => ({ name: b.name, weight: Number(b.weight) })), tls, labels: main?.labels }, p.object);
    const r = ctx.api(p.object ? 'PUT' : 'POST', p.apiPath, o);
    if (!r.ok) return setError(r.error);
    ctx.navigate(`${back}/${name}`);
  };
  const setBackend = (i: number, v: Partial<{ name: string; weight: string }>) => setBackends(backends.map((b, j) => (i === j ? { ...b, ...v } : b)));
  return (
    <form
      className="ocp-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save();
      }}
    >
      <h1>{p.title}</h1>
      <p className="ocp-muted">Routing is a way to make your application publicly visible.</p>
      {!p.object && <Text label="Name" value={name} set={setName} help="A unique name for the Route within the project." />}
      <Text label="Hostname" value={hostname} set={setHostname} placeholder="www.example.com" help="Public hostname for the Route. If not specified, a hostname is generated." />
      <Text label="Path" value={path} set={setPath} placeholder="/" help="Path that the router watches to route traffic to the service." />
      {backends.map((b, i) => (
        <div key={i} className="ocp-row">
          <Pick
            label={i ? `Alternate Service ${i}` : 'Service'}
            value={b.name}
            set={(v) => {
              setBackend(i, { name: v });
              if (!i) setPort(String(services.find((s) => s.name === v)?.ports[0]?.value ?? ''));
            }}
            options={[['', 'Select a Service'], ...services.map((s) => s.name), ...(b.name && !services.some((s) => s.name === b.name) ? [[b.name, `${b.name} (not found)`] as [string, string]] : [])]}
          />
          {backends.length > 1 && <Text label={i ? `Alternate Service ${i} weight` : 'Weight'} type="number" value={b.weight} set={(weight) => setBackend(i, { weight })} />}
          {i > 0 && (
            <button type="button" className="ocp-link" onClick={() => setBackends(backends.filter((_, j) => j !== i))}>
              Remove alternate Service {i}
            </button>
          )}
        </div>
      ))}
      {backends.length < 4 && (
        <button type="button" className="ocp-link" onClick={() => setBackends([...backends, { name: '', weight: '100' }])}>
          ⊕ Add alternate Service
        </button>
      )}
      <Pick label="Target port" value={port} set={setPort} options={[['', 'Select target port'], ...ports.map((x): [string, string] => [String(x.value), x.text]), ...(port && !known ? [[port, `${port} (not a port of this Service)`] as [string, string]] : [])]} />
      <h2>Security</h2>
      <TlsFields tls={tls} set={setTls} />
      {error && <Alert tone="error" title="An error occurred">{error}</Alert>}
      <div className="ocp-actions">
        <button type="submit" className="ocp-btn primary" disabled={!ready}>
          {p.object ? 'Save' : 'Create'}
        </button>
        <button type="button" className="ocp-btn plain" onClick={() => ctx.navigate(p.object ? `${back}/${name}` : back)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function BindingForm({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  const [wide, setWide] = useState(p.scope ? 'ns' : 'cluster');
  const [name, setName] = useState('');
  const [project, setProject] = useState<string>(p.scope ?? '');
  const [role, setRole] = useState('');
  const [subjectKind, setSubjectKind] = useState('User');
  const [subject, setSubject] = useState('');
  const [error, setError] = useState('');
  const roles = (p.roles as { kind: string; name: string }[]).filter((r) => wide === 'ns' || r.kind === 'ClusterRole');
  const ready = name && role && subject && (wide === 'cluster' || project);
  const save = () => {
    const [roleKind, ...rest] = role.split('/');
    const namespace = wide === 'ns' ? project : undefined;
    const o = roleBindingObject({ name, namespace, role: rest.join('/'), roleKind, subjectKind, subject, subjectNamespace: project || p.project });
    const r = ctx.api('POST', collection(o.apiVersion, `${o.kind.toLowerCase()}s`, namespace), o);
    if (!r.ok) return setError(r.error);
    ctx.navigate(namespace ? `/k8s/ns/${namespace}/rolebindings` : '/k8s/all-namespaces/rolebindings');
  };
  return (
    <form
      className="ocp-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save();
      }}
    >
      <h1>Create RoleBinding</h1>
      <p className="ocp-muted">Associate a user/group to the selected role to define the type of access and resources that are allowed.</p>
      <Pick label="Binding type" value={wide} set={setWide} options={[['ns', 'Namespace role binding (RoleBinding)'], ...(p.mayCluster ? [['cluster', 'Cluster-wide role binding (ClusterRoleBinding)'] as [string, string]] : [])]} />
      <Text label="Name" value={name} set={setName} />
      {(wide === 'ns' || subjectKind === 'ServiceAccount') && <Pick label="Namespace" value={project} set={setProject} options={[['', 'Select Namespace'], ...new Set<string>([...p.projects, ...(p.scope ? [p.scope] : [])])]} />}
      <Pick label="Role name" value={role} set={setRole} options={[['', 'Select role name'], ...roles.map((r): [string, string] => [`${r.kind}/${r.name}`, r.name])]} />
      <Pick label="Subject" value={subjectKind} set={setSubjectKind} options={['User', 'Group', 'ServiceAccount']} />
      <Text label="Subject name" value={subject} set={setSubject} />
      {error && <Alert tone="error" title="An error occurred">{error}</Alert>}
      <div className="ocp-actions">
        <button type="submit" className="ocp-btn primary" disabled={!ready}>
          Create
        </button>
      </div>
    </form>
  );
}

/** The + menu's editor: any objects, separated by `---`, each sent to its own endpoint. */
export function ImportYaml({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  const [text, setText] = useState('');
  const [result, setResult] = useState<{ ok: boolean; text: string }[]>([]);
  const create = () => {
    const docs = parseAllDocuments(text);
    const bad = docs.find((d) => d.errors.length);
    if (bad) return setResult([{ ok: false, text: `Error parsing YAML: ${bad.errors[0].message}` }]);
    const objects = docs.map((d) => d.toJS() as Obj).filter(Boolean);
    if (!objects.length) return setResult([{ ok: false, text: 'No YAML content found.' }]);
    setResult(
      objects.map((o) => {
        if (!o.apiVersion) return { ok: false, text: 'No "apiVersion" field found in YAML.' };
        if (!o.kind) return { ok: false, text: 'No "kind" field found in YAML.' };
        if (!o.metadata) return { ok: false, text: 'No "metadata" field found in YAML.' };
        const kind = (p.kinds as { kind: string; group: string; plural: string; namespaced: boolean }[]).find((k) => k.kind === o.kind && k.group === (String(o.apiVersion).includes('/') ? String(o.apiVersion).split('/')[0] : ''));
        if (!kind) return { ok: false, text: `The server doesn't have a resource type "kind: ${o.kind}, apiVersion: ${o.apiVersion}".` };
        const ns = kind.namespaced ? o.metadata.namespace ?? p.scope : undefined;
        if (kind.namespaced && !ns) return { ok: false, text: 'No "metadata.namespace" field found in YAML.' };
        const r = ctx.api('POST', collection(o.apiVersion, kind.plural, ns), ns ? { ...o, metadata: { ...o.metadata, namespace: ns } } : o);
        return { ok: r.ok, text: r.ok ? `${o.kind} ${o.metadata.name} created` : r.error };
      }),
    );
  };
  return (
    <>
      <h1>Import YAML</h1>
      <p className="ocp-muted">Paste or type YAML or JSON definitions, with --- between two of them.</p>
      <textarea className="ocp-editor" aria-label="YAML editor" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
      {result.map((r, i) => (
        <Alert key={i} tone={r.ok ? 'ok' : 'error'} title={r.text} />
      ))}
      <div className="ocp-actions">
        <button type="button" className="ocp-btn primary" onClick={create}>
          Create
        </button>
        <button type="button" className="ocp-btn plain" onClick={() => ctx.navigate(p.scope ? `/topology/ns/${p.scope}` : '/')}>
          Cancel
        </button>
      </div>
    </>
  );
}
