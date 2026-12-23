import { describe, expect, it } from 'vitest';
import { evaluateInfra } from '../../game/infraChecks';
import { httpRequest, parseUrl } from '../net';
import { liveCharges } from './costs';
import { attachWorld } from '../machines';
import { cloud, network, q, USER_DATA } from './testkit';

const DAY = 86_400_000;
type T = ReturnType<typeof cloud>;
const json = (t: T, path: string, v: unknown) => t.setup(`cat > ${path} <<'EOF'\n${JSON.stringify(v)}\nEOF`);

/** A registered domain, parked at another DNS provider. */
function domain(t: T, name = 'opsi-shop.com') {
  t.state.aws!.route53 = { domains: [{ name, nameservers: ['ns1.parked-dns.example', 'ns2.parked-dns.example'], created: 0, expires: t.state.clock + 300 * DAY }], zones: [], changes: [] };
}
const zoneOf = (t: T, name = 'opsi-shop.com', ref = 'r1') => q(t, `aws route53 create-hosted-zone --name ${name} --caller-reference ${ref} --query HostedZone.Id --output text`).replace('/hostedzone/', '');
function delegate(t: T, zone: string, name = 'opsi-shop.com') {
  const ns = q(t, `aws route53 get-hosted-zone --id ${zone} --query 'DelegationSet.NameServers[]' --output text`).split(/\s+/);
  q(t, `aws route53domains update-domain-nameservers --domain-name ${name} --nameservers ${ns.map((n) => `Name=${n}`).join(' ')}`);
  return ns;
}
const rec = (Action: string, Name: string, Type: string, values: string[], TTL = 300) => ({ Action, ResourceRecordSet: { Name, Type, TTL, ResourceRecords: values.map((Value) => ({ Value })) } });
function change(t: T, zone: string, ...Changes: unknown[]) {
  json(t, 'c.json', { Changes });
  return t.run(`aws route53 change-resource-record-sets --hosted-zone-id ${zone} --change-batch file://c.json`);
}

/** A load balancer with one nginx server behind it. */
function shop(t: T) {
  const n = network(t);
  t.setup(`cat > ud.sh <<'EOF'\n${USER_DATA}EOF`, `aws ec2 authorize-security-group-ingress --group-id ${n.albSg} --protocol tcp --port 443 --cidr 0.0.0.0/0`);
  const id = q(t, `aws ec2 run-instances --image-id ami-04b70fa74e45c3917 --instance-type t3.micro --security-group-ids ${n.webSg} --subnet-id ${n.subnets[0]} --user-data file://ud.sh --query 'Instances[0].InstanceId' --output text`);
  const lb = q(t, `aws elbv2 create-load-balancer --name shop --subnets ${n.subnets.join(' ')} --security-groups ${n.albSg} --query 'LoadBalancers[0].LoadBalancerArn' --output text`);
  const tg = q(t, `aws elbv2 create-target-group --name web --protocol HTTP --port 80 --vpc-id ${n.vpc} --query 'TargetGroups[0].TargetGroupArn' --output text`);
  q(t, `aws elbv2 register-targets --target-group-arn ${tg} --targets Id=${id}`);
  const http = q(t, `aws elbv2 create-listener --load-balancer-arn ${lb} --protocol HTTP --port 80 --default-actions Type=forward,TargetGroupArn=${tg} --query 'Listeners[0].ListenerArn' --output text`);
  q(t, `aws elbv2 wait load-balancer-available --load-balancer-arns ${lb}`);
  t.setup('sleep 300');
  const [dns, hz] = q(t, `aws elbv2 describe-load-balancers --names shop --query 'LoadBalancers[0].[DNSName,CanonicalHostedZoneId]' --output text`).split(/\s+/);
  return { ...n, id, lb, tg, http, dns, hz };
}
const alias = (Name: string, dns: string, hz: string) => ({ Action: 'UPSERT', ResourceRecordSet: { Name, Type: 'A', AliasTarget: { HostedZoneId: hz, DNSName: dns, EvaluateTargetHealth: false } } });

function certify(t: T, zone: string, name: string, sans = '') {
  const arn = q(t, `aws acm request-certificate --domain-name ${name} --validation-method DNS ${sans} --query CertificateArn --output text`);
  const opts = JSON.parse(q(t, `aws acm describe-certificate --certificate-arn ${arn} --query Certificate.DomainValidationOptions`)) as { ResourceRecord: { Name: string; Value: string } }[];
  const r = change(t, zone, ...opts.map((o) => rec('UPSERT', o.ResourceRecord.Name, 'CNAME', [o.ResourceRecord.Value])));
  expect(r.err).toBe('');
  q(t, `aws acm wait certificate-validated --certificate-arn ${arn}`);
  return arn;
}

describe('Route 53', () => {
  it('a zone answers only once the domain is delegated to it', () => {
    const t = cloud();
    domain(t);
    const z = zoneOf(t);
    expect(change(t, z, rec('CREATE', 'www.opsi-shop.com', 'A', ['192.0.2.10'])).out).toContain('"PENDING"');
    expect(t.run('dig +short www.opsi-shop.com').out).toBe('');
    const ns = JSON.parse(q(t, `aws route53 get-hosted-zone --id ${z} --query DelegationSet.NameServers`)) as string[];
    expect(ns).toHaveLength(4);
    expect(t.run(`dig +short www.opsi-shop.com @${ns[0]}`).out).toBe('192.0.2.10\n');
    delegate(t, z);
    expect(t.run('dig +short www.opsi-shop.com').out).toBe('192.0.2.10\n');
    expect(t.run('dig +short NS opsi-shop.com').out.split('\n').filter(Boolean).sort()).toEqual(ns.map((n) => `${n}.`).sort());
    expect(evaluateInfra({ type: 'awsResource', kind: 'hostedZone', where: { name: 'opsi-shop.com', delegated: true } }, t.state)).toBe(true);
  });

  it('a recreated zone has other nameservers: the old delegation gives SERVFAIL', () => {
    const t = cloud();
    domain(t);
    const z = zoneOf(t);
    delegate(t, z);
    q(t, `aws route53 delete-hosted-zone --id ${z}`);
    const again = zoneOf(t, 'opsi-shop.com', 'r2');
    expect(again).not.toBe(z);
    expect(t.run('dig opsi-shop.com').out).toContain('status: SERVFAIL');
    expect(t.run('curl http://opsi-shop.com').err).toContain('(6) Could not resolve host: opsi-shop.com');
  });

  it('waits for a change, lists records in order and answers wildcards', () => {
    const t = cloud();
    domain(t);
    const z = zoneOf(t);
    delegate(t, z);
    const id = JSON.parse(change(t, z, rec('CREATE', '*.opsi-shop.com', 'CNAME', ['opsi-shop.com']), rec('CREATE', 'opsi-shop.com', 'A', ['192.0.2.1'])).out).ChangeInfo.Id;
    q(t, `aws route53 wait resource-record-sets-changed --id ${id}`);
    expect(q(t, `aws route53 get-change --id ${id} --query ChangeInfo.Status --output text`)).toBe('INSYNC');
    expect(JSON.parse(q(t, `aws route53 list-resource-record-sets --hosted-zone-id ${z} --query 'ResourceRecordSets[].[Name,Type]'`))).toEqual([['opsi-shop.com.', 'A'], ['opsi-shop.com.', 'NS'], ['opsi-shop.com.', 'SOA'], ['\\052.opsi-shop.com.', 'CNAME']]);
    expect(t.run('dig +short blog.opsi-shop.com').out).toBe('opsi-shop.com.\n192.0.2.1\n');
  });

  it('a subdomain zone needs an NS record in its parent', () => {
    const t = cloud();
    domain(t);
    const z = zoneOf(t);
    delegate(t, z);
    const dev = zoneOf(t, 'dev.opsi-shop.com', 'r2');
    change(t, dev, rec('CREATE', 'api.dev.opsi-shop.com', 'A', ['192.0.2.7']));
    expect(t.run('dig +short api.dev.opsi-shop.com').out).toBe('');
    const ns = JSON.parse(q(t, `aws route53 get-hosted-zone --id ${dev} --query DelegationSet.NameServers`)) as string[];
    change(t, z, rec('CREATE', 'dev.opsi-shop.com', 'NS', ns));
    expect(t.run('dig +short api.dev.opsi-shop.com').out).toBe('192.0.2.7\n');
  });

  it('refuses bad changes with Route 53 wording, and applies none of the batch', () => {
    const t = cloud();
    domain(t);
    const z = zoneOf(t);
    change(t, z, rec('CREATE', 'www.opsi-shop.com', 'A', ['192.0.2.1']));
    const bad = (...c: unknown[]) => {
      const r = change(t, z, ...c);
      expect(r.code).toBe(254);
      return r.err;
    };
    expect(bad(rec('CREATE', 'ok.opsi-shop.com', 'A', ['192.0.2.2']), rec('CREATE', 'www.opsi-shop.com', 'A', ['192.0.2.1']))).toContain("An error occurred (InvalidChangeBatch) when calling the ChangeResourceRecordSets operation: [Tried to create resource record set [name='www.opsi-shop.com.', type='A'] but it already exists]");
    expect(q(t, `aws route53 list-resource-record-sets --hosted-zone-id ${z}`)).not.toContain('ok.opsi-shop.com');
    expect(bad(rec('CREATE', 'opsi-shop.com', 'CNAME', ['x.example.com']))).toContain('is not permitted at apex in zone opsi-shop.com.');
    expect(bad(rec('CREATE', 'www.other.com', 'A', ['192.0.2.1']))).toContain('is not permitted in zone opsi-shop.com.');
    expect(bad(rec('CREATE', 'www.opsi-shop.com', 'CNAME', ['x.example.com']))).toContain('conflicts with other records with the same DNS name');
    expect(bad(rec('CREATE', 'txt.opsi-shop.com', 'TXT', ['hello']))).toContain('Value should be enclosed in quotation marks');
    expect(bad(rec('CREATE', 'a.opsi-shop.com', 'A', ['300.1.1.1']))).toContain('ARRDATAIllegalIPv4Address');
    expect(bad(rec('DELETE', 'nope.opsi-shop.com', 'A', ['192.0.2.1']))).toContain('but it was not found');
    expect(bad(rec('DELETE', 'www.opsi-shop.com', 'A', ['192.0.2.9']))).toContain('do not match the current values');
    expect(bad(alias('opsi-shop.com', 'gone-1.us-east-1.elb.amazonaws.com', 'Z35SXDOTRQ7X7K'))).toContain('but that target was not found');
    expect(t.run(`aws route53 delete-hosted-zone --id ${z}`).err).toContain('(HostedZoneNotEmpty)');
    expect(t.run('aws route53 get-hosted-zone --id Z404').err).toContain('(NoSuchHostedZone) when calling the GetHostedZone operation: No hosted zone found with ID: Z404');
    expect(t.run('aws route53domains get-domain-detail --domain-name nope.com').err).toContain('Domain nope.com not found');
    expect(t.run('aws route53domains list-domains --region eu-west-1')).toMatchObject({ code: 255 });
  });

  it('an alias at the apex follows the load balancer', () => {
    const t = cloud();
    domain(t);
    const s = shop(t);
    const z = zoneOf(t);
    delegate(t, z);
    expect(change(t, z, alias('opsi-shop.com', s.dns, s.hz)).err).toBe('');
    expect(t.run('dig +short opsi-shop.com').out).toBe(t.run(`dig +short ${s.dns}`).out);
    expect(t.run('curl -s http://opsi-shop.com').out).toContain('hello from');
    expect(evaluateInfra({ type: 'awsResource', kind: 'dnsRecord', where: { name: 'opsi-shop.com', type: 'A', alias: s.dns.toLowerCase(), delegated: true } }, t.state)).toBe(true);
  });
});

describe('ACM and HTTPS listeners', () => {
  it('a certificate stays pending until its CNAME is public', () => {
    const t = cloud();
    domain(t);
    const z = zoneOf(t);
    const arn = q(t, 'aws acm request-certificate --domain-name opsi-shop.com --validation-method DNS --query CertificateArn --output text');
    const status = () => q(t, `aws acm describe-certificate --certificate-arn ${arn} --query Certificate.Status --output text`);
    expect(status()).toBe('PENDING_VALIDATION');
    const o = JSON.parse(q(t, `aws acm describe-certificate --certificate-arn ${arn} --query 'Certificate.DomainValidationOptions[0].ResourceRecord'`));
    change(t, z, rec('CREATE', o.Name, 'CNAME', [o.Value]));
    const w = t.run(`aws acm wait certificate-validated --certificate-arn ${arn}`);
    expect(w).toMatchObject({ code: 255 });
    expect(w.err).toContain('Waiter CertificateValidated failed: Max attempts exceeded');
    delegate(t, z);
    expect(t.run(`aws acm wait certificate-validated --certificate-arn ${arn}`).code).toBe(0);
    expect(status()).toBe('ISSUED');
  });

  it('gives up after 72 hours', () => {
    const t = cloud();
    const arn = q(t, 'aws acm request-certificate --domain-name nobody.example.com --validation-method DNS --query CertificateArn --output text');
    t.state.clock += 73 * 3_600_000;
    expect(q(t, `aws acm describe-certificate --certificate-arn ${arn} --query Certificate.Status --output text`)).toBe('VALIDATION_TIMED_OUT');
  });

  it('HTTPS: verified by curl and openssl, wrong names refused, HTTP redirected', () => {
    const t = cloud();
    domain(t);
    const s = shop(t);
    const z = zoneOf(t);
    delegate(t, z);
    change(t, z, alias('opsi-shop.com', s.dns, s.hz), alias('www.opsi-shop.com', s.dns, s.hz));
    expect(t.run('curl https://opsi-shop.com').code).toBe(28);
    const arn = certify(t, z, 'opsi-shop.com');
    const https = q(t, `aws elbv2 create-listener --load-balancer-arn ${s.lb} --protocol HTTPS --port 443 --certificates CertificateArn=${arn} --default-actions Type=forward,TargetGroupArn=${s.tg} --query 'Listeners[0].ListenerArn' --output text`);
    expect(t.run('curl -s https://opsi-shop.com').out).toContain('hello from');
    const wrong = t.run('curl https://www.opsi-shop.com');
    expect(wrong.code).toBe(60);
    expect(wrong.err).toContain("no alternative certificate subject name matches target host name 'www.opsi-shop.com'");
    expect(t.run('curl -sk https://www.opsi-shop.com').out).toContain('hello from');
    const o = t.run('openssl s_client -connect opsi-shop.com:443 -servername opsi-shop.com </dev/null');
    expect(o.out).toContain('subject=CN = opsi-shop.com');
    expect(o.out).toContain('Verify return code: 0 (ok)');
    // A second certificate, picked by the name asked for (SNI).
    const www = certify(t, z, 'www.opsi-shop.com');
    q(t, `aws elbv2 add-listener-certificates --listener-arn ${https} --certificates CertificateArn=${www}`);
    expect(t.run('curl -s https://www.opsi-shop.com').out).toContain('hello from');
    expect(t.run('curl -s https://opsi-shop.com').code).toBe(0);
    expect(JSON.parse(q(t, `aws elbv2 describe-listener-certificates --listener-arn ${https} --query 'Certificates[].IsDefault'`))).toEqual([true, false]);
    // HTTP → HTTPS.
    q(t, `aws elbv2 modify-listener --listener-arn ${s.http} --default-actions 'Type=redirect,RedirectConfig={Protocol=HTTPS,Port=443,StatusCode=HTTP_301}'`);
    const r = t.run("curl -sI 'http://opsi-shop.com/cart?id=4'").out;
    expect(r).toContain('HTTP/1.1 301 Moved Permanently');
    expect(r).toContain('Location: https://opsi-shop.com:443/cart?id=4');
    expect(t.run('curl -sL http://opsi-shop.com').out).toContain('hello from');
    expect(t.run('curl -s http://opsi-shop.com:443').out).toContain('The plain HTTP request was sent to HTTPS port');
    // In use: can't be deleted.
    expect(t.run(`aws acm delete-certificate --certificate-arn ${arn}`).err).toContain('(ResourceInUseException)');
    expect(t.run(`aws elbv2 remove-listener-certificates --listener-arn ${https} --certificates CertificateArn=${arn}`).err).toContain('Default certificate cannot be removed');
    expect(evaluateInfra({ type: 'awsResource', kind: 'listener', where: { port: 443, protocol: 'HTTPS', certificateDomains: 'opsi-shop.com' } }, t.state)).toBe(true);
    expect(evaluateInfra({ type: 'awsResource', kind: 'listener', where: { port: 80, redirectsTo: 'HTTPS' } }, t.state)).toBe(true);
  });

  it('renews a certificate in use, and lets an unused one expire', () => {
    const t = cloud();
    domain(t);
    const s = shop(t);
    const z = zoneOf(t);
    delegate(t, z);
    change(t, z, alias('opsi-shop.com', s.dns, s.hz));
    const arn = certify(t, z, 'opsi-shop.com');
    const spare = certify(t, z, 'spare.opsi-shop.com');
    q(t, `aws elbv2 create-listener --load-balancer-arn ${s.lb} --protocol HTTPS --port 443 --certificates CertificateArn=${arn} --default-actions Type=forward,TargetGroupArn=${s.tg}`);
    t.state.clock += 170 * DAY;
    q(t, 'aws acm list-certificates');
    t.state.clock += 60 * DAY;
    const st = (a: string) => q(t, `aws acm describe-certificate --certificate-arn ${a} --query Certificate.Status --output text`);
    expect(st(arn)).toBe('ISSUED');
    expect(st(spare)).toBe('EXPIRED');
    expect(t.run('curl -s https://opsi-shop.com').code).toBe(0);
  });

  it('listener errors', () => {
    const t = cloud();
    domain(t);
    const s = shop(t);
    const make = (extra: string) => t.run(`aws elbv2 create-listener --load-balancer-arn ${s.lb} --protocol HTTPS --port 443 ${extra} --default-actions Type=forward,TargetGroupArn=${s.tg}`).err;
    expect(make('')).toContain('(ValidationError) when calling the CreateListener operation: A certificate must be specified for HTTPS listeners');
    const pending = q(t, 'aws acm request-certificate --domain-name opsi-shop.com --validation-method DNS --query CertificateArn --output text');
    expect(make(`--certificates CertificateArn=${pending}`)).toContain('(UnsupportedCertificate)');
    const eu = q(t, 'aws acm request-certificate --region eu-west-1 --domain-name opsi-shop.com --validation-method DNS --query CertificateArn --output text');
    expect(make(`--certificates CertificateArn=${eu}`)).toContain('(CertificateNotFound)');
    expect(t.run(`aws elbv2 modify-listener --listener-arn ${s.http} --default-actions 'Type=redirect,RedirectConfig={StatusCode=HTTP_301}'`).err).toContain('redirect loop');
    expect(t.run(`openssl s_client -connect ${s.dns}:443`)).toMatchObject({ code: 1 });
    expect(t.run('aws acm request-certificate --domain-name opsi-shop.com').err).toContain('opsipelago: EMAIL validation is not simulated');
  });
});

describe('KMS and S3 encryption', () => {
  function bucket(t: T) {
    q(t, 'aws s3api create-bucket --bucket opsi-reports');
    t.setup('echo secret > r.txt', 'aws s3 cp r.txt s3://opsi-reports/old.txt');
    const key = q(t, 'aws kms create-key --description reports --query KeyMetadata.KeyId --output text');
    q(t, `aws kms create-alias --alias-name alias/reports --target-key-id ${key}`);
    return key;
  }
  const useKms = `aws s3api put-bucket-encryption --bucket opsi-reports --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"aws:kms","KMSMasterKeyID":"alias/reports"},"BucketKeyEnabled":true}]}'`;
  const sse = (t: T, key: string) => q(t, `aws s3api head-object --bucket opsi-reports --key ${key} --query ServerSideEncryption --output text`);

  it('the default applies to new objects; old ones change when they are copied', () => {
    const t = cloud();
    const key = bucket(t);
    expect(q(t, 'aws s3api get-bucket-encryption --bucket opsi-reports')).toContain('AES256');
    expect(t.run('aws s3 cp s3://opsi-reports/old.txt s3://opsi-reports/old.txt').err).toContain('(InvalidRequest)');
    t.setup(useKms, 'aws s3 cp r.txt s3://opsi-reports/new.txt');
    expect(sse(t, 'new.txt')).toBe('aws:kms');
    expect(sse(t, 'old.txt')).toBe('AES256');
    q(t, 'aws s3 cp s3://opsi-reports/ s3://opsi-reports/ --recursive');
    expect(sse(t, 'old.txt')).toBe('aws:kms');
    expect(q(t, 'aws s3api head-object --bucket opsi-reports --key old.txt')).toContain(`key/${key}`);
    expect(evaluateInfra({ type: 'awsResource', kind: 'object', where: { key: 'old.txt', sse: 'aws:kms', kmsAlias: 'reports' } }, t.state)).toBe(true);
    expect(evaluateInfra({ type: 'awsResource', kind: 'bucket', where: { name: 'opsi-reports', kmsAlias: 'reports' } }, t.state)).toBe(true);
  });

  it('reading needs kms:Decrypt as well as s3:GetObject', () => {
    const t = cloud();
    const key = bucket(t);
    t.setup(useKms, 'aws s3 cp r.txt s3://opsi-reports/new.txt', 'aws iam create-user --user-name ana');
    json(t, 'p.json', { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['s3:GetObject', 's3:ListBucket'], Resource: '*' }] });
    q(t, 'aws iam put-user-policy --user-name ana --policy-name read --policy-document file://p.json');
    const [id, secret] = q(t, `aws iam create-access-key --user-name ana --query 'AccessKey.[AccessKeyId,SecretAccessKey]' --output text`).split(/\s+/);
    t.setup(`aws configure set aws_access_key_id ${id} --profile ana`, `aws configure set aws_secret_access_key ${secret} --profile ana`, 'aws configure set region us-east-1 --profile ana');
    expect(t.run('aws s3 cp s3://opsi-reports/old.txt - --profile ana').out).toBe('secret\n');
    const r = t.run('aws s3 cp s3://opsi-reports/new.txt - --profile ana');
    expect(r.code).toBe(1);
    expect(r.err).toContain('(AccessDenied) when calling the GetObject operation: User: arn:aws:iam::123456789012:user/ana is not authorized to perform: kms:Decrypt on resource: arn:aws:kms:us-east-1:123456789012:key/' + key);
    json(t, 'k.json', { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: 'kms:Decrypt', Resource: `arn:aws:kms:us-east-1:123456789012:key/${key}`, Condition: { StringEquals: { 'kms:ViaService': 's3.us-east-1.amazonaws.com' } } }] });
    q(t, 'aws iam put-user-policy --user-name ana --policy-name key --policy-document file://k.json');
    expect(t.run('aws s3 cp s3://opsi-reports/new.txt - --profile ana').out).toBe('secret\n');
    // A key policy that doesn't name the account shuts IAM out.
    json(t, 'kp.json', { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { AWS: 'arn:aws:iam::123456789012:user/student' }, Action: 'kms:*', Resource: '*' }] });
    q(t, `aws kms put-key-policy --key-id ${key} --policy-name default --policy file://kp.json`);
    expect(t.run('aws s3 cp s3://opsi-reports/new.txt - --profile ana').err).toContain('because no resource-based policy allows the kms:Decrypt action');
  });

  it('a disabled or deleted key makes the data unreadable', () => {
    const t = cloud();
    const key = bucket(t);
    t.setup(useKms, 'aws s3 cp r.txt s3://opsi-reports/new.txt', `aws kms disable-key --key-id ${key}`);
    expect(t.run('aws s3 cp s3://opsi-reports/new.txt -').err).toContain('(KMS.DisabledException)');
    t.setup(`aws kms enable-key --key-id ${key}`, `aws kms enable-key-rotation --key-id ${key}`);
    expect(q(t, `aws kms get-key-rotation-status --key-id ${key} --query KeyRotationEnabled`)).toBe('true');
    expect(t.run(`aws kms schedule-key-deletion --key-id ${key} --pending-window-in-days 3`).err).toContain('(ValidationException)');
    q(t, `aws kms schedule-key-deletion --key-id ${key} --pending-window-in-days 7`);
    expect(t.run('aws s3 cp s3://opsi-reports/new.txt -').err).toContain('is pending deletion');
    q(t, `aws kms cancel-key-deletion --key-id ${key}`);
    expect(q(t, `aws kms describe-key --key-id alias/reports --query KeyMetadata.KeyState --output text`)).toBe('Disabled');
    q(t, `aws kms enable-key --key-id ${key}`);
    expect(t.run('aws s3 cp s3://opsi-reports/new.txt -').out).toBe('secret\n');
    q(t, `aws kms schedule-key-deletion --key-id ${key} --pending-window-in-days 7`);
    t.state.clock += 8 * DAY;
    expect(t.run('aws s3 cp s3://opsi-reports/new.txt -').err).toContain('does not exist');
    expect(t.run('aws kms describe-key --key-id alias/reports').err).toContain('(NotFoundException) when calling the DescribeKey operation: Alias arn:aws:kms:us-east-1:123456789012:alias/reports is not found.');
  });

  it('alias and policy errors', () => {
    const t = cloud();
    const key = bucket(t);
    expect(t.run(`aws kms create-alias --alias-name alias/reports --target-key-id ${key}`).err).toContain('(AlreadyExistsException)');
    expect(t.run(`aws kms create-alias --alias-name reports --target-key-id ${key}`).err).toContain('Invalid identifier');
    json(t, 'lock.json', { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { AWS: 'arn:aws:iam::123456789012:user/nobody' }, Action: 'kms:*', Resource: '*' }] });
    expect(t.run(`aws kms put-key-policy --key-id ${key} --policy-name default --policy file://lock.json`).err).toContain('will not allow you to update the key policy in the future');
    expect(t.run('aws s3 cp r.txt s3://opsi-reports/x --sse aws:kms --sse-kms-key-id alias/nope')).toMatchObject({ code: 1 });
    expect(t.run('aws kms encrypt --key-id alias/reports').err).toContain('opsipelago:');
  });

  it('bills zones and keys', () => {
    const t = cloud();
    domain(t);
    const key = bucket(t);
    zoneOf(t);
    const rate = () => liveCharges(t.state.aws!, t.state.clock).filter((c) => /Route 53|Key Management/.test(c.service)).reduce((n, c) => n + c.rate * 730, 0);
    expect(rate()).toBeCloseTo(1.5, 1);
    q(t, `aws kms schedule-key-deletion --key-id ${key}`);
    expect(rate()).toBeCloseTo(0.5, 1);
  });
});

describe('encrypting an RDS database', () => {
  it('goes through an encrypted copy of a snapshot', () => {
    const t = cloud();
    const subnets = q(t, `aws ec2 describe-subnets --query 'Subnets[].SubnetId' --output text`);
    q(t, `aws rds create-db-subnet-group --db-subnet-group-name db --db-subnet-group-description d --subnet-ids ${subnets.replace(/\s+/g, ' ')}`);
    q(t, 'aws rds create-db-instance --db-instance-identifier shop --db-instance-class db.t3.micro --engine postgres --allocated-storage 20 --master-username shop --master-user-password Sup3rSecret --db-subnet-group-name db');
    q(t, 'aws rds wait db-instance-available --db-instance-identifier shop');
    const no = t.run('aws rds modify-db-instance --db-instance-identifier shop --storage-encrypted');
    expect(no).toMatchObject({ code: 252 });
    expect(no.err).toContain('Unknown options: --storage-encrypted');
    q(t, 'aws rds create-db-snapshot --db-instance-identifier shop --db-snapshot-identifier plain');
    q(t, 'aws rds wait db-snapshot-available --db-snapshot-identifier plain');
    const key = q(t, 'aws kms create-key --query KeyMetadata.KeyId --output text');
    q(t, `aws kms create-alias --alias-name alias/shop-db --target-key-id ${key}`);
    expect(t.run('aws rds copy-db-snapshot --source-db-snapshot-identifier plain --target-db-snapshot-identifier enc --kms-key-id alias/nope').err).toContain('(KMSKeyNotAccessibleFault)');
    expect(q(t, 'aws rds copy-db-snapshot --source-db-snapshot-identifier plain --target-db-snapshot-identifier enc --kms-key-id alias/shop-db --query DBSnapshot.Encrypted')).toBe('true');
    q(t, 'aws rds wait db-snapshot-available --db-snapshot-identifier enc');
    q(t, 'aws rds restore-db-instance-from-db-snapshot --db-instance-identifier shop-enc --db-snapshot-identifier enc --db-subnet-group-name db');
    q(t, 'aws rds wait db-instance-available --db-instance-identifier shop-enc');
    expect(q(t, `aws rds describe-db-instances --db-instance-identifier shop-enc --query 'DBInstances[0].KmsKeyId' --output text`)).toContain(key);
    expect(evaluateInfra({ type: 'awsResource', kind: 'dbInstance', where: { id: 'shop-enc', encrypted: true, kmsAlias: 'shop-db' } }, t.state)).toBe(true);
    expect(evaluateInfra({ type: 'awsResource', kind: 'dbInstance', where: { id: 'shop', encrypted: true } }, t.state)).toBe(false);
  });
});

describe('S3 gateway endpoint', () => {
  /** A private subnet (no way to the internet) with a server in it, and a bucket. */
  function setup() {
    const t = cloud();
    const vpc = q(t, `aws ec2 describe-vpcs --query 'Vpcs[0].VpcId' --output text`);
    const sub = q(t, `aws ec2 create-subnet --vpc-id ${vpc} --cidr-block 172.31.96.0/24 --query Subnet.SubnetId --output text`);
    const rt = q(t, `aws ec2 create-route-table --vpc-id ${vpc} --query RouteTable.RouteTableId --output text`);
    q(t, `aws ec2 associate-route-table --route-table-id ${rt} --subnet-id ${sub}`);
    const id = q(t, `aws ec2 run-instances --image-id ami-04b70fa74e45c3917 --instance-type t3.micro --subnet-id ${sub} --query 'Instances[0].InstanceId' --output text`);
    t.setup('aws s3api create-bucket --bucket opsi-pkgs', 'echo v1 > app.txt', 'aws s3 cp app.txt s3://opsi-pkgs/app.txt', 'sleep 5');
    const curl = (url = 'https://opsi-pkgs.s3.us-east-1.amazonaws.com/app.txt') => {
      attachWorld(t.state);
      return httpRequest(t.state.machines![id], parseUrl(url)!);
    };
    return { t, vpc, rt, curl };
  }
  const allow = (vpce: string) => ({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: '*', Action: 's3:GetObject', Resource: 'arn:aws:s3:::opsi-pkgs/*', Condition: { StringEquals: { 'aws:SourceVpce': vpce } } }] });

  it('gives a private subnet a way to S3, and a bucket policy can require it', () => {
    const { t, vpc, rt, curl } = setup();
    expect(curl()).toMatchObject({ kind: 'error', code: 28 });
    const e = q(t, `aws ec2 create-vpc-endpoint --vpc-id ${vpc} --service-name com.amazonaws.us-east-1.s3 --route-table-ids ${rt} --query VpcEndpoint.VpcEndpointId --output text`);
    expect(curl()).toMatchObject({ kind: 'response', res: { status: 403 } });
    json(t, 'p.json', allow(e));
    // Not a public policy: Block Public Access stays on.
    q(t, 'aws s3api put-bucket-policy --bucket opsi-pkgs --policy file://p.json');
    expect(curl()).toMatchObject({ kind: 'response', res: { status: 200, body: 'v1\n' } });
    expect(t.run('curl -s https://opsi-pkgs.s3.us-east-1.amazonaws.com/app.txt').out).toContain('AccessDenied');
    expect(evaluateInfra({ type: 'awsResource', kind: 'bucket', where: { name: 'opsi-pkgs', public: false } }, t.state)).toBe(true);
    const routes = q(t, `aws ec2 describe-route-tables --route-table-ids ${rt} --query 'RouteTables[0].Routes'`);
    expect(routes).toContain('"DestinationPrefixListId": "pl-63a5400a"');
    // Anonymous requests can't use a KMS key.
    q(t, 'aws s3 cp app.txt s3://opsi-pkgs/app.txt --sse aws:kms');
    expect(curl()).toMatchObject({ res: { status: 400 } });
    q(t, `aws ec2 delete-vpc-endpoints --vpc-endpoint-ids ${e}`);
    expect(curl()).toMatchObject({ kind: 'error', code: 28 });
  });

  it('endpoint policy, another Region, and errors', () => {
    const { t, vpc, rt, curl } = setup();
    json(t, 'ep.json', { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: '*', Action: 's3:GetObject', Resource: 'arn:aws:s3:::other/*' }] });
    const e = q(t, `aws ec2 create-vpc-endpoint --vpc-id ${vpc} --service-name com.amazonaws.us-east-1.s3 --route-table-ids ${rt} --policy-document file://ep.json --query VpcEndpoint.VpcEndpointId --output text`);
    json(t, 'p.json', allow(e));
    q(t, 'aws s3api put-bucket-policy --bucket opsi-pkgs --policy file://p.json');
    expect(curl()).toMatchObject({ res: { status: 403 } });
    q(t, `aws ec2 modify-vpc-endpoint --vpc-endpoint-id ${e} --reset-policy`);
    expect(curl()).toMatchObject({ res: { status: 200 } });
    q(t, `aws ec2 modify-vpc-endpoint --vpc-endpoint-id ${e} --remove-route-table-ids ${rt}`);
    expect(curl()).toMatchObject({ code: 28 });
    q(t, `aws ec2 modify-vpc-endpoint --vpc-endpoint-id ${e} --add-route-table-ids ${rt}`);
    const make = (o: string) => t.run(`aws ec2 create-vpc-endpoint --vpc-id ${vpc} ${o}`).err;
    expect(make(`--service-name com.amazonaws.us-east-1.s3 --route-table-ids ${rt}`)).toContain('(RouteAlreadyExists)');
    expect(make('--service-name com.amazonaws.eu-west-1.s3')).toContain("(InvalidServiceName) when calling the CreateVpcEndpoint operation: The Vpc Endpoint Service 'com.amazonaws.eu-west-1.s3' does not exist");
    expect(make('--service-name com.amazonaws.us-east-1.s3 --vpc-endpoint-type Interface')).toContain('opsipelago: Interface endpoints are not simulated');
    expect(t.run('aws ec2 delete-vpc-endpoints --vpc-endpoint-ids vpce-404').err).toContain('(InvalidVpcEndpointId.NotFound)');
  });

  it('an explicit deny in the bucket policy also stops an administrator', () => {
    const { t } = setup();
    json(t, 'p.json', { Version: '2012-10-17', Statement: [{ Effect: 'Deny', Principal: '*', Action: 's3:GetObject', Resource: 'arn:aws:s3:::opsi-pkgs/*', Condition: { StringNotEquals: { 'aws:SourceVpce': 'vpce-1' } } }] });
    q(t, 'aws s3api put-bucket-policy --bucket opsi-pkgs --policy file://p.json');
    expect(t.run('aws s3 cp s3://opsi-pkgs/app.txt -').err).toContain('with an explicit deny in a resource-based policy');
  });

  it('aws s3 --quiet and --only-show-errors drop the line per file', () => {
    const t = cloud();
    q(t, 'aws s3 mb s3://opsi-quiet');
    q(t, 'echo 1 > a.txt');
    for (const cmd of ['aws s3 cp --quiet a.txt s3://opsi-quiet/', 'aws s3 cp a.txt s3://opsi-quiet/b.txt --only-show-errors', 'aws s3 rm s3://opsi-quiet/b.txt --quiet']) expect(t.run(cmd)).toMatchObject({ code: 0, out: '', err: '' });
    expect(q(t, 'aws s3 cp a.txt s3://opsi-quiet/ --no-progress')).toBe('upload: ./a.txt to s3://opsi-quiet/a.txt');
    expect(t.run('aws s3 cp a.txt s3://opsi-nope/ --only-show-errors')).toMatchObject({ code: 1, out: '', err: expect.stringContaining('NoSuchBucket') });
    expect(t.run('aws s3 cp a.txt s3://opsi-nope/ --quiet')).toMatchObject({ code: 1, out: '', err: '' });
  });
});
