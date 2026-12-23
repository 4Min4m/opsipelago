/**
 * The operator catalogue of the simulated cluster. The real `redhat-operators` index has hundreds of operators; the three here
 * are the ones that do something in the simulator.
 */
import type { AppSpec } from '../../kube/types';

export type InstallMode = 'OwnNamespace' | 'SingleNamespace' | 'MultiNamespace' | 'AllNamespaces';

export interface Bundle {
  version: string;
  /** The newest OpenShift minor version it runs on (`olm.maxOpenShiftVersion`). */
  maxOpenShift?: string;
}

export interface Package {
  name: string;
  /** The name part of its cluster service versions: `<csv>.v<version>`. */
  csv: string;
  display: string;
  provider: string;
  short: string;
  description: string;
  categories: string[];
  source: string;
  /** Newest first, by channel. */
  channels: Record<string, Bundle[]>;
  defaultChannel: string;
  modes: InstallMode[];
  suggestedNamespace?: string;
  crds: { kind: string; name: string; display: string; description: string }[];
  deployments: { name: string; image: string; replicas: number; app: AppSpec }[];
}

const klog = (text: string) => [`I1103 09:00:00.000000       1 leaderelection.go:271] successfully acquired lease`, `I1103 09:00:01.000000       1 controller.go:181] "Starting Controller" controller="${text}"`];

export const PACKAGES: Package[] = [
  {
    name: 'file-integrity-operator',
    csv: 'file-integrity-operator',
    display: 'File Integrity Operator',
    provider: 'Red Hat Inc.',
    short: 'Checks the files of the nodes and reports what changed.',
    description: 'Runs AIDE on the nodes: it records checksums of the system files once, compares the nodes with that record again and again, and reports every file that was added, changed or removed.',
    categories: ['Monitoring', 'Security'],
    source: 'redhat-operators',
    channels: { stable: [{ version: '1.4.0' }, { version: '1.3.6', maxOpenShift: '4.21' }] },
    defaultChannel: 'stable',
    modes: ['OwnNamespace', 'SingleNamespace', 'AllNamespaces'],
    suggestedNamespace: 'openshift-file-integrity',
    crds: [
      { kind: 'FileIntegrity', name: 'fileintegrities.fileintegrity.openshift.io', display: 'File Integrity', description: 'FileIntegrity is the Schema for the fileintegrities API' },
      { kind: 'FileIntegrityNodeStatus', name: 'fileintegritynodestatuses.fileintegrity.openshift.io', display: 'File Integrity Node Status', description: 'FileIntegrityNodeStatus defines the status of a specific node' },
    ],
    deployments: [{ name: 'file-integrity-operator', image: 'registry.redhat.io/compliance/openshift-file-integrity-rhel8-operator', replicas: 1, app: { logs: klog('fileintegrity-controller'), memMi: 38, cpuM: 3 } }],
  },
  {
    name: 'openshift-cert-manager-operator',
    csv: 'cert-manager-operator',
    display: 'cert-manager Operator for Red Hat OpenShift',
    provider: 'Red Hat',
    short: 'Issues and renews TLS certificates for the applications on the cluster.',
    description: 'Installs and looks after cert-manager in the project cert-manager: Issuers say where certificates come from, Certificates say which ones are needed, and cert-manager requests and renews them.',
    categories: ['Security'],
    source: 'redhat-operators',
    channels: { 'stable-v1': [{ version: '1.19.0' }, { version: '1.18.1' }], 'stable-v1.19': [{ version: '1.19.0' }] },
    defaultChannel: 'stable-v1',
    modes: ['OwnNamespace', 'SingleNamespace', 'AllNamespaces'],
    suggestedNamespace: 'cert-manager-operator',
    crds: [
      { kind: 'Certificate', name: 'certificates.cert-manager.io', display: 'Certificate', description: 'A certificate that should exist, up to date and signed' },
      { kind: 'Issuer', name: 'issuers.cert-manager.io', display: 'Issuer', description: 'Where the certificates of one project come from' },
      { kind: 'ClusterIssuer', name: 'clusterissuers.cert-manager.io', display: 'ClusterIssuer', description: 'Where certificates come from, for every project' },
    ],
    deployments: [{ name: 'cert-manager-operator-controller-manager', image: 'registry.redhat.io/cert-manager/cert-manager-operator-rhel9', replicas: 1, app: { logs: klog('certmanager'), memMi: 60, cpuM: 4 } }],
  },
  {
    name: 'openshift-pipelines-operator-rh',
    csv: 'openshift-pipelines-operator-rh',
    display: 'Red Hat OpenShift Pipelines',
    provider: 'Red Hat',
    short: 'CI/CD pipelines that run as pods, based on Tekton.',
    description: 'Installs Tekton: Tasks, Pipelines and their runs are resources of a project, and every task runs in its own pod.',
    categories: ['Developer Tools', 'Integration & Delivery'],
    source: 'redhat-operators',
    channels: { latest: [{ version: '1.20.1' }], 'pipelines-1.20': [{ version: '1.20.1' }] },
    defaultChannel: 'latest',
    modes: ['AllNamespaces'],
    crds: [{ kind: 'TektonConfig', name: 'tektonconfigs.operator.tekton.dev', display: 'Tekton Config', description: 'The settings of the pipelines installation (not simulated)' }],
    deployments: [{ name: 'openshift-pipelines-operator', image: 'registry.redhat.io/openshift-pipelines/pipelines-rhel9-operator', replicas: 1, app: { logs: klog('tektonconfig'), memMi: 90, cpuM: 6 } }],
  },
];

export const packageOf = (name: string): Package | undefined => PACKAGES.find((p) => p.name === name);
export const csvName = (p: Package, version: string) => `${p.csv}.v${version}`;
export const bundleImage = (image: string, version: string) => `${image}:v${version}`;
/** The package and bundle behind a cluster service version's name. */
export function bundleOf(csv: string): { pkg: Package; bundle: Bundle } | undefined {
  for (const pkg of PACKAGES) for (const bundles of Object.values(pkg.channels)) for (const bundle of bundles) if (csvName(pkg, bundle.version) === csv) return { pkg, bundle };
  return undefined;
}
