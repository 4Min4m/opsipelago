/** Images an OpenShift cluster runs and pulls: the platform's own (one release image repository) and public ones made for it. */
import { uid } from '../kube/cluster';
import { SYSTEM_IMAGES } from '../kube/cluster';
import type { AppSpec } from '../kube/types';
import { OCP_VERSION } from './types';

const RELEASE = 'quay.io/openshift-release-dev/ocp-v4.0-art-dev';
const refs = new Map<string, string>();

/** The release image of a platform component: every one is the same repository at another digest, and each version has its own. */
export function release(component: string, version = OCP_VERSION): string {
  const key = version === OCP_VERSION ? component : `${component}@${version}`;
  let ref = refs.get(key);
  if (!ref) {
    const hex = Array.from({ length: 3 }, (_, i) => uid(`ocp-${key}-${i}`).replace(/-/g, '')).join('').slice(0, 64);
    ref = `${RELEASE}@sha256:${hex}`;
    refs.set(key, ref);
  }
  return ref;
}

const COMPONENTS: Record<string, AppSpec> = {
  etcd: { listen: [2379, 2380], logs: ['{"level":"info","msg":"serving client traffic securely","traffic":"grpc+http","address":"[::]:2379"}'], memMi: 180, cpuM: 40 },
  'kube-apiserver': { listen: [6443], logs: ['I1103 08:59:58.000000      18 controller.go:667] quota admission added evaluator for: deployments.apps'], memMi: 900, cpuM: 180 },
  'openshift-apiserver': { listen: [8443], logs: ['I1103 08:59:58.000000       1 openshift_apiserver.go:512] Using default project node label selector: '], memMi: 140, cpuM: 12 },
  'oauth-server': { listen: [6443], logs: ['I1103 08:59:58.000000       1 secure_serving.go:213] Serving securely on [::]:6443'], memMi: 45, cpuM: 3 },
  console: { listen: [8443], logs: ['I1103 08:59:58.000000       1 main.go:654] Binding to [::]:8443...', 'I1103 08:59:58.000000       1 main.go:656] using TLS'], memMi: 60, cpuM: 3 },
  'cli-artifacts': { listen: [8080], logs: ['serving from /tmp/tmpk3x9'], memMi: 30, cpuM: 1 },
  'haproxy-router': { listen: [80, 443, 1936], logs: ['I1103 08:59:58.000000       1 template.go:560] "msg"="starting router" "logger"="router"', 'I1103 08:59:59.000000       1 router.go:669] "msg"="router reloaded" "logger"="template" "output"=" - Checking http://localhost:80 using PROXY protocol ...\\n - Health check ok : 0 retry attempt(s).\\n"'], memMi: 85, cpuM: 6 },
  'docker-registry': { listen: [5000], logs: ['time="2026-11-03T08:59:58Z" level=info msg="listening on :5000, tls"'], memMi: 60, cpuM: 2 },
  'metrics-server': { listen: [10250], logs: ['I1103 08:59:58.000000       1 secure_serving.go:213] Serving securely on [::]:10250'], memMi: 60, cpuM: 6 },
  prometheus: { listen: [9090], logs: ['ts=2026-11-03T08:59:58.000Z caller=main.go:1256 level=info msg="Server is ready to receive web requests."'], memMi: 1200, cpuM: 160 },
  'ovn-kubernetes': { logs: ['I1103 08:59:58.000000    2911 ovnkube.go:137] Parsed config file /run/ovnkube-config/ovnkube.conf'], memMi: 210, cpuM: 14 },
  'docker-builder': { memMi: 180, cpuM: 220 },
  cli: { shellImage: true, entrypoint: [], cmd: ['/bin/bash'], memMi: 6, cpuM: 0 },
  operator: { logs: ['I1103 08:59:58.000000       1 leaderelection.go:271] successfully acquired lease'], memMi: 55, cpuM: 5 },
  'nfs-provisioner': { logs: ['I1103 08:59:58.000000       1 controller.go:857] Started provisioner controller k8s-sigs.io/nfs-subdir-external-provisioner_nfs-client-provisioner!'], memMi: 14, cpuM: 1 },
  tools: { shellImage: true, entrypoint: [], cmd: ['/bin/sh'], memMi: 4, cpuM: 0 },
};

const HELLO_NGINX = '<html>\n  <body>\n    <h1>Hello, world from nginx!</h1>\n  </body>\n</html>\n';
const HTTPD_LOGS = ['AH00558: httpd: Could not reliably determine the server\'s fully qualified domain name, using {ip}. Set the \'ServerName\' directive globally to suppress this message', '[ssl:warn] [pid 1:tid 1] AH01909: {ip}:8443:0 server certificate does NOT include an ID which matches the server name', '[mpm_event:notice] [pid 1:tid 1] AH00489: Apache/2.4.62 (Red Hat Enterprise Linux) OpenSSL/3.2.2 configured -- resuming normal operations', "[core:notice] [pid 1:tid 1] AH00094: Command line: 'httpd -D FOREGROUND'"];

/** Public images that run under any user id: they listen above 1024 and write only where group 0 may. */
const PUBLIC: Record<string, AppSpec> = {
  'quay.io/redhattraining/hello-world-nginx:v1.0': { user: 1001, listen: [8080], http: { '/': { body: HELLO_NGINX } }, logs: [], memMi: 4, cpuM: 1 },
  'quay.io/redhattraining/hello-world-nginx:latest': { user: 1001, listen: [8080], http: { '/': { body: HELLO_NGINX } }, logs: [], memMi: 4, cpuM: 1 },
  'docker.io/openshift/hello-openshift:latest': { user: 1001, listen: [8080, 8888], http: { '/': { body: 'Hello OpenShift!\n' } }, logs: ['serving on 8888', 'serving on 8080'], memMi: 3, cpuM: 0, noShell: true },
  'docker.io/nginxinc/nginx-unprivileged:latest': { user: 101, listen: [8080], http: { '/': { body: '<!DOCTYPE html>\n<html>\n<head>\n<title>Welcome to nginx!</title>\n</head>\n<body>\n<h1>Welcome to nginx!</h1>\n</body>\n</html>\n' } }, logs: ['/docker-entrypoint.sh: Configuration complete; ready for start up', '{time} [notice] 1#1: nginx/1.27.2', '{time} [notice] 1#1: start worker processes'], memMi: 5, cpuM: 1 },
  'registry.access.redhat.com/ubi9/httpd-24:latest': { user: 1001, listen: [8080, 8443], http: { '/': { status: 403, body: '<!DOCTYPE html>\n<html>\n  <head><title>Test Page for the HTTP Server on Red Hat Enterprise Linux</title></head>\n  <body><h1>Red Hat Enterprise Linux <strong>Test Page</strong></h1></body>\n</html>\n' } }, logs: HTTPD_LOGS, memMi: 22, cpuM: 1 },
  'registry.access.redhat.com/ubi9/ubi:latest': { shellImage: true, entrypoint: [], cmd: ['/bin/bash'], memMi: 2, cpuM: 0 },
  'registry.access.redhat.com/ubi9/ubi-minimal:latest': { shellImage: true, entrypoint: [], cmd: ['/bin/bash'], memMi: 2, cpuM: 0 },
};

for (const [c, spec] of Object.entries(COMPONENTS)) SYSTEM_IMAGES[release(c)] = c === 'tools' ? spec : { process: `/usr/bin/${c}`, ...spec };
/** Make the platform images of another version known (a cluster at that version, or one that updates to it). */
export function knowRelease(version: string): void {
  for (const c of Object.keys(COMPONENTS)) SYSTEM_IMAGES[release(c, version)] ??= SYSTEM_IMAGES[release(c)];
}
export const PUBLIC_IMAGES = PUBLIC;
