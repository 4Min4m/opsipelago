import { useState } from 'react';
import { A, Alert, CallError, Container, date, errOf, Field, Header, KV, Menu, Modal, res, Table, tag, type Ctx, type Page } from './common';
import { sgsOf } from './Ec2';
import { Crumbs, FormActions, Refresh, SgPicker, TagsTable } from './forms';

/** EC2 > Instances > Launch Templates: create, new versions, the default version. */

export interface Lt {
  LaunchTemplateId: string;
  LaunchTemplateName: string;
  CreateTime: string;
  CreatedBy: string;
  DefaultVersionNumber: number;
  LatestVersionNumber: number;
}
interface LtData {
  ImageId?: string;
  InstanceType?: string;
  KeyName?: string;
  SecurityGroupIds?: string[];
  UserData?: string;
  TagSpecifications?: { ResourceType?: string; Tags?: { Key: string; Value: string }[] }[];
  NetworkInterfaces?: { DeviceIndex?: number; AssociatePublicIpAddress?: boolean; Groups?: string[] }[];
}
interface Version {
  VersionNumber: number;
  VersionDescription?: string;
  CreateTime: string;
  DefaultVersion: boolean;
  LaunchTemplateData: LtData;
}
export const templatesOf = (p: Page) => res<{ LaunchTemplates: Lt[] }>(p, 'launchTemplates')?.LaunchTemplates ?? [];

const BASE = '/ec2/launch-templates';
const encode = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
const decode = (b64: string) => {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  } catch {
    return b64;
  }
};
const groupsIn = (d: LtData) => d.SecurityGroupIds ?? d.NetworkInterfaces?.[0]?.Groups ?? [];
const instanceTags = (d: LtData) => d.TagSpecifications?.find((t) => t.ResourceType === 'instance')?.Tags ?? [];

export function LaunchTemplates({ p, ctx }: { p: Page; ctx: Ctx }) {
  if (p.id === 'create') return <Editor p={p} ctx={ctx} />;
  if (!p.id) return <List p={p} ctx={ctx} />;
  const [id, action] = p.id.split('/');
  const lt = templatesOf(p).find((t) => t.LaunchTemplateId === id);
  const versions = res<{ LaunchTemplateVersions: Version[] }>(p, 'versions')?.LaunchTemplateVersions ?? [];
  if (!lt || !versions.length)
    return (
      <div className="aws-page">
        <Crumbs ctx={ctx} trail={[[BASE, 'Launch templates']]} here={id} />
        <CallError p={p} k={errOf(p, 'launchTemplates') ? 'launchTemplates' : 'versions'} what="the launch template" />
      </div>
    );
  return action === 'new-version' ? <Editor p={p} ctx={ctx} lt={lt} versions={versions} /> : <Detail p={p} ctx={ctx} lt={lt} versions={versions} />;
}

function DeleteLt({ lt, ctx, onDone }: { lt: Lt; ctx: Ctx; onDone: () => void }) {
  return (
    <Modal
      title="Delete launch template?"
      danger
      confirm="Delete"
      confirmText="Delete"
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        if (!ctx.call('ec2', 'delete-launch-template', { 'launch-template-id': lt.LaunchTemplateId })) return;
        ctx.flash({ kind: 'success', text: `Successfully deleted ${lt.LaunchTemplateName}` });
        ctx.navigate(BASE);
      }}
    >
      <p>
        Deleting <strong>{lt.LaunchTemplateName}</strong> deletes all of its versions. An Auto Scaling group that uses it can&apos;t launch instances any more.
      </p>
    </Modal>
  );
}

function List({ p, ctx }: { p: Page; ctx: Ctx }) {
  const list = templatesOf(p);
  const [selected, setSelected] = useState<string[]>([]);
  const [del, setDel] = useState(false);
  const lt = list.find((t) => t.LaunchTemplateId === selected[0]);
  return (
    <div className="aws-page">
      <Header
        title="Launch templates"
        count={list.length}
        actions={
          <>
            <Refresh ctx={ctx} />
            <Menu
              label="Actions"
              disabled={!lt}
              items={[
                ['Modify template (Create new version)', () => ctx.navigate(`${BASE}/${lt!.LaunchTemplateId}/new-version`)],
                ['Create Auto Scaling group', () => ctx.navigate(`/ec2/auto-scaling-groups/create?template=${lt!.LaunchTemplateId}`)],
                ['Delete template', () => setDel(true)],
              ]}
            />
            <button type="button" className="primary" onClick={() => ctx.navigate(`${BASE}/create`)}>
              Create launch template
            </button>
          </>
        }
      />
      <CallError p={p} k="launchTemplates" what="launch templates" />
      <Table
        label="launch templates"
        items={list}
        rowKey={(t) => t.LaunchTemplateId}
        selection="single"
        selected={selected}
        onSelect={setSelected}
        columns={[
          { header: 'Launch Template ID', cell: (t) => <A to={`${BASE}/${t.LaunchTemplateId}`} ctx={ctx}>{t.LaunchTemplateId}</A>, text: (t) => t.LaunchTemplateId },
          { header: 'Launch Template Name', cell: (t) => t.LaunchTemplateName, text: (t) => t.LaunchTemplateName },
          { header: 'Default Version', cell: (t) => t.DefaultVersionNumber },
          { header: 'Latest Version', cell: (t) => t.LatestVersionNumber },
          { header: 'Create Time', cell: (t) => date(t.CreateTime) },
          { header: 'Created By', cell: (t) => t.CreatedBy },
        ]}
      />
      {del && lt && <DeleteLt lt={lt} ctx={ctx} onDone={() => setDel(false)} />}
    </div>
  );
}

function Detail({ p, ctx, lt, versions }: { p: Page; ctx: Ctx; lt: Lt; versions: Version[] }) {
  const [shown, setShown] = useState(Number(p.query.version) || lt.DefaultVersionNumber);
  const [del, setDel] = useState(false);
  const v = versions.find((x) => x.VersionNumber === shown) ?? versions[0];
  const d = v.LaunchTemplateData;
  const nic = d.NetworkInterfaces?.[0];
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Launch templates']]} here={lt.LaunchTemplateId} />
      <Header
        title={`${lt.LaunchTemplateName} (${lt.LaunchTemplateId})`}
        actions={
          <Menu
            label="Actions"
            items={[
              ['Modify template (Create new version)', () => ctx.navigate(`${BASE}/${lt.LaunchTemplateId}/new-version?version=${v.VersionNumber}`)],
              [
                'Set default version',
                () => {
                  if (ctx.call('ec2', 'modify-launch-template', { 'launch-template-id': lt.LaunchTemplateId, 'default-version': String(v.VersionNumber) })) ctx.flash({ kind: 'success', text: `Version ${v.VersionNumber} is now the default version of ${lt.LaunchTemplateName}` });
                },
                v.DefaultVersion,
              ],
              ['Delete template', () => setDel(true)],
            ]}
          />
        }
      />
      <Container title="Launch template details">
        <KV items={[['Launch template ID', lt.LaunchTemplateId], ['Launch template name', lt.LaunchTemplateName], ['Default version', String(lt.DefaultVersionNumber)], ['Owner', lt.CreatedBy]]} />
      </Container>
      <Container title="Launch template version details">
        <Field label="Version">
          <select value={v.VersionNumber} onChange={(e) => setShown(Number(e.target.value))}>
            {versions.map((x) => (
              <option key={x.VersionNumber} value={x.VersionNumber}>
                {x.VersionNumber}
                {x.DefaultVersion ? ' (Default)' : ''}
                {x.VersionDescription ? ` · ${x.VersionDescription}` : ''}
              </option>
            ))}
          </select>
        </Field>
        <KV
          items={[
            ['Description', v.VersionDescription ?? ''],
            ['Date created', date(v.CreateTime)],
            ['AMI ID', d.ImageId ?? ''],
            ['Instance type', d.InstanceType ?? ''],
            ['Key pair name', d.KeyName ?? ''],
            ['Security group IDs', groupsIn(d).join(', ')],
            ['Auto-assign public IP', nic?.AssociatePublicIpAddress === undefined ? 'Not included' : nic.AssociatePublicIpAddress ? 'Enable' : 'Disable'],
          ]}
        />
        {d.UserData && (
          <>
            <h3>User data</h3>
            <pre className="aws-code">{decode(d.UserData)}</pre>
          </>
        )}
        <h3>Resource tags (instances)</h3>
        <TagsTable tags={instanceTags(d)} />
      </Container>
      {del && <DeleteLt lt={lt} ctx={ctx} onDone={() => setDel(false)} />}
    </div>
  );
}

/** Create a template, or a new version of one: the form starts from the version it modifies. */
function Editor({ p, ctx, lt, versions = [] }: { p: Page; ctx: Ctx; lt?: Lt; versions?: Version[] }) {
  const images = res<{ Images: { ImageId: string; Name: string; Description: string; Public: boolean }[] }>(p, 'images')?.Images ?? [];
  const types = (p.instanceTypes as { name: string; vcpu: number; memMb: number }[]) ?? [];
  const keys = res<{ KeyPairs: { KeyName: string }[] }>(p, 'keyPairs')?.KeyPairs ?? [];
  const sgs = sgsOf(p);
  const source = versions.find((v) => v.VersionNumber === Number(p.query.version)) ?? versions[0];
  const base = source?.LaunchTemplateData ?? {};
  const [name, setName] = useState(lt?.LaunchTemplateName ?? '');
  const [description, setDescription] = useState('');
  const [ami, setAmi] = useState(base.ImageId ?? '');
  const [type, setType] = useState(base.InstanceType ?? '');
  const [key, setKey] = useState(base.KeyName ?? '');
  const [groups, setGroups] = useState(groupsIn(base));
  const nic = base.NetworkInterfaces?.[0];
  const [publicIp, setPublicIp] = useState<'' | 'enable' | 'disable'>(nic?.AssociatePublicIpAddress === undefined ? '' : nic.AssociatePublicIpAddress ? 'enable' : 'disable');
  const [nameTag, setNameTag] = useState(tag(instanceTags(base)));
  const [userData, setUserData] = useState(base.UserData ? decode(base.UserData) : '');
  const data = (): LtData => {
    // Fields this form doesn't show (other tags, other resource types) are kept from the source version.
    const { SecurityGroupIds: _s, NetworkInterfaces: _n, UserData: _u, KeyName: _k, ImageId: _i, InstanceType: _t, TagSpecifications: specs = [], ...rest } = base;
    const tags = [...(nameTag ? [{ Key: 'Name', Value: nameTag }] : []), ...instanceTags(base).filter((t) => t.Key !== 'Name')];
    const tagSpecs = [...(tags.length ? [{ ResourceType: 'instance', Tags: tags }] : []), ...specs.filter((t) => t.ResourceType !== 'instance')];
    return {
      ...rest,
      ...(ami ? { ImageId: ami } : {}),
      ...(type ? { InstanceType: type } : {}),
      ...(key ? { KeyName: key } : {}),
      // With a network interface in the template, the security groups belong to the interface.
      ...(publicIp ? { NetworkInterfaces: [{ DeviceIndex: 0, AssociatePublicIpAddress: publicIp === 'enable', ...(groups.length ? { Groups: groups } : {}) }] } : groups.length ? { SecurityGroupIds: groups } : {}),
      ...(tagSpecs.length ? { TagSpecifications: tagSpecs } : {}),
      ...(userData.trim() ? { UserData: encode(userData) } : {}),
    };
  };
  const submit = () => {
    const common = { 'launch-template-data': JSON.stringify(data()), ...(description ? { 'version-description': description } : {}) };
    if (lt) {
      const r = ctx.call<{ LaunchTemplateVersion: Version }>('ec2', 'create-launch-template-version', { 'launch-template-id': lt.LaunchTemplateId, ...common });
      if (!r) return;
      ctx.flash({ kind: 'success', text: `Successfully created version ${r.LaunchTemplateVersion.VersionNumber} of ${lt.LaunchTemplateName}. The default version is still ${lt.DefaultVersionNumber}.` });
      return ctx.navigate(`${BASE}/${lt.LaunchTemplateId}?version=${r.LaunchTemplateVersion.VersionNumber}`);
    }
    const r = ctx.call<{ LaunchTemplate: Lt }>('ec2', 'create-launch-template', { 'launch-template-name': name, ...common });
    if (!r) return;
    ctx.flash({ kind: 'success', text: `Successfully created ${name} (${r.LaunchTemplate.LaunchTemplateId})` });
    ctx.navigate(`${BASE}/${r.LaunchTemplate.LaunchTemplateId}`);
  };
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Launch templates'], ...((lt ? [[`${BASE}/${lt.LaunchTemplateId}`, lt.LaunchTemplateName]] : []) as [string, string][])]} here={lt ? 'Modify template' : 'Create launch template'} />
      <Header title={lt ? 'Modify template (Create new version)' : 'Create launch template'} description="Creating a launch template allows you to create a saved instance configuration that can be reused, shared and launched at a later time. Templates can have multiple versions." />
      <Container title="Launch template name and description">
        {lt ? (
          <KV items={[['Launch template name', lt.LaunchTemplateName], ['Source template version', String(source?.VersionNumber ?? '')]]} />
        ) : (
          <Field label="Launch template name - required" description="Must be unique to this account. Max 128 chars. No spaces or special characters like '&', '*', '@'.">
            <input value={name} onChange={(e) => setName(e.target.value)} autoCapitalize="off" />
          </Field>
        )}
        <Field label="Template version description">
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="A prod webserver for MyApp" />
        </Field>
      </Container>
      <Container title="Application and OS Images (Amazon Machine Image)">
        <CallError p={p} k="images" what="images" />
        <Field label="Amazon Machine Image">
          <select value={ami} onChange={(e) => setAmi(e.target.value)}>
            <option value="">Don&apos;t include in launch template</option>
            {images.map((i) => (
              <option key={i.ImageId} value={i.ImageId}>
                {i.Public ? i.Description : i.Name} · {i.ImageId}
              </option>
            ))}
          </select>
        </Field>
      </Container>
      <Container title="Instance type and key pair">
        <Field label="Instance type">
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Don&apos;t include in launch template</option>
            {types.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name} · {t.vcpu} vCPU · {t.memMb >= 1024 ? `${t.memMb / 1024} GiB` : `${t.memMb} MiB`} Memory
              </option>
            ))}
          </select>
        </Field>
        <Field label="Key pair name">
          <select value={key} onChange={(e) => setKey(e.target.value)}>
            <option value="">Don&apos;t include in launch template</option>
            {keys.map((k) => (
              <option key={k.KeyName}>{k.KeyName}</option>
            ))}
          </select>
        </Field>
      </Container>
      <Container title="Network settings">
        <p className="muted">Leave the subnet to the Auto Scaling group: it spreads its instances over the subnets you give it.</p>
        <SgPicker groups={sgs} value={groups} onChange={setGroups} />
        <Field label="Auto-assign public IP">
          <select value={publicIp} onChange={(e) => setPublicIp(e.target.value as typeof publicIp)}>
            <option value="">Don&apos;t include in launch template</option>
            <option value="enable">Enable</option>
            <option value="disable">Disable</option>
          </select>
        </Field>
      </Container>
      <Container title="Resource tags">
        <Field label="Name tag for the instances - optional">
          <input value={nameTag} onChange={(e) => setNameTag(e.target.value)} placeholder="web" />
        </Field>
      </Container>
      <Container title="Advanced details">
        <Field label="User data - optional" description="Commands that run as root on the first boot (cloud-init).">
          <textarea className="mono" rows={6} value={userData} onChange={(e) => setUserData(e.target.value)} placeholder={'#!/bin/bash\napt-get update\napt-get install -y nginx'} />
        </Field>
      </Container>
      {!ami || !type ? <Alert kind="info">An Auto Scaling group can only launch instances from a template that has an AMI and an instance type.</Alert> : null}
      <FormActions ctx={ctx} back={lt ? `${BASE}/${lt.LaunchTemplateId}` : BASE} label={lt ? 'Create template version' : 'Create launch template'} disabled={!name} onSubmit={submit} />
    </div>
  );
}
