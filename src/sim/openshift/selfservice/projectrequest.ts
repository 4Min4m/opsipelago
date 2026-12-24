/**
 * What a new project contains: `projects.config.openshift.io/cluster` names a template in `openshift-config`, and
 * `oc new-project` works it out instead of the built-in one. `oc adm new-project` never asks it.
 */
import { getObj, infoOf, iso, listObjs, newMeta, putObj, removeObj } from '../../kube/cluster';
import { admit, AdmissionError } from '../../kube/manifest';
import { registerKind } from '../../kube/extensions';
import { clean, kyaml, SHOWN } from '../../kube/printers';
import { KubectlError, parseFlags, type KCtx } from '../../kube/cli/common';
import type { J, KObj, KubeState } from '../../kube/types';
import { kind } from '../kinds';
import { createProject, syncProjects } from '../projects';
import { processTemplate, TemplateError } from './process';

/** Kept as `ProjectConfig`: `Project` is the project itself. Its manifests say `Project`, as they should. */
const INFO = { ...kind('ProjectConfig', 'projects', 'config.openshift.io', false, [], 'project'), shownKind: 'Project' };
export const PROJECT_CONFIG_CRDS = [INFO.crd];

const FIELDS = ['PROJECT_NAME', 'PROJECT_DISPLAYNAME', 'PROJECT_DESCRIPTION', 'PROJECT_ADMIN_USER', 'PROJECT_REQUESTING_USER'];

/** The template `oc adm create-bootstrap-project-template` prints: what a project gets when nothing else is configured. */
export const bootstrapTemplate = (name = 'project-request'): J => ({
  apiVersion: 'template.openshift.io/v1',
  kind: 'Template',
  metadata: { creationTimestamp: null, name },
  objects: [
    {
      apiVersion: 'project.openshift.io/v1',
      kind: 'Project',
      metadata: { annotations: { 'openshift.io/description': '${PROJECT_DESCRIPTION}', 'openshift.io/display-name': '${PROJECT_DISPLAYNAME}', 'openshift.io/requester': '${PROJECT_REQUESTING_USER}' }, creationTimestamp: null, name: '${PROJECT_NAME}' },
      spec: {},
      status: {},
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'RoleBinding',
      metadata: { creationTimestamp: null, name: 'admin', namespace: '${PROJECT_NAME}' },
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: 'admin' },
      subjects: [{ apiGroup: 'rbac.authorization.k8s.io', kind: 'User', name: '${PROJECT_ADMIN_USER}' }],
    },
  ],
  parameters: FIELDS.map((n) => ({ name: n })),
});

export function bootstrapCommand(k: KCtx, argv: string[]): number {
  const f = parseFlags('adm create-bootstrap-project-template', argv, { value: ['name', 'o', 'output'], alias: { o: 'output' } });
  const t = bootstrapTemplate(f.flags.name as string | undefined);
  const out = (f.flags.output as string | undefined) ?? 'json';
  if (out === 'yaml') k.out(kyaml(t));
  else if (out === 'json') k.out(JSON.stringify(t, null, 4) + '\n');
  else throw new KubectlError(`error: unable to match a printer suitable for the output format "${out}", allowed formats are: json,yaml`);
  return 0;
}

export function installProjectConfig(ks: KubeState, t0: number): void {
  putObj(ks, { apiVersion: INFO.apiVersion, kind: INFO.kind, metadata: newMeta(ks, t0, 'cluster', undefined, {}), spec: {} });
}

export function registerProjectConfig(): void {
  SHOWN[INFO.kind] = INFO.shownKind;
  registerKind({
    info: INFO,
    columns: (objs, age) => ({ head: ['NAME', 'AGE'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, age(o)] })) }),
    validate: (o) => {
      const errs: string[] = [];
      if (o.metadata?.name !== 'cluster') errs.push(`metadata.name: Invalid value: "${o.metadata?.name}": must be cluster`);
      const t = o.spec?.projectRequestTemplate;
      if (t !== undefined && t !== null && typeof t !== 'object') errs.push(`spec.projectRequestTemplate: Invalid value: "${typeof t}": spec.projectRequestTemplate in body must be of type object: "${typeof t}"`);
      return errs;
    },
    unknown: (o) => [...Object.keys(o.spec ?? {}).filter((x) => !['projectRequestMessage', 'projectRequestTemplate'].includes(x)).map((x) => `spec.${x}`), ...Object.keys((typeof o.spec?.projectRequestTemplate === 'object' && o.spec.projectRequestTemplate) || {}).filter((x) => x !== 'name').map((x) => `spec.projectRequestTemplate.${x}`)],
  });
}

/** The OpenShift API servers restart one after another before a new setting counts. */
const ROLLOUT = 60_000;

interface Setting {
  template: string;
  message: string;
}
const wanted = (ks: KubeState): Setting => {
  const s = getObj(ks, INFO.kind, undefined, 'cluster')?.spec ?? {};
  return { template: s.projectRequestTemplate?.name ?? '', message: s.projectRequestMessage ?? '' };
};

export function projectConfigController(ks: KubeState, now: number): void {
  const os = ks.openshift!;
  const want = wanted(ks);
  const live = (os.projectRequest ??= { template: '', message: '' });
  const same = live.template === want.template && live.message === want.message;
  const op = getObj(ks, 'ClusterOperator', undefined, 'openshift-apiserver');
  const progress = (status: string, message: string) => {
    const c = (op?.status?.conditions ?? []).find((x: J) => x.type === 'Progressing') as J | undefined;
    if (c && c.status !== status) Object.assign(c, { status, message, reason: status === 'True' ? 'APIServerDeployment_PodsUpdating' : 'AsExpected', lastTransitionTime: iso(now) });
  };
  if (same) {
    if (live.next) progress('False', 'All is well');
    delete live.next;
    return;
  }
  if (!live.next || live.next.template !== want.template || live.next.message !== want.message) {
    live.next = { ...want, at: now + ROLLOUT };
    progress('True', 'APIServerDeploymentProgressing: deployment/apiserver.openshift-apiserver: 1/3 pods have been updated to the latest generation');
  }
  if (now < live.next.at) return;
  os.projectRequest = want;
  progress('False', 'All is well');
}

/** What somebody who may not ask for projects is told. */
export const refusal = (ks: KubeState) => ks.openshift?.projectRequest?.message || 'You may not request a new project via this API.';

/** Everything of the configured template but the project comes from it too: quotas, limits, policies, role bindings. */
export function requestProject(ks: KubeState, now: number, name: string, o: { user: string; display?: string; description?: string }): void {
  const wantedName = ks.openshift?.projectRequest?.template;
  if (!wantedName) {
    createProject(ks, now, name, { requester: o.user, display: o.display, description: o.description, admin: o.user });
    return;
  }
  const internal = (m: string) => new KubectlError(`Error from server (InternalError): Internal error occurred: ${m}`);
  const t = getObj(ks, 'Template', 'openshift-config', wantedName);
  if (!t) throw internal(`template.template.openshift.io "${wantedName}" not found`);
  const params: Record<string, string> = { PROJECT_NAME: name, PROJECT_DISPLAYNAME: o.display ?? '', PROJECT_DESCRIPTION: o.description ?? '', PROJECT_ADMIN_USER: o.user, PROJECT_REQUESTING_USER: o.user };
  let objects: J[];
  try {
    objects = processTemplate(ks, clean(t), params).objects;
  } catch (e) {
    if (e instanceof TemplateError) throw internal(e.message);
    throw e;
  }
  const own = objects.find((x) => x.kind === 'Project' && /^project\.openshift\.io\//.test(x.apiVersion));
  if (!own) throw internal(`the project template ${wantedName} must contain a project`);
  const ns = createProject(ks, now, name, { requester: o.user, display: o.display, description: o.description });
  // The project's labels and annotations are the template's; the platform's own stay.
  const ours = ['openshift.io/requester', 'openshift.io/display-name', 'openshift.io/description'];
  for (const a of ours) if (!(a in (own.metadata.annotations ?? {}))) delete ns.metadata.annotations![a];
  Object.assign(ns.metadata.annotations!, own.metadata.annotations ?? {});
  Object.assign(ns.metadata.labels!, own.metadata.labels ?? {});
  try {
    for (const x of objects) {
      if (x === own) continue;
      const { obj } = admit(ks, x, now, { source: 'STDIN', mode: 'create', namespace: infoOf(x.kind)?.namespaced ? name : undefined });
      putObj(ks, obj);
    }
  } catch (e) {
    if (!(e instanceof AdmissionError)) throw e;
    dropProject(ks, name);
    throw new KubectlError(`Error from server: ${e.message.replace(/error when creating "STDIN": /, '').replace(/^(Error from server( \([^)]*\))?|error): /, '')}`);
  }
  syncProjects(ks);
}

function dropProject(ks: KubeState, name: string): void {
  for (const kind of Object.keys(ks.objects)) for (const o of listObjs(ks, kind, name)) removeObj(ks, o);
  for (const kind of ['Namespace', 'Project']) {
    const o: KObj | undefined = getObj(ks, kind, undefined, name);
    if (o) removeObj(ks, o);
  }
}
