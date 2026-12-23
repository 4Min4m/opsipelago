import { useState } from 'react';
import { A, Alert, CallError, Container, date, errOf, Header, KV, Modal, res, Status, Table, type Ctx, type Page } from './common';
import { Crumbs, FormActions, Refresh, tagList, TagsEditor } from './forms';
import { change, plain, zoneId, type RecordSet } from './Route53';

/** Certificate Manager: request a public certificate, prove the names with DNS records, see who uses it. */

interface Summary {
  CertificateArn: string;
  DomainName: string;
  SubjectAlternativeNameSummaries: string[];
  Status: string;
  InUse: boolean;
  RenewalEligibility: string;
  KeyAlgorithm: string;
}
interface Validation {
  DomainName: string;
  ValidationStatus: string;
  ResourceRecord: { Name: string; Type: string; Value: string };
}
interface Certificate {
  CertificateArn: string;
  DomainName: string;
  SubjectAlternativeNames: string[];
  DomainValidationOptions: Validation[];
  CreatedAt: string;
  IssuedAt?: string;
  NotBefore?: string;
  NotAfter?: string;
  Status: string;
  KeyAlgorithm: string;
  SignatureAlgorithm: string;
  InUseBy: string[];
  RenewalEligibility: string;
}

const BASE = '/acm/certificates';
const idOf = (arn: string) => arn.split('/').pop()!;
const LABELS: Record<string, string> = { PENDING_VALIDATION: 'Pending validation', ISSUED: 'Issued', VALIDATION_TIMED_OUT: 'Validation timed out', EXPIRED: 'Expired', SUCCESS: 'Success', FAILED: 'Failed' };
const CertStatus = ({ value }: { value: string }) => <Status value={value} label={LABELS[value]} />;
const eligible = (v: string) => (v === 'ELIGIBLE' ? 'Eligible' : 'Ineligible');

export function Acm({ p, ctx }: { p: Page; ctx: Ctx }) {
  if (p.view === 'request') return <Request ctx={ctx} />;
  if (!p.id) return <List p={p} ctx={ctx} />;
  const cert = res<{ Certificate: Certificate }>(p, 'certificate')?.Certificate;
  if (cert) return <Detail p={p} ctx={ctx} cert={cert} />;
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Certificates']]} here={p.id} />
      <CallError p={p} k="certificates" what="certificates" />
      <CallError p={p} k="certificate" what="the certificate" />
      {!errOf(p, 'certificates') && !errOf(p, 'certificate') && <Alert title="Not found">{`There is no certificate ${p.id} in this Region.`}</Alert>}
    </div>
  );
}

function List({ p, ctx }: { p: Page; ctx: Ctx }) {
  const list = res<{ CertificateSummaryList: Summary[] }>(p, 'certificates')?.CertificateSummaryList ?? [];
  const [selected, setSelected] = useState<string[]>([]);
  const [del, setDel] = useState(false);
  const cert = list.find((c) => idOf(c.CertificateArn) === selected[0]);
  return (
    <div className="aws-page">
      <Header
        title="Certificates"
        count={list.length}
        description="A certificate belongs to one Region: a load balancer uses the certificates of its own."
        actions={
          <>
            <Refresh ctx={ctx} />
            <button type="button" disabled={!cert} onClick={() => setDel(true)}>
              Delete
            </button>
            <button type="button" className="primary" onClick={() => ctx.navigate('/acm/request')}>
              Request
            </button>
          </>
        }
      />
      <CallError p={p} k="certificates" what="certificates" />
      <Table
        label="certificates"
        items={list}
        rowKey={(c) => idOf(c.CertificateArn)}
        selection="single"
        selected={selected}
        onSelect={setSelected}
        columns={[
          { header: 'Certificate ID', cell: (c) => <A to={`${BASE}/${idOf(c.CertificateArn)}`} ctx={ctx}>{idOf(c.CertificateArn)}</A>, text: (c) => c.CertificateArn },
          { header: 'Domain name', cell: (c) => c.DomainName, text: (c) => c.SubjectAlternativeNameSummaries.join(' ') },
          { header: 'Type', cell: () => 'Amazon Issued' },
          { header: 'Status', cell: (c) => <CertStatus value={c.Status} /> },
          { header: 'In use', cell: (c) => (c.InUse ? 'Yes' : 'No') },
          { header: 'Renewal eligibility', cell: (c) => eligible(c.RenewalEligibility) },
          { header: 'Key algorithm', cell: (c) => c.KeyAlgorithm.replace('-', ' ') },
        ]}
      />
      {del && cert && <Delete ctx={ctx} arn={cert.CertificateArn} name={cert.DomainName} onDone={() => setDel(false)} />}
    </div>
  );
}

function Delete({ ctx, arn, name, onDone }: { ctx: Ctx; arn: string; name: string; onDone: () => void }) {
  return (
    <Modal
      title="Delete certificate?"
      danger
      confirm="Delete"
      confirmText="delete"
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        if (!ctx.call('acm', 'delete-certificate', { 'certificate-arn': arn })) return;
        ctx.flash({ kind: 'success', text: `Successfully deleted certificate ${idOf(arn)}` });
        ctx.navigate(BASE);
      }}
    >
      <p>
        Permanently delete the certificate for <strong>{name}</strong>? A certificate that a load balancer uses can't be deleted.
      </p>
    </Modal>
  );
}

function Request({ ctx }: { ctx: Ctx }) {
  const [names, setNames] = useState(['']);
  const [tags, setTags] = useState<{ Key: string; Value: string }[]>([]);
  const wanted = names.map((n) => n.trim()).filter(Boolean);
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Certificates']]} here="Request certificate" />
      <Header title="Request public certificate" description="Public certificates are trusted by browsers and operating systems by default. They cost nothing." />
      <Container title="Domain names">
        <p className="muted">Provide one or more domain names for your certificate. It is valid for exactly these names; an asterisk (*.example.com) covers one level of subdomains.</p>
        {names.map((n, i) => (
          <div key={i} className="aws-tag-row">
            <input aria-label={i ? `Fully qualified domain name ${i + 1}` : 'Fully qualified domain name'} value={n} placeholder={i ? 'www.example.com' : 'example.com'} autoCapitalize="off" spellCheck={false} onChange={(e) => setNames(names.map((x, k) => (k === i ? e.target.value : x)))} />
            {i > 0 && (
              <button type="button" onClick={() => setNames(names.filter((_, k) => k !== i))}>
                Remove
              </button>
            )}
          </div>
        ))}
        <div>
          <button type="button" onClick={() => setNames([...names, ''])}>
            Add another name to this certificate
          </button>
        </div>
      </Container>
      <Container title="Validation method">
        <fieldset className="aws-radios">
          <legend className="sr-only">Validation method</legend>
          <label>
            <input type="radio" checked readOnly />
            <span>
              DNS validation - recommended <small className="muted">Choose this option if you are authorized to modify the DNS configuration for the domains in your certificate request.</small>
            </span>
          </label>
          <label>
            <input type="radio" disabled />
            <span>
              Email validation <small className="muted">(opsipelago: not simulated)</small>
            </span>
          </label>
        </fieldset>
        <KV items={[['Key algorithm', 'RSA 2048']]} />
      </Container>
      <Container title="Tags - optional">
        <TagsEditor tags={tags} onChange={setTags} />
      </Container>
      <FormActions
        ctx={ctx}
        back={BASE}
        label="Request"
        disabled={!wanted.length}
        onSubmit={() => {
          const t = tagList(tags);
          const r = ctx.call<{ CertificateArn: string }>('acm', 'request-certificate', { 'domain-name': wanted[0], ...(wanted.length > 1 ? { 'subject-alternative-names': wanted.slice(1) } : {}), 'validation-method': 'DNS', ...(t.length ? { tags: [JSON.stringify(t)] } : {}) });
          if (!r) return;
          ctx.flash({ kind: 'info', text: `Successfully requested certificate with ID ${idOf(r.CertificateArn)}. A certificate request with a status of pending validation has been created. Further action is needed to complete the validation and approval of the certificate.` });
          ctx.navigate(`${BASE}/${idOf(r.CertificateArn)}`);
        }}
      />
    </div>
  );
}

function Detail({ p, ctx, cert }: { p: Page; ctx: Ctx; cert: Certificate }) {
  const [dialog, setDialog] = useState<'delete' | 'records' | null>(null);
  const pending = cert.Status === 'PENDING_VALIDATION';
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Certificates']]} here={idOf(cert.CertificateArn)} />
      <Header
        title={cert.DomainName}
        actions={
          <>
            <Refresh ctx={ctx} />
            <button type="button" onClick={() => setDialog('delete')}>
              Delete
            </button>
          </>
        }
      />
      {pending && (
        <Alert kind="info" title="This certificate is waiting for its DNS records">
          Create the CNAME records below in the DNS configuration of your domain and leave them there: ACM looks for them in public DNS, and again at every renewal.
        </Alert>
      )}
      <Container title="Certificate status">
        <KV items={[['Identifier', idOf(cert.CertificateArn)], ['Status', <CertStatus key="s" value={cert.Status} />], ['Type', 'Amazon Issued'], ['ARN', <code key="a">{cert.CertificateArn}</code>]]} />
      </Container>
      <Container
        title="Domains"
        count={cert.DomainValidationOptions.length}
        actions={
          <button type="button" disabled={!pending} onClick={() => setDialog('records')}>
            Create records in Route 53
          </button>
        }
      >
        <Table
          label="domains"
          filter={false}
          items={cert.DomainValidationOptions}
          rowKey={(v) => v.DomainName}
          columns={[
            { header: 'Domain', cell: (v) => v.DomainName },
            { header: 'Status', cell: (v) => <CertStatus value={v.ValidationStatus} /> },
            { header: 'Renewal status', cell: () => '–' },
            { header: 'Type', cell: (v) => v.ResourceRecord.Type },
            { header: 'CNAME name', cell: (v) => <code>{v.ResourceRecord.Name}</code> },
            { header: 'CNAME value', cell: (v) => <code>{v.ResourceRecord.Value}</code> },
          ]}
        />
      </Container>
      <Container title="Details">
        <KV
          items={[
            ['In use', cert.InUseBy.length ? 'Yes' : 'No'],
            ['Key algorithm', cert.KeyAlgorithm.replace('-', ' ')],
            ['Signature algorithm', cert.SignatureAlgorithm],
            ['Requested at', date(cert.CreatedAt)],
            ['Issued at', date(cert.IssuedAt)],
            ['Not before', date(cert.NotBefore)],
            ['Not after', date(cert.NotAfter)],
            ['Renewal eligibility', eligible(cert.RenewalEligibility)],
          ]}
        />
      </Container>
      <Container title="Associated resources" count={cert.InUseBy.length}>
        {cert.InUseBy.length ? (
          <ul className="aws-lines">
            {cert.InUseBy.map((arn) => (
              <li key={arn}>
                <A to={`/ec2/load-balancers/${arn.split('/')[2]}`} ctx={ctx}>
                  {arn}
                </A>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No load balancer uses this certificate.</p>
        )}
      </Container>
      {dialog === 'delete' && <Delete ctx={ctx} arn={cert.CertificateArn} name={cert.DomainName} onDone={() => setDialog(null)} />}
      {dialog === 'records' && <CreateRecords p={p} ctx={ctx} cert={cert} onDone={() => setDialog(null)} />}
    </div>
  );
}

/** Puts the validation CNAMEs into the account's own hosted zones: the longest zone name that holds each domain. */
function CreateRecords({ p, ctx, cert, onDone }: { p: Page; ctx: Ctx; cert: Certificate; onDone: () => void }) {
  const zones = [...(res<{ HostedZones: { Id: string; Name: string }[] }>(p, 'zones')?.HostedZones ?? [])].sort((a, b) => b.Name.length - a.Name.length);
  const items = cert.DomainValidationOptions.map((v) => {
    const zone = zones.find((z) => v.ResourceRecord.Name.endsWith(`.${z.Name}`));
    const there = !!zone && (res<{ ResourceRecordSets: RecordSet[] }>(p, `records:${zone.Id}`)?.ResourceRecordSets ?? []).some((r) => r.Type === 'CNAME' && plain(r.Name) === plain(v.ResourceRecord.Name) && plain(r.ResourceRecords?.[0]?.Value ?? '') === plain(v.ResourceRecord.Value));
    return { v, zone, there };
  });
  const usable = items.filter((i) => i.zone && !i.there);
  const [selected, setSelected] = useState(usable.map((i) => i.v.DomainName));
  const create = () => {
    onDone();
    const chosen = usable.filter((i) => selected.includes(i.v.DomainName));
    for (const zone of new Set(chosen.map((i) => i.zone!))) {
      // A name and its wildcard share one record.
      const records = new Map(chosen.filter((i) => i.zone === zone).map((i) => [i.v.ResourceRecord.Name, i.v.ResourceRecord]));
      if (!change(ctx, zone, [...records.values()].map((r) => ({ Action: 'UPSERT', ResourceRecordSet: { Name: r.Name, Type: 'CNAME', TTL: 300, ResourceRecords: [{ Value: r.Value }] } })))) return;
    }
    ctx.flash({ kind: 'success', text: 'Successfully created DNS records in Amazon Route 53. ACM can take several minutes to find them and issue the certificate.' });
  };
  return (
    <Modal title="Create DNS records in Amazon Route 53" confirm="Create records" busy={!selected.length} onCancel={onDone} onConfirm={create}>
      <CallError p={p} k="zones" what="hosted zones" />
      <Table
        label="validation records"
        filter={false}
        items={items}
        rowKey={(i) => i.v.DomainName}
        columns={[
          {
            header: 'Domain',
            cell: ({ v, zone, there }) => (
              <label>
                <input type="checkbox" disabled={!zone || there} checked={selected.includes(v.DomainName)} onChange={(e) => setSelected(e.target.checked ? [...selected, v.DomainName] : selected.filter((x) => x !== v.DomainName))} /> {v.DomainName}
              </label>
            ),
          },
          { header: 'Validation status', cell: ({ v }) => <CertStatus value={v.ValidationStatus} /> },
          { header: 'Is domain in Route 53?', cell: ({ zone, there }) => (there ? 'Yes, the record exists' : zone ? `Yes (${zoneId(zone)})` : 'No') },
        ]}
      />
    </Modal>
  );
}
