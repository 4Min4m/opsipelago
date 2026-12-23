/** The builder image streams an OpenShift cluster comes with, in the `openshift` project (the ones that are simulated). */
import { newMeta, putObj } from '../../kube/cluster';
import type { AppSpec, J, KObj, KubeState } from '../../kube/types';
import { release } from '../images';
import { streamController } from './streams';

interface Sample {
  title: (tag: string) => string;
  description: string;
  tags: string[];
  /** Tag → image. The last one is what `latest` follows. */
  images: Record<string, string>;
  repo?: string;
}

const version = (tag: string) => tag.replace(/-ubi\d+$/, '');
export const SAMPLES: Record<string, Sample> = {
  nodejs: { title: (t) => `Node.js ${version(t)}`, description: 'Node.js available as container is a base platform for building and running various Node.js applications and frameworks.', tags: ['builder', 'nodejs'], images: { '20-ubi9': 'registry.redhat.io/ubi9/nodejs-20:latest', '22-ubi9': 'registry.redhat.io/ubi9/nodejs-22:latest' }, repo: 'https://github.com/sclorg/nodejs-ex.git' },
  python: { title: (t) => `Python ${version(t)}`, description: 'Python available as container is a base platform for building and running various Python applications and frameworks.', tags: ['builder', 'python'], images: { '3.9-ubi9': 'registry.redhat.io/ubi9/python-39:latest', '3.12-ubi9': 'registry.redhat.io/ubi9/python-312:latest' }, repo: 'https://github.com/sclorg/django-ex.git' },
  php: { title: (t) => `Apache 2.4 with PHP ${version(t)}`, description: 'PHP available as container is a base platform for building and running various PHP applications and frameworks.', tags: ['builder', 'php'], images: { '8.2-ubi9': 'registry.redhat.io/ubi9/php-82:latest', '8.3-ubi9': 'registry.redhat.io/ubi9/php-83:latest' } },
  httpd: { title: () => 'Apache httpd 2.4', description: 'Apache httpd 2.4 available as container, is a powerful, efficient, and extensible web server.', tags: ['builder', 'httpd', 'httpd-24'], images: { '2.4-ubi9': 'registry.redhat.io/ubi9/httpd-24:latest' } },
  nginx: { title: (t) => `Nginx ${version(t)}`, description: 'Nginx is a web server and a reverse proxy server for HTTP, SMTP, POP3 and IMAP protocols.', tags: ['builder', 'nginx'], images: { '1.24-ubi9': 'registry.redhat.io/ubi9/nginx-124:latest', '1.26-ubi9': 'registry.redhat.io/ubi9/nginx-126:latest' } },
};

const builder: AppSpec = { user: 1001, shellImage: true, entrypoint: [], cmd: ['/bin/sh', '-c', 'echo "This is a S2I builder image: run oc new-app or oc new-build with your source code"'], memMi: 4, cpuM: 0 };

/** The builder images, under Red Hat's two registries. */
export const BUILDER_IMAGES: Record<string, AppSpec> = Object.fromEntries(
  Object.entries(SAMPLES).flatMap(([name, s]) => Object.values(s.images).flatMap((ref) => [[ref, builder], ...(name === 'httpd' ? [] : [[ref.replace('registry.redhat.io', 'registry.access.redhat.com'), builder]])] as [string, AppSpec][])),
);

export function installSamples(ks: KubeState, t0: number): void {
  const stream = (name: string, tags: J[]) => putObj(ks, { apiVersion: 'image.openshift.io/v1', kind: 'ImageStream', metadata: newMeta(ks, t0, name, 'openshift', { generation: 1, labels: name === 'cli' ? undefined : { 'samples.operator.openshift.io/managed': 'true' } }), spec: { lookupPolicy: { local: false }, tags }, status: {} } as KObj);
  for (const [name, s] of Object.entries(SAMPLES)) {
    const all = Object.entries(s.images);
    const tag = (t: string, from: J, title: string): J => ({ name: t, annotations: { 'openshift.io/display-name': title, 'openshift.io/provider-display-name': 'Red Hat, Inc.', description: s.description, tags: `builder,${name}`, version: version(t), ...(s.repo ? { sampleRepo: s.repo } : {}) }, from, generation: 1, importPolicy: { importMode: 'Legacy' }, referencePolicy: { type: 'Local' } });
    const newest = all[all.length - 1][0];
    stream(name, [...all.map(([t, ref]) => tag(t, { kind: 'DockerImage', name: ref }, `${s.title(t)} (UBI 9)`)), tag('latest', { kind: 'ImageStreamTag', name: `${name}:${newest}` }, `${s.title(newest)} (Latest)`)]);
  }
  for (const [name, image] of [['cli', 'cli'], ['tools', 'tools']]) stream(name, [{ name: 'latest', annotations: null, from: { kind: 'DockerImage', name: release(image) }, generation: 1, importPolicy: { importMode: 'Legacy' }, referencePolicy: { type: 'Source' } }]);
  streamController(ks, t0);
}
