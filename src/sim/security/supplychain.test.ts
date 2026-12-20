import { describe, expect, it } from 'vitest';
import { makeShell } from '../testing';
import { registryPush } from '../forge';

const shop = () => {
  const t = makeShell();
  registryPush(t.state, 'ghcr.io/acme/shop:1.0', 'a'.repeat(64));
  return t;
};

describe('SBOMs', () => {
  it('syft lists packages and writes CycloneDX / SPDX', () => {
    const t = makeShell();
    const table = t.run('syft nginx:1.27');
    expect(table.out).toMatch(/^NAME\s+VERSION\s+TYPE\n/);
    expect(table.out).toMatch(/libc6\s+2\.36-9\+deb12u8\s+deb/);
    t.setup('syft nginx:1.27 -o cyclonedx-json=sbom.cdx.json', 'syft nginx:1.27 -o spdx-json > sbom.spdx.json');
    const cdx = JSON.parse(t.read('/home/student/sbom.cdx.json'));
    expect(cdx.bomFormat).toBe('CycloneDX');
    expect(cdx.components.some((c: { purl: string }) => c.purl.startsWith('pkg:deb/debian/openssl@'))).toBe(true);
    expect(JSON.parse(t.read('/home/student/sbom.spdx.json')).spdxVersion).toBe('SPDX-2.3');
    expect(t.run('syft nope:1').err).toContain("could not determine source: errors occurred attempting to resolve 'nope:1'");
    expect(t.run('syft nginx:1.27 -o xml').err).toContain('unsupported output format "xml"');
  });

  it('trivy writes an SBOM and scans one', () => {
    const t = makeShell();
    t.setup('trivy image --format cyclonedx --output trivy.cdx.json nginx:1.27 2>/dev/null');
    expect(JSON.parse(t.read('/home/student/trivy.cdx.json')).metadata.tools.components[0].name).toBe('trivy');
    t.setup('syft nginx:1.27 -o cyclonedx-json=sbom.json');
    const r = t.run('trivy sbom --severity LOW sbom.json');
    expect(r.out).toContain('sbom.json (debian 12.7)');
    expect(r.out).toContain('CVE-2011-3374');
    expect(t.run('echo "{}" > bad.json; trivy sbom bad.json').err).toContain('SBOM decode error: failed to detect a format');
  });
});

describe('cosign', () => {
  it('reads COSIGN_PASSWORD from a VAR=value prefix too', () => {
    const t = shop();
    expect(t.run('COSIGN_PASSWORD=x cosign generate-key-pair').code).toBe(0);
    expect(t.run('cosign generate-key-pair').err).toContain('reading password');
  });

  it('generate-key-pair, sign by digest, verify; a new push of the tag is not signed', () => {
    const t = shop();
    t.setup('export COSIGN_PASSWORD=demo-pass', 'cosign generate-key-pair');
    expect(t.run('ls -l cosign.key').out).toMatch(/^-rw------- /);
    expect(t.read('/home/student/cosign.pub')).toMatch(/^-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE/);
    expect(t.run('cosign verify --key cosign.pub ghcr.io/acme/shop:1.0').err).toContain('Error: no signatures found');
    const s = t.run(`cosign sign --key cosign.key -y ghcr.io/acme/shop@sha256:${'a'.repeat(64)}`);
    expect(s.code).toBe(0);
    const v = t.run('cosign verify --key cosign.pub ghcr.io/acme/shop:1.0');
    expect(v.code).toBe(0);
    expect(JSON.parse(v.out)[0].critical.image['docker-manifest-digest']).toBe(`sha256:${'a'.repeat(64)}`);
    // another key does not match
    t.setup('cosign generate-key-pair --output-key-prefix other');
    expect(t.run('cosign verify --key other.pub ghcr.io/acme/shop:1.0').err).toContain('no matching signatures');
    // the tag moves to a new digest: unsigned
    registryPush(t.state, 'ghcr.io/acme/shop:1.0', 'b'.repeat(64));
    expect(t.run('cosign verify --key cosign.pub ghcr.io/acme/shop:1.0').err).toContain('no signatures found');
    expect(t.run('cosign triangulate ghcr.io/acme/shop:1.0').out).toBe(`ghcr.io/acme/shop:sha256-${'b'.repeat(64)}.sig\n`);
  });

  it('errors: wrong password, missing image, no consent', () => {
    const t = shop();
    t.setup('export COSIGN_PASSWORD=demo-pass', 'cosign generate-key-pair');
    t.setup('export COSIGN_PASSWORD=wrong');
    expect(t.run('cosign sign --key cosign.key -y ghcr.io/acme/shop:1.0').err).toContain('decrypt: encrypted: decryption failed');
    t.setup('export COSIGN_PASSWORD=demo-pass');
    expect(t.run('cosign sign --key cosign.key -y ghcr.io/acme/shop:2.0').err).toContain('MANIFEST_UNKNOWN: manifest unknown; unknown tag=2.0');
    expect(t.run('cosign sign --key cosign.key ghcr.io/acme/shop:1.0').err).toContain('user declined');
    const tag = t.run('cosign sign --key cosign.key -y ghcr.io/acme/shop:1.0');
    expect(tag.code).toBe(0);
  });

  it('attests an SBOM and verifies the attestation; tree shows both', () => {
    const t = shop();
    t.setup('export COSIGN_PASSWORD=demo-pass', 'cosign generate-key-pair', 'syft nginx:1.27 -o cyclonedx-json=sbom.json', 'cosign attest --key cosign.key -y --type cyclonedx --predicate sbom.json ghcr.io/acme/shop:1.0', 'cosign sign --key cosign.key -y ghcr.io/acme/shop:1.0');
    const v = t.run('cosign verify-attestation --key cosign.pub --type cyclonedx ghcr.io/acme/shop:1.0');
    expect(v.code).toBe(0);
    const stmt = JSON.parse(atob(JSON.parse(v.out).payload));
    expect(stmt.predicateType).toBe('https://cyclonedx.org/bom');
    expect(stmt.predicate.bomFormat).toBe('CycloneDX');
    expect(t.run('cosign verify-attestation --key cosign.pub --type spdxjson ghcr.io/acme/shop:1.0').err).toContain('none of the attestations matched the predicate type: spdxjson, found: cyclonedx');
    const tree = t.run('cosign tree ghcr.io/acme/shop:1.0').out;
    expect(tree).toContain('💾 Attestations for an image tag');
    expect(tree).toContain('🔐 Signatures for an image tag');
  });
});
