import { useState } from 'react';
import { A, Alert, CallError, Container, date, errOf, Field, Header, KV, Menu, Modal, pretty, res, Table, Tabs, type Ctx, type Page } from './common';

type Access = Record<string, { region: string; public: boolean; blocked: boolean }>;
interface Obj {
  Key: string;
  LastModified: string;
  Size: number;
}

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const typeOf = (k: string) => (k.endsWith('/') ? 'Folder' : (k.split('.').pop() ?? '').toLowerCase());
const mime = (k: string) => ({ html: 'text/html', htm: 'text/html', css: 'text/css', js: 'application/javascript', json: 'application/json', txt: 'text/plain', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', csv: 'text/csv' })[(k.split('.').pop() ?? '').toLowerCase()] ?? 'binary/octet-stream';

export function S3({ p, ctx }: { p: Page; ctx: Ctx }) {
  if (p.view === 'create') return <CreateBucket p={p} ctx={ctx} />;
  if (p.view === 'buckets' && p.id) return <Bucket p={p} ctx={ctx} />;
  return <Buckets p={p} ctx={ctx} />;
}

function Buckets({ p, ctx }: { p: Page; ctx: Ctx }) {
  const list = res<{ Buckets: { Name: string; CreationDate: string }[] }>(p, 'buckets')?.Buckets ?? [];
  const access = (p.access as Access | undefined) ?? {};
  const [selected, setSelected] = useState<string[]>([]);
  const [del, setDel] = useState(false);
  const [empty, setEmpty] = useState(false);
  return (
    <div className="aws-page">
      <Header
        title="General purpose buckets"
        count={list.length}
        description="Buckets are containers for data stored in S3."
        actions={
          <>
            <button type="button" aria-label="Refresh" onClick={() => ctx.navigate('/s3/buckets')}>
              ⟳
            </button>
            <button type="button" disabled={selected.length !== 1} onClick={() => setEmpty(true)}>
              Empty
            </button>
            <button type="button" disabled={selected.length !== 1} onClick={() => setDel(true)}>
              Delete
            </button>
            <button type="button" className="primary" onClick={() => ctx.navigate('/s3/create')}>
              Create bucket
            </button>
          </>
        }
      />
      <CallError p={p} k="buckets" what="buckets" />
      <Table
        label="buckets"
        items={list}
        rowKey={(b) => b.Name}
        selection="single"
        selected={selected}
        onSelect={setSelected}
        filter="Find buckets by name"
        columns={[
          { header: 'Name', cell: (b) => <A to={`/s3/buckets/${b.Name}`} ctx={ctx}>{b.Name}</A>, text: (b) => b.Name },
          { header: 'AWS Region', cell: (b) => (access[b.Name] ? `${p.regions.find((r) => r.id === access[b.Name].region)?.name ?? ''} ${access[b.Name].region}` : '–') },
          { header: 'Access', cell: (b) => (!access[b.Name] ? '–' : access[b.Name].public ? <span className="aws-warn">⚠ Public</span> : access[b.Name].blocked ? 'Bucket and objects not public' : 'Objects can be public') },
          { header: 'Creation date', cell: (b) => date(b.CreationDate) },
        ]}
      />
      {del && selected[0] && (
        <Modal
          title="Delete bucket"
          danger
          confirm="Delete bucket"
          confirmText={selected[0]}
          onCancel={() => setDel(false)}
          onConfirm={() => {
            if (ctx.call('s3api', 'delete-bucket', { bucket: selected[0] })) ctx.flash({ kind: 'success', text: `Successfully deleted bucket "${selected[0]}"` });
            setDel(false);
            setSelected([]);
          }}
        >
          <p>Deleting a bucket cannot be undone. Bucket names are unique: someone else may take the name. A bucket must be empty before you delete it.</p>
        </Modal>
      )}
      {empty && selected[0] && (
        <Modal
          title="Empty bucket"
          danger
          confirm="Empty"
          confirmText="permanently delete"
          onCancel={() => setEmpty(false)}
          onConfirm={() => {
            const objs = ctx.call<{ Contents?: Obj[] }>('s3api', 'list-objects-v2', { bucket: selected[0] }, { quiet: true })?.Contents ?? [];
            const done = objs.filter((o) => ctx.call('s3api', 'delete-object', { bucket: selected[0], key: o.Key }));
            ctx.flash({ kind: 'success', text: `Successfully emptied bucket "${selected[0]}": ${done.length} object(s) deleted` });
            setEmpty(false);
          }}
        >
          <p>Emptying the bucket deletes all objects in it. This cannot be undone.</p>
        </Modal>
      )}
    </div>
  );
}

function CreateBucket({ p, ctx }: { p: Page; ctx: Ctx }) {
  const [name, setName] = useState('');
  const [region, setRegion] = useState(p.region);
  const [block, setBlock] = useState(true);
  const [ack, setAck] = useState(false);
  const [versioning, setVersioning] = useState(false);
  const bad = name && !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(name) ? 'Bucket name must be 3 to 63 characters: lowercase letters, numbers, dots (.) and hyphens (-), beginning and ending with a letter or number.' : undefined;
  const create = () => {
    const ok = ctx.call('s3api', 'create-bucket', { bucket: name, ...(region !== 'us-east-1' ? { 'create-bucket-configuration': `LocationConstraint=${region}` } : {}) }, { region });
    if (!ok) return;
    if (!block) ctx.call('s3api', 'delete-public-access-block', { bucket: name });
    if (versioning) ctx.call('s3api', 'put-bucket-versioning', { bucket: name, 'versioning-configuration': 'Status=Enabled' });
    ctx.flash({ kind: 'success', text: `Successfully created bucket "${name}"` });
    ctx.navigate('/s3/buckets');
  };
  return (
    <div className="aws-page narrow">
      <Header title="Create bucket" description="Buckets are containers for data stored in S3." />
      <Container title="General configuration">
        <Field label="AWS Region">
          <select value={region} onChange={(e) => setRegion(e.target.value)}>
            {p.regions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} {r.id}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Bucket name" description="Bucket names must be unique across all AWS accounts in all the AWS Regions." error={bad}>
          <input value={name} onChange={(e) => setName(e.target.value.trim())} placeholder="myawsbucket" autoCapitalize="off" />
        </Field>
      </Container>
      <Container title="Block Public Access settings for this bucket">
        <label className="aws-check">
          <input type="checkbox" checked={block} onChange={(e) => setBlock(e.target.checked)} /> Block <em>all</em> public access
        </label>
        {!block && (
          <Alert kind="warning" title="Turning off block all public access might result in this bucket and the objects within becoming public">
            <label className="aws-check">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I acknowledge that the current settings might result in this bucket and the objects within becoming public.
            </label>
          </Alert>
        )}
      </Container>
      <Container title="Bucket Versioning">
        <fieldset className="aws-radios">
          <legend className="sr-only">Bucket Versioning</legend>
          <label>
            <input type="radio" checked={!versioning} onChange={() => setVersioning(false)} /> Disable
          </label>
          <label>
            <input type="radio" checked={versioning} onChange={() => setVersioning(true)} /> Enable
          </label>
        </fieldset>
      </Container>
      <div className="aws-actions end">
        <button type="button" className="link" onClick={() => ctx.navigate('/s3/buckets')}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={!name || !!bad || (!block && !ack)} onClick={create}>
          Create bucket
        </button>
      </div>
    </div>
  );
}

function Bucket({ p, ctx }: { p: Page; ctx: Ctx }) {
  const [tab, setTab] = useState(p.query.tab ?? 'objects');
  const info = p.bucket as { name: string; region: string; created: number; public: boolean; websiteEndpoint: string } | undefined;
  if (!info) return <CallError p={p} k="location" what="the bucket" />;
  const go = (t: string) => {
    setTab(t);
  };
  return (
    <div className="aws-page">
      <nav className="aws-crumbs" aria-label="Breadcrumbs">
        <A to="/s3/buckets" ctx={ctx}>
          Amazon S3
        </A>{' '}
        › {info.name}
      </nav>
      <Header title={info.name} description={info.public ? <span className="aws-warn">⚠ Publicly accessible</span> : undefined} />
      <Tabs tabs={[['objects', 'Objects'], ['properties', 'Properties'], ['permissions', 'Permissions']]} active={tab} onChange={go} />
      {tab === 'objects' && <Objects p={p} ctx={ctx} bucket={info.name} />}
      {tab === 'properties' && <Properties p={p} ctx={ctx} info={info} />}
      {tab === 'permissions' && <Permissions p={p} ctx={ctx} info={info} />}
    </div>
  );
}

function Objects({ p, ctx, bucket }: { p: Page; ctx: Ctx; bucket: string }) {
  const prefix = String(p.prefix ?? '');
  const r = res<{ Contents?: Obj[]; CommonPrefixes?: { Prefix: string }[] }>(p, 'objects');
  const rows: (Obj & { folder?: boolean })[] = [...(r?.CommonPrefixes ?? []).map((c) => ({ Key: c.Prefix, LastModified: '', Size: 0, folder: true })), ...(r?.Contents ?? []).filter((o) => o.Key !== prefix)];
  const [selected, setSelected] = useState<string[]>([]);
  const [upload, setUpload] = useState(false);
  const [folder, setFolder] = useState<string | null>(null);
  const [del, setDel] = useState(false);
  const open = (pre: string) => ctx.navigate(`/s3/buckets/${bucket}?prefix=${encodeURIComponent(pre)}`);
  const parts = prefix.split('/').filter(Boolean);
  const files = selected.filter((k) => !k.endsWith('/'));
  return (
    <Container
      title="Objects"
      count={rows.length}
      actions={
        <>
          <button type="button" aria-label="Refresh" onClick={() => open(prefix)}>
            ⟳
          </button>
          <button
            type="button"
            disabled={files.length !== 1}
            onClick={() => {
              const k = files[0];
              const d = ctx.api('POST', '/api/download', { bucket, key: k, name: k.split('/').pop() });
              if (d.ok) ctx.flash({ kind: 'success', text: <>Downloaded {k} to <code>{(d.data as { path: string }).path}</code></> });
              else ctx.flash({ kind: 'error', text: d.error });
            }}
          >
            Download
          </button>
          <Menu label="Actions" disabled={!files.length} items={[['Delete', () => setDel(true)], ['Copy S3 URI', () => ctx.flash({ kind: 'info', text: <code>{`s3://${bucket}/${files[0]}`}</code> }), files.length !== 1]]} />
          <button type="button" onClick={() => setFolder('')}>
            Create folder
          </button>
          <button type="button" className="primary" onClick={() => setUpload(true)}>
            Upload
          </button>
        </>
      }
    >
      <nav className="aws-crumbs" aria-label="Folder">
        <button type="button" className="link" onClick={() => open('')}>
          {bucket}
        </button>
        {parts.map((x, i) => (
          <span key={i}>
            {' / '}
            <button type="button" className="link" onClick={() => open(parts.slice(0, i + 1).join('/') + '/')}>
              {x}
            </button>
          </span>
        ))}
      </nav>
      <CallError p={p} k="objects" what="objects" />
      <Table
        label="objects"
        items={rows}
        rowKey={(o) => o.Key}
        selection="multi"
        selected={selected}
        onSelect={setSelected}
        filter="Find objects by prefix"
        empty="No objects. You don't have any objects in this bucket."
        columns={[
          {
            header: 'Name',
            cell: (o) =>
              o.folder ? (
                <button type="button" className="link" onClick={() => open(o.Key)}>
                  📁 {o.Key.slice(prefix.length)}
                </button>
              ) : (
                o.Key.slice(prefix.length)
              ),
            text: (o) => o.Key,
          },
          { header: 'Type', cell: (o) => typeOf(o.Key) || '–' },
          { header: 'Last modified', cell: (o) => (o.folder ? '–' : date(o.LastModified)) },
          { header: 'Size', cell: (o) => (o.folder ? '–' : size(o.Size)) },
        ]}
      />
      {upload && <UploadDialog ctx={ctx} bucket={bucket} prefix={prefix} onDone={() => setUpload(false)} />}
      {folder !== null && (
        <Modal
          title="Create folder"
          confirm="Create folder"
          onCancel={() => setFolder(null)}
          onConfirm={() => {
            if (folder && !folder.includes('/') && ctx.call('s3api', 'put-object', { bucket, key: `${prefix}${folder}/` })) ctx.flash({ kind: 'success', text: `Successfully created folder "${folder}"` });
            setFolder(null);
          }}
        >
          <Field label="Folder name" description="Folder names can't contain /. A folder is an object whose key ends in /.">
            <input value={folder} onChange={(e) => setFolder(e.target.value)} autoFocus />
          </Field>
        </Modal>
      )}
      {del && (
        <Modal
          title="Delete objects"
          danger
          confirm="Delete objects"
          confirmText="permanently delete"
          onCancel={() => setDel(false)}
          onConfirm={() => {
            const done = files.filter((k) => ctx.call('s3api', 'delete-object', { bucket, key: k }));
            if (done.length) ctx.flash({ kind: 'success', text: `Successfully deleted ${done.length} object(s)` });
            setDel(false);
            setSelected([]);
          }}
        >
          <ul>
            {files.map((k) => (
              <li key={k}>
                <code>{k}</code>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </Container>
  );
}

interface Entry {
  name: string;
  path: string;
  dir: boolean;
  size: number;
}

/** "Add files": the learner's files on the workstation, then one PutObject each. */
function UploadDialog({ ctx, bucket, prefix, onDone }: { ctx: Ctx; bucket: string; prefix: string; onDone: () => void }) {
  const [dir, setDir] = useState('~');
  const [picked, setPicked] = useState<Entry[]>([]);
  const listing = ctx.api('GET', `/api/files?dir=${encodeURIComponent(dir)}`);
  const data = listing.ok ? (listing.data as { dir: string; parent: string | null; entries: Entry[] }) : undefined;
  return (
    <Modal
      title="Upload"
      confirm={`Upload ${picked.length || ''} file${picked.length === 1 ? '' : 's'}`.replace('  ', ' ')}
      onCancel={onDone}
      onConfirm={() => {
        const done = picked.filter((f) => ctx.call('s3api', 'put-object', { bucket, key: `${prefix}${f.name}`, body: f.path, 'content-type': mime(f.name) }));
        if (done.length) ctx.flash({ kind: 'success', text: `Upload succeeded: ${done.length} file(s), ${size(done.reduce((t, f) => t + f.size, 0))} to s3://${bucket}/${prefix}` });
        onDone();
      }}
    >
      <p className="muted">
        Destination: <code>{`s3://${bucket}/${prefix}`}</code>
      </p>
      <div className="aws-files" role="listbox" aria-label="Files on the workstation">
        <div className="aws-files-path">
          <code>{data?.dir ?? dir}</code>
        </div>
        {!listing.ok && <Alert>{listing.error}</Alert>}
        {data?.parent && (
          <button type="button" className="link" onClick={() => setDir(data.parent!)}>
            📁 ..
          </button>
        )}
        {data?.entries.map((e) =>
          e.dir ? (
            <button key={e.path} type="button" className="link" onClick={() => setDir(e.path)}>
              📁 {e.name}
            </button>
          ) : (
            <label key={e.path} className="aws-check">
              <input type="checkbox" checked={picked.some((x) => x.path === e.path)} onChange={(ev) => setPicked(ev.target.checked ? [...picked, e] : picked.filter((x) => x.path !== e.path))} /> 📄 {e.name} <span className="muted">{size(e.size)}</span>
            </label>
          ),
        )}
        {data && !data.entries.length && <p className="muted">This folder is empty.</p>}
      </div>
    </Modal>
  );
}

function Properties({ p, ctx, info }: { p: Page; ctx: Ctx; info: { name: string; region: string; created: number; websiteEndpoint: string } }) {
  const versioning = res<{ Status?: string }>(p, 'versioning')?.Status;
  const website = res<{ IndexDocument: { Suffix: string }; ErrorDocument?: { Key: string } }>(p, 'website');
  const tags = res<{ TagSet: { Key: string; Value: string }[] }>(p, 'tags')?.TagSet ?? [];
  const [editVersioning, setEditVersioning] = useState(false);
  const [editSite, setEditSite] = useState(false);
  const [vOn, setVOn] = useState(versioning === 'Enabled');
  const [siteOn, setSiteOn] = useState(!!website);
  const [index, setIndex] = useState(website?.IndexDocument.Suffix ?? 'index.html');
  const [error, setError] = useState(website?.ErrorDocument?.Key ?? '');
  return (
    <>
      <Container title="Bucket overview">
        <KV items={[['AWS Region', `${p.regions.find((r) => r.id === info.region)?.name ?? ''} ${info.region}`], ['Amazon Resource Name (ARN)', <code key="a">arn:aws:s3:::{info.name}</code>], ['Creation date', date(info.created)]]} />
      </Container>
      <Container title="Bucket Versioning" actions={<button type="button" onClick={() => setEditVersioning(!editVersioning)}>Edit</button>}>
        <CallError p={p} k="versioning" />
        {editVersioning ? (
          <>
            <fieldset className="aws-radios">
              <legend className="sr-only">Bucket Versioning</legend>
              <label>
                <input type="radio" checked={!vOn} onChange={() => setVOn(false)} /> Suspend
              </label>
              <label>
                <input type="radio" checked={vOn} onChange={() => setVOn(true)} /> Enable
              </label>
            </fieldset>
            <div className="aws-actions end">
              <button type="button" className="link" onClick={() => setEditVersioning(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  if (ctx.call('s3api', 'put-bucket-versioning', { bucket: info.name, 'versioning-configuration': `Status=${vOn ? 'Enabled' : 'Suspended'}` })) ctx.flash({ kind: 'success', text: 'Successfully edited Bucket Versioning' });
                  setEditVersioning(false);
                }}
              >
                Save changes
              </button>
            </div>
          </>
        ) : (
          <KV items={[['Bucket Versioning', versioning ?? 'Disabled']]} />
        )}
      </Container>
      <Encryption key={JSON.stringify(res(p, 'encryption'))} p={p} ctx={ctx} bucket={info.name} />
      <Container title="Tags" count={tags.length}>
        {tags.length ? <Table label="tags" filter={false} items={tags} rowKey={(t) => t.Key} columns={[{ header: 'Key', cell: (t) => t.Key }, { header: 'Value', cell: (t) => t.Value }]} /> : <p className="muted">No tags associated with this resource.</p>}
      </Container>
      <Container title="Static website hosting" actions={<button type="button" onClick={() => setEditSite(!editSite)}>Edit</button>}>
        {editSite ? (
          <>
            <fieldset className="aws-radios">
              <legend className="sr-only">Static website hosting</legend>
              <label>
                <input type="radio" checked={!siteOn} onChange={() => setSiteOn(false)} /> Disable
              </label>
              <label>
                <input type="radio" checked={siteOn} onChange={() => setSiteOn(true)} /> Enable
              </label>
            </fieldset>
            {siteOn && (
              <>
                <Field label="Index document" description="Specify the home or default page of the website.">
                  <input value={index} onChange={(e) => setIndex(e.target.value)} />
                </Field>
                <Field label="Error document - optional" description="This is returned when an error occurs.">
                  <input value={error} onChange={(e) => setError(e.target.value)} placeholder="error.html" />
                </Field>
                <Alert kind="info">For your customers to access content at the website endpoint, you must make all your content publicly readable: turn off Block Public Access and add a bucket policy that allows s3:GetObject.</Alert>
              </>
            )}
            <div className="aws-actions end">
              <button type="button" className="link" onClick={() => setEditSite(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  const ok = siteOn ? ctx.call('s3api', 'put-bucket-website', { bucket: info.name, 'website-configuration': JSON.stringify({ IndexDocument: { Suffix: index }, ...(error ? { ErrorDocument: { Key: error } } : {}) }) }) : ctx.call('s3api', 'delete-bucket-website', { bucket: info.name });
                  if (ok) ctx.flash({ kind: 'success', text: 'Successfully edited static website hosting' });
                  setEditSite(false);
                }}
              >
                Save changes
              </button>
            </div>
          </>
        ) : website ? (
          <KV items={[['Static website hosting', 'Enabled'], ['Hosting type', 'Bucket hosting'], ['Bucket website endpoint', <a key="e" href={info.websiteEndpoint} onClick={(e) => { e.preventDefault(); ctx.navigate(info.websiteEndpoint); }}>{info.websiteEndpoint}</a>]]} />
        ) : (
          <KV items={[['Static website hosting', 'Disabled']]} />
        )}
      </Container>
    </>
  );
}

/** Default encryption: SSE-S3, or SSE-KMS with aws/s3 or one of the account's own keys. */
function Encryption({ p, ctx, bucket }: { p: Page; ctx: Ctx; bucket: string }) {
  const rule = res<{ ServerSideEncryptionConfiguration: { Rules: { ApplyServerSideEncryptionByDefault: { SSEAlgorithm: string; KMSMasterKeyID?: string }; BucketKeyEnabled: boolean }[] } }>(p, 'encryption')?.ServerSideEncryptionConfiguration.Rules[0];
  const now = rule?.ApplyServerSideEncryptionByDefault;
  const [edit, setEdit] = useState(false);
  const [kms, setKms] = useState(now?.SSEAlgorithm === 'aws:kms');
  const [key, setKey] = useState(now?.KMSMasterKeyID ?? '');
  const [bucketKey, setBucketKey] = useState(now?.SSEAlgorithm === 'aws:kms' ? !!rule?.BucketKeyEnabled : true);
  const aliases = (res<{ Aliases: { AliasName: string; AliasArn: string; TargetKeyId: string }[] }>(p, 'aliases')?.Aliases ?? []).filter((a) => !a.AliasName.startsWith('alias/aws/'));
  const known = aliases.find((a) => key && (key === a.AliasName || key === a.AliasArn || key.endsWith(a.TargetKeyId)));
  const save = () => {
    const by = kms ? { SSEAlgorithm: 'aws:kms', ...(key ? { KMSMasterKeyID: key } : {}) } : { SSEAlgorithm: 'AES256' };
    if (ctx.call('s3api', 'put-bucket-encryption', { bucket, 'server-side-encryption-configuration': JSON.stringify({ Rules: [{ ApplyServerSideEncryptionByDefault: by, BucketKeyEnabled: kms && bucketKey }] }) })) ctx.flash({ kind: 'success', text: 'Successfully edited default encryption' });
    setEdit(false);
  };
  return (
    <Container
      title="Default encryption"
      actions={
        <button type="button" onClick={() => setEdit(!edit)}>
          Edit
        </button>
      }
    >
      <CallError p={p} k="encryption" />
      {!edit && now && <KV items={[['Encryption type', now.SSEAlgorithm === 'aws:kms' ? 'Server-side encryption with AWS KMS keys (SSE-KMS)' : 'Server-side encryption with Amazon S3 managed keys (SSE-S3)'], ...(now.SSEAlgorithm === 'aws:kms' ? [['Encryption key', known ? known.AliasName.replace('alias/', '') : now.KMSMasterKeyID ?? 'aws/s3'], ['Bucket Key', rule!.BucketKeyEnabled ? 'Enabled' : 'Disabled']] as [string, string][] : [])]} />}
      {edit && (
        <>
          <p className="muted">Applies to new objects. Objects already in the bucket keep the encryption they have.</p>
          <fieldset className="aws-radios">
            <legend>Encryption type</legend>
            <label>
              <input type="radio" checked={!kms} onChange={() => setKms(false)} /> <span>Server-side encryption with Amazon S3 managed keys (SSE-S3)</span>
            </label>
            <label>
              <input type="radio" checked={kms} onChange={() => setKms(true)} /> <span>Server-side encryption with AWS KMS keys (SSE-KMS)</span>
            </label>
          </fieldset>
          {kms && (
            <>
              <Field label="AWS KMS key">
                <select value={known?.AliasArn ?? key} onChange={(e) => setKey(e.target.value)}>
                  <option value="">aws/s3 (AWS managed key)</option>
                  {key && !known && <option value={key}>{key}</option>}
                  {aliases.map((a) => (
                    <option key={a.AliasArn} value={a.AliasArn}>
                      {a.AliasName.replace('alias/', '')}
                    </option>
                  ))}
                </select>
              </Field>
              <CallError p={p} k="aliases" what="keys" />
              <label>
                <input type="checkbox" checked={bucketKey} onChange={(e) => setBucketKey(e.target.checked)} /> Enable Bucket Key (fewer calls to AWS KMS, lower cost)
              </label>
            </>
          )}
          <div className="aws-actions end">
            <button type="button" className="link" onClick={() => setEdit(false)}>
              Cancel
            </button>
            <button type="button" className="primary" onClick={save}>
              Save changes
            </button>
          </div>
        </>
      )}
    </Container>
  );
}

function Permissions({ p, ctx, info }: { p: Page; ctx: Ctx; info: { name: string; public: boolean } }) {
  const pab = res<{ PublicAccessBlockConfiguration: Record<string, boolean> }>(p, 'publicAccess')?.PublicAccessBlockConfiguration;
  const blocked = pab ? Object.values(pab).some(Boolean) : false;
  const policy = res<{ Policy: string }>(p, 'policy')?.Policy;
  const [editBlock, setEditBlock] = useState(false);
  const [block, setBlock] = useState(blocked);
  const [confirmOff, setConfirmOff] = useState(false);
  const [editPolicy, setEditPolicy] = useState(false);
  const [doc, setDoc] = useState(policy ? pretty(policy) : '');
  const savePab = () => {
    const ok = block ? ctx.call('s3api', 'put-public-access-block', { bucket: info.name, 'public-access-block-configuration': 'BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true' }) : ctx.call('s3api', 'delete-public-access-block', { bucket: info.name });
    if (ok) ctx.flash({ kind: 'success', text: 'Successfully edited Block Public Access settings for this bucket.' });
    setEditBlock(false);
    setConfirmOff(false);
  };
  const example = JSON.stringify({ Version: '2012-10-17', Statement: [{ Sid: 'PublicReadGetObject', Effect: 'Allow', Principal: '*', Action: 's3:GetObject', Resource: `arn:aws:s3:::${info.name}/*` }] }, null, 2);
  return (
    <>
      {info.public && <Alert kind="warning" title="Publicly accessible">Everyone on the internet can read objects in this bucket.</Alert>}
      <Container title="Block public access (bucket settings)" actions={<button type="button" onClick={() => setEditBlock(!editBlock)}>Edit</button>}>
        <CallError p={p} k="publicAccess" />
        {editBlock ? (
          <>
            <label className="aws-check">
              <input type="checkbox" checked={block} onChange={(e) => setBlock(e.target.checked)} /> Block <em>all</em> public access
            </label>
            <div className="aws-actions end">
              <button type="button" className="link" onClick={() => setEditBlock(false)}>
                Cancel
              </button>
              <button type="button" className="primary" onClick={() => (block ? savePab() : setConfirmOff(true))}>
                Save changes
              </button>
            </div>
          </>
        ) : (
          <KV items={[['Block all public access', pab ? (blocked ? '✔ On' : '⚠ Off') : '–']]} />
        )}
      </Container>
      <Container
        title="Bucket policy"
        actions={
          <>
            <button type="button" onClick={() => { setDoc(policy ? pretty(policy) : example); setEditPolicy(true); }}>
              Edit
            </button>
            <button
              type="button"
              disabled={!policy}
              onClick={() => {
                if (ctx.call('s3api', 'delete-bucket-policy', { bucket: info.name })) ctx.flash({ kind: 'success', text: 'Successfully deleted bucket policy.' });
              }}
            >
              Delete
            </button>
          </>
        }
      >
        {editPolicy ? (
          <>
            <Field label="Policy" description={<>Bucket ARN: <code>arn:aws:s3:::{info.name}</code></>}>
              <textarea className="mono" rows={14} value={doc} onChange={(e) => setDoc(e.target.value)} spellCheck={false} />
            </Field>
            <div className="aws-actions end">
              <button type="button" className="link" onClick={() => setEditPolicy(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  if (ctx.call('s3api', 'put-bucket-policy', { bucket: info.name, policy: doc })) {
                    ctx.flash({ kind: 'success', text: 'Successfully edited bucket policy.' });
                    setEditPolicy(false);
                  }
                }}
              >
                Save changes
              </button>
            </div>
          </>
        ) : policy ? (
          <pre className="aws-code">{pretty(policy)}</pre>
        ) : (
          <p className="muted">No policy to display.{errOf(p, 'policy')?.code !== 'NoSuchBucketPolicy' && <CallError p={p} k="policy" />}</p>
        )}
      </Container>
      {confirmOff && (
        <Modal title="Edit Block public access (bucket settings)" confirm="Confirm" confirmText="confirm" onCancel={() => setConfirmOff(false)} onConfirm={savePab}>
          <p>Updating the Block Public Access settings for this bucket will affect this bucket and all objects within. This may result in some objects becoming public.</p>
        </Modal>
      )}
    </>
  );
}
