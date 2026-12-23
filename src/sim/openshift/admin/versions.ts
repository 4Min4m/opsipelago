/**
 * The OpenShift releases this simulator knows, and the update graph between them (what Red Hat's update service answers for
 * a channel). The version numbers follow the real scheme; which patch releases exist and their one known issue are made up
 * for practice.
 */
import { release } from '../images';
import { OCP_VERSION } from '../types';

export interface Release {
  version: string;
  k8s: string;
  /** Red Hat Enterprise Linux CoreOS on the nodes. */
  coreos: string;
  rhel: string;
  kernel: string;
  crio: string;
}

const rel = (version: string, k8s: string, coreos: string, kernel: string, crio: string): Release => ({ version, k8s, coreos, rhel: coreos.split('.').slice(0, 2).join('.'), kernel: `5.14.0-${kernel}.el9_6.x86_64`, crio: `cri-o://${crio}.el9` });

export const RELEASES: Release[] = [
  rel('4.21.9', 'v1.34.4', '9.6.20260803-0', '570.42.2', '1.34.3-2.rhaos4.21'),
  rel('4.21.14', 'v1.34.6', '9.6.20260907-0', '570.49.1', '1.34.4-1.rhaos4.21'),
  rel('4.21.17', 'v1.34.7', '9.6.20261005-0', '570.58.1', '1.34.5-1.rhaos4.21'),
  rel(OCP_VERSION, 'v1.35.2', '9.6.20261012-0', '570.60.1', '1.35.1-4.rhaos4.22'),
  rel('4.22.4', 'v1.35.2', '9.6.20261019-0', '570.62.1', '1.35.1-5.rhaos4.22'),
  rel('4.22.5', 'v1.35.3', '9.6.20261022-0', '570.64.1', '1.35.2-1.rhaos4.22'),
  rel('4.22.6', 'v1.35.3', '9.6.20261026-0', '570.66.1', '1.35.2-1.rhaos4.22'),
  rel('4.22.7', 'v1.35.4', '9.6.20261030-0', '570.69.1', '1.35.3-1.rhaos4.22'),
];

export const releaseOf = (version: string): Release | undefined => RELEASES.find((r) => r.version === version);
export const minorOf = (v: string) => v.split('.').slice(0, 2).join('.');
const patch = (v: string) => Number(v.split('.')[2]);
/** Newest first. */
export const newest = (a: string, b: string) => Number(b.split('.')[1]) - Number(a.split('.')[1]) || patch(b) - patch(a);
export const nextMinor = (minor: string) => `4.${Number(minor.split('.')[1]) + 1}`;

/** The release image of a version (by digest, as the update service names it). */
export const releaseImage = (version: string) => `quay.io/openshift-release-dev/ocp-release@sha256:${release('release', version).slice(-64)}`;

// ------------------------------------------------------------------ channels

/** Releases that are not in every channel of their minor version yet. */
const ONLY: Record<string, string[]> = { '4.22.7': ['candidate', 'fast'] };
const PREFIXES = ['candidate', 'eus', 'fast', 'stable'];

export function channelsOf(version: string): string[] {
  const own = minorOf(version);
  const minors = own === '4.21' ? ['4.21', '4.22'] : [own];
  return PREFIXES.flatMap((p) => minors.filter((m) => (p !== 'eus' || m === '4.22') && inChannel(version, `${p}-${m}`)).map((m) => `${p}-${m}`));
}

/** A channel holds the releases of its own minor version, and those of the one before that lead there. */
function inChannel(version: string, channel: string): boolean {
  const m = /^(candidate|eus|fast|stable)-(4\.\d+)$/.exec(channel);
  if (!m) return false;
  if (ONLY[version] && !ONLY[version].includes(m[1])) return false;
  return minorOf(version) === m[2] || (nextMinor(minorOf(version)) === m[2] && patch(version) >= 9);
}

export interface KnownIssue {
  reason: string;
  message: string;
  url: string;
}
const ISSUES: Record<string, KnownIssue> = {
  '4.22.5': { reason: 'SlowRouterReload', message: 'On clusters with many routes, routers can answer with errors for some minutes after this update. A later release has the fix.', url: 'https://example.com/lab/slow-router-reload' },
};

export interface Updates {
  available: string[];
  conditional: { version: string; issue: KnownIssue }[];
}

/** Where a cluster at `from` can go in `channel`. The next minor version takes a recent patch release first (4.21.14 or later). */
export function updatesFrom(from: string, channel: string | undefined): Updates {
  const all = RELEASES.map((r) => r.version)
    .filter((v) => channel && inChannel(from, channel) && inChannel(v, channel) && newest(from, v) > 0)
    .filter((v) => minorOf(v) === minorOf(from) || patch(from) >= 14)
    .sort(newest);
  return { available: all.filter((v) => !ISSUES[v]), conditional: all.filter((v) => ISSUES[v]).map((version) => ({ version, issue: ISSUES[version] })) };
}
