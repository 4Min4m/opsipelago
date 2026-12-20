/**
 * cosign (Sigstore): key pairs, image signatures and attestations kept next to the image in the
 * registry (`repo:sha256-<digest>.sig` / `.att`). Signatures belong to a digest: a tag pushed again
 * points at a new digest that is not signed. Key-based signing only (no keyless/OIDC here).
 */
import { fullImageRef } from '../forge';
import type { CommandContext, CommandDef } from '../shell/types';
import type { SimState } from '../state';

const VERSION = 'v2.4.1';

const hash = (s: string) => {
  let h = 0x811c9dc5;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
};
const wrap = (b64: string) => b64.match(/.{1,64}/g)!.join('\n');
const PUB_PREFIX = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE';

function pem(kind: string, body: string): string {
  return `-----BEGIN ${kind}-----\n${wrap(body)}\n-----END ${kind}-----\n`;
}

/** Key id and password hash from a private key file; key id from a public key file. */
function readPrivate(text: string): { keyId: string; pw: string } | undefined {
  const m = /-----BEGIN ENCRYPTED SIGSTORE PRIVATE KEY-----\n([\s\S]+?)\n-----END/.exec(text);
  if (!m) return undefined;
  try {
    const doc = JSON.parse(atob(m[1].replace(/\n/g, '')));
    const [keyId, pw] = atob(doc.ciphertext).split('|');
    return { keyId, pw };
  } catch {
    return undefined;
  }
}

export function readPublic(text: string): string | undefined {
  const m = /-----BEGIN PUBLIC KEY-----\n([\s\S]+?)\n-----END/.exec(text);
  if (!m) return undefined;
  const body = m[1].replace(/\n/g, '');
  if (!body.startsWith(PUB_PREFIX)) return undefined;
  try {
    return /^dq:([0-9a-f]+)/.exec(atob(body.slice(PUB_PREFIX.length)))?.[1];
  } catch {
    return undefined;
  }
}

interface Resolved {
  repo: string;
  digest: string;
  shown: string;
  byTag: boolean;
}

/** An image reference → its repository and digest in the registry. */
export function resolve(state: SimState, ref: string): Resolved | string {
  const reg = state.registry?.images ?? {};
  const at = ref.indexOf('@');
  if (at > 0) {
    const repo = fullImageRef(ref.slice(0, at)).replace(/:[^/:]+$/, '');
    const digest = ref.slice(at + 1).replace(/^sha256:/, '');
    const found = Object.entries(reg).find(([k, v]) => k.replace(/:[^/:]+$/, '') === repo && v.digest.replace(/^sha256:/, '') === digest);
    if (!found) return `GET https://${repo.split('/')[0]}/v2/${repo.split('/').slice(1).join('/')}/manifests/sha256:${digest}: MANIFEST_UNKNOWN: manifest unknown; unknown digest=sha256:${digest}`;
    return { repo, digest, shown: ref, byTag: false };
  }
  const full = fullImageRef(ref);
  const img = reg[full];
  const repo = full.replace(/:[^/:]+$/, '');
  if (!img) return `GET https://${repo.split('/')[0]}/v2/${repo.split('/').slice(1).join('/')}/manifests/${full.split(':').pop()}: MANIFEST_UNKNOWN: manifest unknown; unknown tag=${full.split(':').pop()}`;
  return { repo, digest: img.digest.replace(/^sha256:/, ''), shown: ref, byTag: true };
}

function password(ctx: CommandContext): string | undefined {
  if ('COSIGN_PASSWORD' in ctx.env) return ctx.env.COSIGN_PASSWORD;
  const line = ctx.stdin.split('\n')[0];
  return ctx.stdin ? line : undefined;
}

function flagsOf(args: string[]): { opts: Record<string, string>; bools: Set<string>; pos: string[] } {
  const opts: Record<string, string> = {};
  const bools = new Set<string>();
  const pos: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const m = /^--?([\w-]+)(?:=(.*))?$/.exec(a);
    if (!m) pos.push(a);
    else if (m[2] !== undefined) opts[m[1]] = m[2];
    else if (['y', 'yes', 'insecure-ignore-tlog', 'allow-insecure-registry', 'recursive'].includes(m[1])) bools.add(m[1]);
    else opts[m[1]] = args[++i] ?? '';
  }
  return { opts, bools, pos };
}

const fail = (ctx: CommandContext, msg: string) => {
  ctx.err(`Error: ${msg}\nmain.go:74: error during command execution: ${msg}\n`);
  return 1;
};

const TAG_WARNING = (ref: string) => `WARNING: Image reference ${ref} uses a tag, not a digest, to identify the image to sign.\n    This can lead you to sign a different image than the intended one. Please use a\n    digest (example.com/ubuntu@sha256:abc123...) rather than tag\n    (example.com/ubuntu:latest) for the input to cosign. The ability to refer to\n    images by tag will be removed in a future release.\n\n`;

/** sign and attest share key loading, image resolution and the transparency-log consent. */
function signer(ctx: CommandContext, verb: string, f: ReturnType<typeof flagsOf>): { keyId: string; img: Resolved } | number {
  const ref = f.pos[0];
  if (!ref) {
    ctx.err(`Error: ${verb} requires at least 1 arg(s), only received 0\n`);
    return 1;
  }
  if (!f.opts.key) return fail(ctx, `${verb}ing [${ref}]: opsipelago: keyless signing (Fulcio/OIDC) needs a browser; use --key cosign.key`);
  let keyText: string;
  try {
    keyText = ctx.vfs.readFile(ctx.resolve(f.opts.key));
  } catch {
    return fail(ctx, `${verb}ing [${ref}]: getting signer: reading key: open ${f.opts.key}: no such file or directory`);
  }
  const key = readPrivate(keyText);
  if (!key) return fail(ctx, `${verb}ing [${ref}]: getting signer: reading key: invalid pem block`);
  const pw = password(ctx);
  if (pw === undefined) return fail(ctx, `${verb}ing [${ref}]: getting signer: reading key: reading password: inappropriate ioctl for device (set COSIGN_PASSWORD)`);
  if (hash(pw) !== key.pw) return fail(ctx, `${verb}ing [${ref}]: getting signer: reading key: decrypt: encrypted: decryption failed`);
  const img = resolve(ctx.state, ref);
  if (typeof img === 'string') return fail(ctx, `${verb}ing [${ref}]: accessing entity: ${img}`);
  const tlog = f.opts['tlog-upload'] !== 'false';
  if (tlog && !f.bools.has('y') && !f.bools.has('yes')) {
    ctx.note('\n\tThe sigstore service, hosted by sigstore a Series of LF Projects, LLC, is provided pursuant to the Hosted Project Tools Terms of Use, available at https://lfprojects.org/policies/hosted-project-tools-terms-of-use/.\n\tNote that if your submission includes personal data associated with this signed artifact, it will be part of an immutable record.\n\tThis may include the email address associated with the account with which you authenticate your contractual Agreement.\n\tThis information will be used for signing this artifact and will be stored in public transparency logs and cannot be removed later, and is subject to the Immutable Record notice at https://lfprojects.org/policies/hosted-project-tools-immutable-records/.\n\nBy typing \'y\', you attest that (1) you are not submitting the personal data of any other person; and (2) you understand and agree to the statement and the Agreement terms at the URLs listed above.\nAre you sure you would like to continue? [y/N] ');
    const answer = ctx.stdin.split('\n')[ctx.state.exported.includes('COSIGN_PASSWORD') ? 0 : 1] ?? '';
    if (!/^y/i.test(answer.trim())) return fail(ctx, `${verb}ing [${ref}]: user declined`);
  }
  if (img.byTag && verb === 'sign') ctx.note(TAG_WARNING(ref));
  return { keyId: key.keyId, img };
}

const tlogIndex = (s: string) => 147_600_000 + (parseInt(hash(s), 16) % 99_999);

function generate(ctx: CommandContext, f: ReturnType<typeof flagsOf>): number {
  const pw = password(ctx);
  if (pw === undefined) return fail(ctx, 'generating key pair: getting password: reading password: inappropriate ioctl for device (set COSIGN_PASSWORD, empty for no password)');
  const prefix = f.opts['output-key-prefix'] ?? 'cosign';
  const keyFile = ctx.resolve(`${prefix}.key`);
  if (ctx.vfs.exists(keyFile)) return fail(ctx, `generating key pair: open ${prefix}.key: file exists (refusing to overwrite; remove it first)`);
  const keyId = hash(`${ctx.state.clock}:${ctx.state.cwd}:${prefix}`) + hash(`${prefix}:${ctx.state.clock}`);
  const salt = btoa(hash(keyId + 'salt').repeat(4));
  const priv = btoa(JSON.stringify({ kdf: { name: 'scrypt', params: { N: 65536, r: 8, p: 1 }, salt }, cipher: { name: 'nacl/secretbox', nonce: btoa(hash(keyId + 'nonce').repeat(3)) }, ciphertext: btoa(`${keyId}|${hash(pw)}`) }));
  const pub = PUB_PREFIX + btoa(`dq:${keyId}:${'x'.repeat(40)}`).replace(/=+$/, '');
  ctx.vfs.writeFile(keyFile, pem('ENCRYPTED SIGSTORE PRIVATE KEY', priv));
  ctx.vfs.chmod(keyFile, 0o600);
  ctx.vfs.writeFile(ctx.resolve(`${prefix}.pub`), pem('PUBLIC KEY', pub));
  ctx.note(`Private key written to ${prefix}.key\nPublic key written to ${prefix}.pub\n`);
  return 0;
}

function verify(ctx: CommandContext, f: ReturnType<typeof flagsOf>, kind: 'sig' | 'att'): number {
  const ref = f.pos[0];
  if (!ref) {
    ctx.err('Error: verify requires at least 1 arg(s), only received 0\n');
    return 1;
  }
  if (!f.opts.key) return fail(ctx, 'opsipelago: keyless verification (--certificate-identity, --certificate-oidc-issuer) is not simulated; use --key cosign.pub');
  let pubText: string;
  try {
    pubText = ctx.vfs.readFile(ctx.resolve(f.opts.key));
  } catch {
    return fail(ctx, `loading public key: open ${f.opts.key}: no such file or directory`);
  }
  const keyId = readPublic(pubText);
  if (!keyId) return fail(ctx, 'loading public key: PEM decoding failed');
  const img = resolve(ctx.state, ref);
  if (typeof img === 'string') return fail(ctx, img);
  type Entry = { keyId: string; type?: string; predicate?: unknown; at: number };
  const store: Record<string, Entry[]> | undefined = kind === 'sig' ? ctx.state.registry?.signatures : ctx.state.registry?.attestations;
  const entries = (store?.[`${img.repo}@sha256:${img.digest}`] ?? []).filter((e) => kind === 'sig' || !f.opts.type || e.type === f.opts.type);
  if (!entries.length) {
    ctx.err(kind === 'sig' ? `Error: no signatures found\nmain.go:69: error during command execution: no signatures found\n` : `Error: none of the attestations matched the predicate type: ${f.opts.type ?? 'custom'}, found: ${[...new Set((store?.[`${img.repo}@sha256:${img.digest}`] ?? []).map((e) => e.type))].join(',') || ''}\nmain.go:74: error during command execution: none of the attestations matched the predicate type\n`);
    return 1;
  }
  const mine = entries.filter((e) => e.keyId === keyId);
  if (!mine.length) {
    ctx.err(`Error: no matching ${kind === 'sig' ? 'signatures' : 'attestations'}: invalid signature when validating ASN.1 encoded signature\nmain.go:69: error during command execution: no matching ${kind === 'sig' ? 'signatures' : 'attestations'}: invalid signature when validating ASN.1 encoded signature\n`);
    return 1;
  }
  ctx.note(`\nVerification for ${img.shown} --\nThe following checks were performed on each of these signatures:\n  - The cosign claims were validated\n  - Existence of the claims in the transparency log was verified offline\n  - The signatures were verified against the specified public key\n`);
  if (kind === 'sig') {
    ctx.out(JSON.stringify(mine.map(() => ({ critical: { identity: { 'docker-reference': img.repo }, image: { 'docker-manifest-digest': `sha256:${img.digest}` }, type: 'cosign container image signature' }, optional: null }))) + '\n');
  } else {
    for (const e of mine) {
      const statement = { _type: 'https://in-toto.io/Statement/v0.1', predicateType: e.type === 'cyclonedx' ? 'https://cyclonedx.org/bom' : e.type === 'spdxjson' ? 'https://spdx.dev/Document' : e.type, subject: [{ name: img.repo, digest: { sha256: img.digest } }], predicate: e.predicate };
      ctx.out(JSON.stringify({ payloadType: 'application/vnd.in-toto+json', payload: btoa(unescape(encodeURIComponent(JSON.stringify(statement)))), signatures: [{ keyid: '', sig: btoa(hash(e.keyId + img.digest).repeat(8)) }] }) + '\n');
    }
  }
  return 0;
}

export const cosign: CommandDef = {
  name: 'cosign',
  summary: 'sign and verify container images and attestations (key pairs: generate-key-pair, sign, verify, attest)',
  run(ctx) {
    const [sub, ...rest] = ctx.args;
    const f = flagsOf(rest);
    switch (sub) {
      case 'version':
      case '--version':
        ctx.out(`  ______   ______        _______. __    _______ .__   __.\n /      | /  __  \\      /       ||  |  /  _____||  \\ |  |\n|  ,----'|  |  |  |    |   (----\`|  | |  |  __  |   \\|  |\n|  |     |  |  |  |     \\   \\    |  | |  | |_ | |  . \`  |\n|  \`----.|  \`--'  | .----)   |   |  | |  |__| | |  |\\   |\n \\______| \\______/  |_______/    |__|  \\______| |__| \\__|\ncosign: A tool for Container Signing, Verification and Storage in an OCI registry.\n\nGitVersion:    ${VERSION}\nGitTreeState:  clean\nPlatform:      linux/amd64\n`);
        return 0;
      case 'generate-key-pair':
        return generate(ctx, f);
      case 'sign':
      case 'attest': {
        const s = signer(ctx, sub, f);
        if (typeof s === 'number') return s;
        const reg = (ctx.state.registry ??= { images: {} });
        const key = `${s.img.repo}@sha256:${s.img.digest}`;
        if (sub === 'sign') {
          ctx.note(`${f.opts['tlog-upload'] === 'false' ? '' : `tlog entry created with index: ${tlogIndex(key + ctx.state.clock)}\n`}Pushing signature to: ${s.img.repo}\n`);
          ((reg.signatures ??= {})[key] ??= []).push({ keyId: s.keyId, at: ctx.state.clock });
          return 0;
        }
        const pred = f.opts.predicate;
        if (!pred) return fail(ctx, 'required flag(s) "predicate" not set');
        let predicate: unknown;
        try {
          const text = ctx.vfs.readFile(ctx.resolve(pred));
          try {
            predicate = JSON.parse(text);
          } catch {
            predicate = text;
          }
        } catch {
          return fail(ctx, `open ${pred}: no such file or directory`);
        }
        const type = f.opts.type ?? 'custom';
        ctx.note(`Using payload from: ${pred}\n${f.opts['tlog-upload'] === 'false' ? '' : `tlog entry created with index: ${tlogIndex(key + type + ctx.state.clock)}\n`}`);
        ((reg.attestations ??= {})[key] ??= []).push({ keyId: s.keyId, type, predicate, at: ctx.state.clock });
        return 0;
      }
      case 'verify':
        return verify(ctx, f, 'sig');
      case 'verify-attestation':
        return verify(ctx, f, 'att');
      case 'triangulate':
      case 'tree': {
        const ref = f.pos[0];
        const img = ref ? resolve(ctx.state, ref) : 'image reference required';
        if (typeof img === 'string') return fail(ctx, img);
        const key = `${img.repo}@sha256:${img.digest}`;
        const sigRef = `${img.repo}:sha256-${img.digest}.${f.opts.type === 'attestation' ? 'att' : 'sig'}`;
        if (sub === 'triangulate') {
          ctx.out(sigRef + '\n');
          return 0;
        }
        const sigs = ctx.state.registry?.signatures?.[key] ?? [];
        const atts = ctx.state.registry?.attestations?.[key] ?? [];
        let out = `📦 Supply Chain Security Related artifacts for an image: ${ref}\n`;
        if (!sigs.length && !atts.length) out += 'No Supply Chain Security Related Artifacts artifacts found for image ' + ref + ',\n start creating one with simply running$ cosign sign <img>\n';
        if (atts.length) out += `└── 💾 Attestations for an image tag: ${img.repo}:sha256-${img.digest}.att\n` + atts.map((a) => `   └── 🍒 sha256:${hash(a.keyId + a.type).repeat(8)}\n`).join('');
        if (sigs.length) out += `└── 🔐 Signatures for an image tag: ${img.repo}:sha256-${img.digest}.sig\n` + sigs.map((a) => `   └── 🍒 sha256:${hash(a.keyId + 'sig').repeat(8)}\n`).join('');
        ctx.out(out);
        return 0;
      }
      case undefined:
      case 'help':
      case '--help':
        ctx.out('A tool for Container Signing, Verification and Storage in an OCI registry.\n\nUsage:\n  cosign [command]\n\nAvailable Commands:\n  attest              Attest the supplied container image.\n  generate-key-pair   Generates a key-pair.\n  sign                Sign the supplied container image.\n  tree                Display supply chain security related artifacts for an image such as signatures, SBOMs and attestations\n  triangulate         Outputs the located cosign image reference. This is the location where cosign stores the specified artifact type.\n  verify              Verify a signature on the supplied container image\n  verify-attestation  Verify an attestation on the supplied container image\n  version             Prints the version\n');
        return 0;
      default:
        ctx.err(`Error: unknown command "${sub}" for "cosign"\nRun 'cosign --help' for usage.\n`);
        return 1;
    }
  },
};
