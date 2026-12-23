import type { ReactNode } from 'react';
import { A, Field, res, tag, type Ctx, type Page } from './common';

/** Form pieces shared by the console's create and edit pages: VPC, subnets, security groups, breadcrumbs. */

type Tags = { Key: string; Value: string }[];
export interface VpcRow {
  VpcId: string;
  IsDefault: boolean;
  CidrBlock: string;
  Tags?: Tags;
}
export interface SubnetRow {
  SubnetId: string;
  VpcId: string;
  AvailabilityZone: string;
  CidrBlock: string;
  Tags?: Tags;
}
export const vpcsOf = (p: Page) => res<{ Vpcs: VpcRow[] }>(p, 'vpcs')?.Vpcs ?? [];
export const subnetsOf = (p: Page) => [...(res<{ Subnets: SubnetRow[] }>(p, 'subnets')?.Subnets ?? [])].sort((a, b) => a.AvailabilityZone.localeCompare(b.AvailabilityZone));
export const defaultVpc = (vpcs: VpcRow[]) => (vpcs.find((v) => v.IsDefault) ?? vpcs[0])?.VpcId ?? '';

export function Crumbs({ ctx, trail, here }: { ctx: Ctx; trail: [to: string, label: string][]; here: string }) {
  return (
    <nav className="aws-crumbs" aria-label="Breadcrumbs">
      {trail.map(([to, label]) => (
        <span key={to}>
          <A to={to} ctx={ctx}>
            {label}
          </A>{' '}
          ›{' '}
        </span>
      ))}
      {here}
    </nav>
  );
}

export function Refresh({ ctx }: { ctx: Ctx }) {
  const u = new URL(ctx.url);
  return (
    <button type="button" aria-label="Refresh" onClick={() => ctx.navigate(u.pathname + u.search)}>
      ⟳
    </button>
  );
}

export function VpcSelect({ vpcs, value, onChange }: { vpcs: VpcRow[]; value: string; onChange: (id: string) => void }) {
  return (
    <Field label="VPC">
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {vpcs.map((v) => (
          <option key={v.VpcId} value={v.VpcId}>
            {v.VpcId} {tag(v.Tags) ? `(${tag(v.Tags)})` : v.IsDefault ? '(default)' : ''} · {v.CidrBlock}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** A list of checkboxes, for choices the console shows as a multiselect. */
export function Checks({ legend, options, value, onChange, empty }: { legend: string; options: [id: string, label: ReactNode][]; value: string[]; onChange: (ids: string[]) => void; empty?: ReactNode }) {
  return (
    <fieldset className="aws-checks">
      <legend>{legend}</legend>
      {options.map(([id, label]) => (
        <label key={id}>
          <input type="checkbox" checked={value.includes(id)} onChange={(e) => onChange(e.target.checked ? [...value, id] : value.filter((v) => v !== id))} />
          <span>{label}</span>
        </label>
      ))}
      {!options.length && <p className="muted">{empty ?? 'None'}</p>}
    </fieldset>
  );
}

export function SubnetPicker({ subnets, value, onChange, legend = 'Availability Zones and subnets' }: { subnets: SubnetRow[]; value: string[]; onChange: (ids: string[]) => void; legend?: string }) {
  return <Checks legend={legend} value={value} onChange={onChange} empty="This VPC has no subnets." options={subnets.map((s) => [s.SubnetId, `${s.AvailabilityZone} · ${s.SubnetId} ${tag(s.Tags) ? `(${tag(s.Tags)}) ` : ''}· ${s.CidrBlock}`])} />;
}

export function SgPicker({ groups, value, onChange, legend = 'Security groups' }: { groups: { GroupId: string; GroupName: string }[]; value: string[]; onChange: (ids: string[]) => void; legend?: string }) {
  return <Checks legend={legend} value={value} onChange={onChange} empty="This VPC has no security groups." options={groups.map((g) => [g.GroupId, `${g.GroupName} (${g.GroupId})`])} />;
}

export function Radios<T extends string>({ legend, name, value, onChange, options }: { legend: string; name: string; value: T; onChange: (v: T) => void; options: [id: T, label: ReactNode, note?: ReactNode, disabled?: boolean][] }) {
  return (
    <fieldset className="aws-radios">
      <legend>{legend}</legend>
      {options.map(([id, label, note, off]) => (
        <label key={id}>
          <input type="radio" name={name} checked={value === id} disabled={off} onChange={() => onChange(id)} />
          <span>
            {label}
            {note && <small className="muted"> {note}</small>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** The Cancel / Create row under a form. */
export function FormActions({ ctx, back, label, onSubmit, disabled }: { ctx: Ctx; back: string; label: string; onSubmit: () => void; disabled?: boolean }) {
  return (
    <div className="aws-actions end">
      <button type="button" className="link" onClick={() => ctx.navigate(back)}>
        Cancel
      </button>
      <button type="button" className="primary" disabled={disabled} onClick={onSubmit}>
        {label}
      </button>
    </div>
  );
}

export function TagsTable({ tags }: { tags: Tags }) {
  return (
    <table className="aws-table" aria-label="Tags">
      <thead>
        <tr>
          <th>Key</th>
          <th>Value</th>
        </tr>
      </thead>
      <tbody>
        {tags.map((t) => (
          <tr key={t.Key}>
            <td>{t.Key}</td>
            <td>{t.Value}</td>
          </tr>
        ))}
        {!tags.length && (
          <tr>
            <td colSpan={2} className="aws-empty">
              No tags
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

/** Key/value rows for new tags; rows without a key are left out by `tagList`. */
export function TagsEditor({ tags, onChange }: { tags: Tags; onChange: (t: Tags) => void }) {
  const set = (i: number, t: Partial<Tags[number]>) => onChange(tags.map((x, n) => (n === i ? { ...x, ...t } : x)));
  return (
    <>
      {tags.map((t, i) => (
        <div key={i} className="aws-tag-row">
          <input aria-label={`Tag key ${i + 1}`} placeholder="Key" value={t.Key} onChange={(e) => set(i, { Key: e.target.value })} />
          <input aria-label={`Tag value ${i + 1}`} placeholder="Value - optional" value={t.Value} onChange={(e) => set(i, { Value: e.target.value })} />
          <button type="button" onClick={() => onChange(tags.filter((_, n) => n !== i))}>
            Remove
          </button>
        </div>
      ))}
      <div>
        <button type="button" onClick={() => onChange([...tags, { Key: '', Value: '' }])}>
          Add new tag
        </button>
      </div>
    </>
  );
}
export const tagList = (tags: Tags) => tags.filter((t) => t.Key.trim());
