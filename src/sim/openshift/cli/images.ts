/** `oc tag`, `oc import-image`, `oc create imagestream`. */
import { authorize, KubectlError, namespaceOf, parseFlags, type KCtx } from '../../kube/cli/common';
import { getObj, infoOf } from '../../kube/cluster';
import { dumpOrCreate } from '../../kube/cli/workloads';
import { ADMIN, allowed } from '../../kube/rbac';
import { resolveImage } from '../../kube/images';
import type { J } from '../../kube/types';
import { describeImageStream, dropTag } from '../build/kinds';
import { importTag, latestImage, newStream, pointTag, setSpecTag, splitTag } from '../build/streams';

function read(k: KCtx, ns: string, name: string): void {
  if (k.id === ADMIN) return;
  if (!allowed(k.ks, k.id, { verb: 'get', resource: 'imagestreams', group: 'image.openshift.io', namespace: ns, name })) throw new KubectlError(`Error from server (Forbidden): imagestreams.image.openshift.io "${name}" is forbidden: User "${k.id.user}" cannot get resource "imagestreams" in API group "image.openshift.io" in the namespace "${ns}"`);
}

export function tag(k: KCtx, argv: string[]): number {
  const f = parseFlags('tag', argv, { bool: ['d', 'delete', 'alias', 'reference', 'scheduled', 'insecure'], value: ['source', 'reference-policy', 'import-mode'], alias: { d: 'delete' } });
  const here = namespaceOf(k, f);
  const place = (ref: string): [string, string] => (ref.includes('/') ? [ref.split('/')[0], ref.split('/').slice(1).join('/')] : [here, ref]);
  if (f.flags.delete) {
    if (!f.args.length) throw new KubectlError("error: you must specify a source and at least one destination or one or more tags to delete\nSee 'oc tag -h' for help and examples");
    for (const a of f.args) {
      const [ns, t] = place(a);
      if (!/^[^:@]+:[^:@]+$/.test(t)) throw new KubectlError(`error: ${JSON.stringify(t)} must be of the form <stream_name>:<tag>`);
      authorize(k, 'delete', infoOf('ImageStreamTag'), ns, t);
      const [name, tg] = splitTag(t);
      const is = getObj(k.ks, 'ImageStream', ns, name);
      if (!is) {
        k.out(`Image stream ${JSON.stringify(name)} does not exist.\n`);
        return 0;
      }
      if (!dropTag(is, tg)) throw new KubectlError(`error: destination tag ${ns}/${t} does not exist.`);
      k.out(`Deleted tag ${ns}/${t}.\n`);
    }
    return 0;
  }
  if (f.args.length < 2) throw new KubectlError("error: you must specify a source and at least one destination or one or more tags to delete\nSee 'oc tag -h' for help and examples");
  const [src, ...dests] = f.args;
  const kind = String(f.flags.source ?? '').toLowerCase();
  if (kind && !/^(imagestreamtag|istag|imagestreamimage|isimage|dockerimage|docker|registry)$/.test(kind)) throw new KubectlError(`error: invalid source ${JSON.stringify(f.flags.source)}; valid values are docker, dockerimage, imagestreamimage, imagestreamtag, isimage, istag, registry`);
  for (const d of dests) if (!/^[^:@]+:[^:@]+$/.test(place(d)[1])) throw new KubectlError(`error: ${JSON.stringify(place(d)[1])} must be of the form <stream_name>:<tag>`);
  const [sns, sref] = place(src);
  const docker = kind ? /docker|registry/.test(kind) : src.split('/').length > 2 || (src.includes('/') && src.split('/')[0].includes('.')) || (!getObj(k.ks, 'ImageStream', sns, sref.split(/[:@]/)[0]) && resolveImage(k.ks, src).ok);
  for (const d of dests) {
    const [ns, t] = place(d);
    const [name, tg] = splitTag(t);
    if (!getObj(k.ks, 'Namespace', undefined, ns) && k.id === ADMIN) throw new KubectlError(`error: namespaces "${ns}" not found`);
    authorize(k, 'update', infoOf('ImageStreamTag'), ns, t);
    if (docker) {
      const is = getObj(k.ks, 'ImageStream', ns, name) ?? newStream(k.ks, k.now, ns, name);
      setSpecTag(is, tg, { kind: 'DockerImage', name: src }, { ...(f.flags.reference ? { reference: true } : {}), importPolicy: { importMode: 'Legacy', ...(f.flags.scheduled ? { scheduled: true } : {}) }, referencePolicy: { type: f.flags['reference-policy'] === 'local' ? 'Local' : 'Source' } });
      importTag(k.ks, k.now, is, tg, src);
      k.out(`Tag ${ns}/${t} set to ${src}.\n`);
      continue;
    }
    read(k, sns, sref.split(/[:@]/)[0]);
    const [sname, id] = sref.split('@');
    const item = id ? ((getObj(k.ks, 'ImageStream', sns, sname)?.status?.tags ?? []) as J[]).flatMap((x) => x.items ?? []).find((i: J) => i.image.startsWith(id)) : latestImage(k.ks, sns, sref);
    if (!item) {
      const what = id ? 'imagestreamimages' : 'imagestreamtags';
      throw new KubectlError(`Error from server (NotFound): ${what}.image.openshift.io "${id || sref.includes(':') ? sref : `${sref}:latest`}" not found`);
    }
    const from = f.flags.alias ? { kind: 'ImageStreamTag', name: splitTag(sref).join(':'), ...(sns === ns ? {} : { namespace: sns }) } : { kind: 'ImageStreamImage', name: `${sname.split(':')[0]}@${item.image}`, ...(sns === ns ? {} : { namespace: sns }) };
    if (f.flags.alias && (sns !== ns || splitTag(sref)[0] !== name)) throw new KubectlError('error: cannot set alias across different Image Streams');
    pointTag(k.ks, k.now, ns, t, item, from, f.flags.reference ? { reference: true } : {});
    k.out(f.flags.alias ? `Tag ${ns}/${t} set up to track ${sns}/${splitTag(sref).join(':')}.\n` : `Tag ${ns}/${t} set to ${sns}/${sname.split(':')[0]}@${item.image}.\n`);
  }
  return 0;
}

export function importImage(k: KCtx, argv: string[]): number {
  const f = parseFlags('import-image', argv, { bool: ['confirm', 'all', 'insecure', 'scheduled'], value: ['from', 'reference-policy', 'import-mode', 'dry-run', 'o', 'output'], alias: { o: 'output' } });
  if (f.flags.all) throw new KubectlError("opsipelago: 'oc import-image --all' is real, but not simulated; import one tag at a time");
  const ns = namespaceOf(k, f);
  const target = f.args[0];
  if (!target) throw new KubectlError('error: you must specify the name of an image stream');
  const last = target.split('/').pop()!;
  const [name, tg] = splitTag(last);
  let from = (f.flags.from as string | undefined) ?? (target.includes('/') ? target : undefined);
  authorize(k, 'create', { ...infoOf('ImageStream'), plural: 'imagestreamimports' }, ns);
  let is = getObj(k.ks, 'ImageStream', ns, name);
  if (!is) {
    if (!f.flags.confirm) throw new KubectlError(`error: no image stream named ${JSON.stringify(name)} exists, pass --confirm to create and import`);
    from ??= target;
    is = newStream(k.ks, k.now, ns, name);
  }
  const have = ((is.spec?.tags ?? []) as J[]).find((t) => t.name === tg);
  if (!from) {
    if (!have) throw new KubectlError(`error: the tag ${JSON.stringify(tg)} does not exist on the image stream - choose an existing tag to import or use the 'tag' command to create a new tag`);
    if (have.from?.kind !== 'DockerImage') throw new KubectlError(`error: tag ${JSON.stringify(tg)} points to existing ${have.from?.kind} ${JSON.stringify(have.from?.name)}, it cannot be re-imported`);
    from = have.from.name as string;
  } else if (have && have.from?.name !== from && !f.flags.confirm) throw new KubectlError(`error: the tag ${JSON.stringify(tg)} points to ${JSON.stringify(have.from?.name)} - use the 'tag' command if you want to change the source to ${JSON.stringify(from)}`);
  setSpecTag(is, tg, { kind: 'DockerImage', name: from }, { importPolicy: { importMode: 'Legacy', ...(f.flags.scheduled ? { scheduled: true } : {}) }, referencePolicy: { type: f.flags['reference-policy'] === 'local' ? 'Local' : 'Source' } });
  const r = importTag(k.ks, k.now, is, tg, from);
  if (!r.ok) {
    k.err(`error: tag ${tg} failed: ${r.message}\n`);
    k.out(`imagestream.image.openshift.io/${name} imported with errors\n\n${describeImageStream(is, k.ks, k.now)}`);
    throw new KubectlError('error: imported completed with errors');
  }
  k.out(`imagestream.image.openshift.io/${name} imported\n\n${describeImageStream(is, k.ks, k.now)}\n`);
  return 0;
}

export function createImageStream(k: KCtx, argv: string[]): number {
  const f = parseFlags('create imagestream', argv, { bool: ['lookup-local'], value: ['dry-run', 'o', 'output'], alias: { o: 'output' } });
  const name = f.args[0];
  if (!name) throw new KubectlError('error: imagestream name is required');
  return dumpOrCreate(k, f, { apiVersion: 'image.openshift.io/v1', kind: 'ImageStream', metadata: { name }, spec: { lookupPolicy: { local: !!f.flags['lookup-local'] } } });
}
