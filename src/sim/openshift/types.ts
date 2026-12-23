/** What the simulator keeps about an OpenShift cluster besides its API objects (`KubeState.openshift`). */

/** An identity provider as the OAuth server last loaded it. */
export interface LoadedProvider {
  name: string;
  /** User name → password hash, from the provider's htpasswd file. */
  users: Record<string, string>;
}

export interface OpenShiftState {
  /** Cluster name and base domain: `api.<name>.<base>`, `*.apps.<name>.<base>`. */
  name: string;
  base: string;
  /** The workstation's kubeconfig as `oc login` writes it. */
  kubeconfig: {
    current?: string;
    contexts: Record<string, { user: string; namespace?: string }>;
    /** Bearer token by user name. */
    tokens: Record<string, string>;
  };
  /** The installer's kubeconfig (`auth/kubeconfig`), once a command used it. */
  adminConfig?: OpenShiftState['kubeconfig'];
  /** OAuth access tokens: who and until when. */
  tokens: Record<string, { user: string; exp: number }>;
  /** Next block of 10 000 user ids a new project gets. */
  uidBlock: number;
  /** Requests answered by routes with several backends (route uid), so weights spread exactly. */
  turns?: Record<string, number>;
  /** The web console: one-time codes of the sign-in, the OAuth server's own sessions, and the project each user looked at last. */
  web?: { codes: Record<string, string>; sso: Record<string, string>; last: Record<string, string> };
  /** The OAuth server's configuration: what it runs with, and what the operator is rolling out. */
  oauth: { providers: LoadedProvider[]; hash: string; pending?: { providers: LoadedProvider[]; hash: string }; error?: string };
}

export const OCP_VERSION = '4.22.3';
export const OCP_K8S = 'v1.35.2';

export const domainOf = (os: { name: string; base: string }) => `${os.name}.${os.base}`;
export const apiHost = (os: { name: string; base: string }) => `api.${domainOf(os)}`;
export const appsDomain = (os: { name: string; base: string }) => `apps.${domainOf(os)}`;
export const apiServer = (os: { name: string; base: string }) => `https://${apiHost(os)}:6443`;
export const consoleUrl = (os: { name: string; base: string }) => `https://console-openshift-console.${appsDomain(os)}`;
/** The virtual IPs of the API and of the routers. */
export const API_VIP = '192.168.50.10';
export const INGRESS_VIP = '192.168.50.11';
