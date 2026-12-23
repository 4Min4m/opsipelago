/**
 * Logging in: the OAuth server's identity providers (HTPasswd), kubeadmin, access tokens, and the
 * authentication operator that rolls the OAuth server out again when its configuration changes.
 */
import { emit, getObj, iso, listObjs, newMeta, putObj, suffix } from '../kube/cluster';
import { impersonate, type Identity } from '../kube/rbac';
import type { J, KObj, KubeState } from '../kube/types';
import { checkPassword, parseHtpasswd } from './htpasswd';
import type { LoadedProvider } from './types';

const decode = (s: string | undefined) => {
  try {
    return atob(s ?? '');
  } catch {
    return '';
  }
};

/** What the OAuth resource asks for now, or why the operator can't build it. */
function wanted(ks: KubeState): { providers: LoadedProvider[]; hash: string; error?: string } {
  const spec: J = getObj(ks, 'OAuth', undefined, 'cluster')?.spec ?? {};
  const providers: LoadedProvider[] = [];
  let error: string | undefined;
  for (const p of (spec.identityProviders ?? []) as J[]) {
    if (p.type !== 'HTPasswd') continue;
    const name = p.htpasswd?.fileData?.name;
    const secret = name && getObj(ks, 'Secret', 'openshift-config', name);
    if (!secret?.data?.htpasswd) {
      error = `OAuthServerConfigObservationDegraded: failed to apply IDP ${p.name} config: ${secret ? `missing required key: "htpasswd"` : `secret "${name}" not found`}`;
      continue;
    }
    providers.push({ name: p.name, users: parseHtpasswd(decode(secret.data.htpasswd as string)) });
  }
  return { providers, hash: suffix(JSON.stringify(providers), 12), error };
}

/** Take the configuration as it is, without a rollout (a cluster being set up). */
export function loadProviders(ks: KubeState): void {
  const { providers, hash } = wanted(ks);
  ks.openshift!.oauth = { providers, hash };
  const d = getObj(ks, 'Deployment', 'openshift-authentication', 'oauth-openshift');
  if (d) d.spec.template.metadata.annotations = { 'operator.openshift.io/rvs-hash': hash };
}

function operatorStatus(ks: KubeState, now: number, name: string, type: string, on: boolean, reason: string, message: string): void {
  const c = (getObj(ks, 'ClusterOperator', undefined, name)?.status.conditions ?? []).find((x: J) => x.type === type);
  const status = on ? 'True' : 'False';
  if (!c || (c.status === status && c.message === message)) return;
  Object.assign(c, { status, reason, message, ...(c.status !== status ? { lastTransitionTime: iso(now) } : {}) });
}

/** The authentication operator: a new configuration means new oauth-openshift pods, and it counts once they serve. */
export function oauthController(ks: KubeState, now: number): void {
  const os = ks.openshift!;
  const want = wanted(ks);
  operatorStatus(ks, now, 'authentication', 'Degraded', !!want.error, want.error ? 'OAuthServerConfigObservation_Error' : 'AsExpected', want.error ?? '');
  const d = getObj(ks, 'Deployment', 'openshift-authentication', 'oauth-openshift');
  if (!d || want.error) return;
  if (want.hash !== os.oauth.hash && want.hash !== os.oauth.pending?.hash) {
    os.oauth.pending = { providers: want.providers, hash: want.hash };
    d.spec.template.metadata.annotations = { ...(d.spec.template.metadata.annotations ?? {}), 'operator.openshift.io/rvs-hash': want.hash };
    d.metadata.generation = (d.metadata.generation ?? 1) + 1;
    emit(ks, now, getObj(ks, 'Deployment', 'openshift-authentication-operator', 'authentication-operator') ?? d, 'Normal', 'DeploymentUpdated', 'Updated Deployment.apps/oauth-openshift -n openshift-authentication because it changed', 'oauth-apiserver-status-controller');
    operatorStatus(ks, now, 'authentication', 'Progressing', true, 'OAuthServerDeployment_PodsUpdating', 'OAuthServerDeploymentProgressing: deployment/oauth-openshift.openshift-authentication: 0/2 pods have been updated to the latest generation');
    return;
  }
  const p = os.oauth.pending;
  if (!p) return;
  if (want.hash === os.oauth.hash) {
    delete os.oauth.pending;
    d.spec.template.metadata.annotations = { ...(d.spec.template.metadata.annotations ?? {}), 'operator.openshift.io/rvs-hash': want.hash };
    d.metadata.generation = (d.metadata.generation ?? 1) + 1;
  } else {
    const pods = listObjs(ks, 'Pod', 'openshift-authentication');
    const fresh = pods.filter((x) => x.metadata.annotations?.['operator.openshift.io/rvs-hash'] === p.hash && !x.metadata.deletionTimestamp && (x.status?.conditions ?? []).some((c: J) => c.type === 'Ready' && c.status === 'True'));
    if (fresh.length < (d.spec.replicas ?? 1) || pods.length > fresh.length) return;
    os.oauth = { providers: p.providers, hash: p.hash };
  }
  operatorStatus(ks, now, 'authentication', 'Progressing', false, 'AsExpected', 'AuthenticatorCertKeyProgressing: All is well');
}

// ------------------------------------------------------------------ sign in

export const KUBEADMIN = 'kube:admin';
const DAY = 86400_000;

export type SignIn = { user: string } | { error: 'unauthorized' | 'mapping' };

/** Check a user name and password the way the OAuth server does; the first sign-in creates the User and its Identity. */
export function signIn(ks: KubeState, name: string, password: string, now: number): SignIn {
  const os = ks.openshift!;
  if (name === 'kubeadmin') {
    const s = getObj(ks, 'Secret', 'kube-system', 'kubeadmin');
    return s && checkPassword(password, decode(s.data?.kubeadmin as string | undefined)) ? { user: KUBEADMIN } : { error: 'unauthorized' };
  }
  const idp = os.oauth.providers.find((p) => checkPassword(password, p.users[name]));
  if (!idp) return { error: 'unauthorized' };
  const id = `${idp.name}:${name}`;
  const identity = getObj(ks, 'Identity', undefined, id);
  const user = getObj(ks, 'User', undefined, name);
  if (identity) {
    // The identity remembers the user object it belongs to: with that one deleted, it maps to nobody.
    const owner = getObj(ks, 'User', undefined, identity.user?.name);
    return owner && owner.metadata.uid === identity.user?.uid ? { user: owner.metadata.name } : { error: 'mapping' };
  }
  // mappingMethod "claim": a user name another identity already has can't be taken.
  if (user?.identities?.length) return { error: 'mapping' };
  const u: KObj = user ?? { apiVersion: 'user.openshift.io/v1', kind: 'User', metadata: newMeta(ks, now, name, undefined), groups: null, identities: null };
  u.identities = [id];
  putObj(ks, u);
  putObj(ks, { apiVersion: 'user.openshift.io/v1', kind: 'Identity', metadata: newMeta(ks, now, id, undefined), providerName: idp.name, providerUserName: name, user: { name, uid: u.metadata.uid } });
  return { user: name };
}

/** Would this name and password sign in? (For checks: nothing is created.) */
export function mayLogin(ks: KubeState, name: string, password: string): boolean {
  return !('error' in signIn(structuredClone(ks), name, password, 0));
}

export function issueToken(ks: KubeState, user: string, now: number): string {
  const token = `sha256~${suffix(`token-${user}-${++ks.seq}`, 43)}`;
  ks.openshift!.tokens[token] = { user, exp: now + DAY };
  return token;
}

/** Everything the API server knows about a signed-in user. */
export function identityOf(ks: KubeState, user: string): Identity | undefined {
  if (user === 'system:admin') return { user, groups: ['system:masters', 'system:authenticated'] };
  if (user === KUBEADMIN) return { user, groups: ['system:cluster-admins', 'system:authenticated'] };
  if (!getObj(ks, 'User', undefined, user)) return undefined;
  return { user, groups: [...groupsOf(ks, user), 'system:authenticated:oauth', 'system:authenticated'] };
}

export const groupsOf = (ks: KubeState, user: string) => listObjs(ks, 'Group').filter((g) => (g.users ?? []).includes(user)).map((g) => g.metadata.name);

export const ANONYMOUS: Identity = { user: 'system:anonymous', groups: ['system:unauthenticated'] };

/** Who an access token belongs to, or undefined (unknown, expired, or the user is gone). */
export function userOfToken(ks: KubeState, token: string, now: number): Identity | undefined {
  const t = ks.openshift?.tokens[token.trim()];
  if (!t || t.exp <= now) return undefined;
  if (t.user === KUBEADMIN && !getObj(ks, 'Secret', 'kube-system', 'kubeadmin')) return undefined;
  return identityOf(ks, t.user);
}

/** The identity `--as` asks for: a real user keeps their groups only when they are named, as in Kubernetes. */
export const asUser = (user: string, groups: string[] = []) => impersonate(user, groups);
