import { LinePlot } from '../../../views/LinePlot';
import { CallError, res, type Ctx, type Page } from './common';

/** Pieces shared by the Lambda, EventBridge and SNS pages: metric charts, ARNs, and letting a rule or topic call a function. */

export interface Fn {
  FunctionName: string;
  FunctionArn: string;
  Runtime: string;
  Role: string;
  Handler: string;
  CodeSize: number;
  Description: string;
  Timeout: number;
  MemorySize: number;
  LastModified: string;
  State: string;
  LastUpdateStatus: string;
  Environment?: { Variables: Record<string, string> };
}
export interface Rule {
  Name: string;
  Arn: string;
  State: string;
  Description?: string;
  ScheduleExpression: string;
}
export interface Target {
  Id: string;
  Arn: string;
  Input?: string;
}
export interface Statement {
  Sid: string;
  Principal: { Service?: string; AWS?: string };
  Action: string;
  Condition?: { ArnLike?: Record<string, string>; StringEquals?: Record<string, string> };
}

export const nameOf = (arn: string) => arn.split(/[:/]/).pop() ?? arn;
export const runtimeName = (r: string) => r.replace(/^python/, 'Python ');
export const isFn = (arn: string) => arn.startsWith('arn:aws:lambda:');
export const fnPath = (arn: string) => `/lambda/functions/${nameOf(arn)}`;
export const topicPath = (arn: string) => `/sns/topics/${nameOf(arn)}`;
export const functionsOf = (p: Page) => res<{ Functions: Fn[] }>(p, 'functions')?.Functions ?? [];
export const topicsOf = (p: Page) => (res<{ Topics: { TopicArn: string }[] }>(p, 'topics')?.Topics ?? []).map((t) => t.TopicArn);
export const statementsOf = (policy: string | undefined): Statement[] => (policy ? (JSON.parse(policy) as { Statement: Statement[] }).Statement : []);
export const sourceOf = (s: Statement) => s.Condition?.ArnLike?.['AWS:SourceArn'];

/** Add the resource-policy statement that lets a rule or topic invoke a function, unless it has one (what the console does for you). */
export function allowInvoke(ctx: Ctx, fnArn: string, service: 'events' | 'sns', sourceArn: string): boolean {
  const have = statementsOf(ctx.call<{ Policy: string }>('lambda', 'get-policy', { 'function-name': fnArn }, { quiet: true })?.Policy);
  if (have.some((s) => s.Principal.Service === `${service}.amazonaws.com` && s.Action === 'lambda:InvokeFunction' && (!sourceOf(s) || sourceOf(s) === sourceArn))) return true;
  return !!ctx.call('lambda', 'add-permission', { 'function-name': fnArn, 'statement-id': `${service === 'events' ? 'AWSEvents' : 'sns'}_${nameOf(sourceArn).replace(/[^\w-]/g, '-').slice(0, 60)}_${ctx.p.now}`, action: 'lambda:InvokeFunction', principal: `${service}.amazonaws.com`, 'source-arn': sourceArn });
}

const span = (h: number) => (h === 168 ? '1w' : h === 24 ? '1d' : `${h}h`);

export function RangePicker({ hours, options, onChange }: { hours: number; options: number[]; onChange: (h: number) => void }) {
  return (
    <div className="aws-seg" role="group" aria-label="Time range">
      {options.map((h) => (
        <button key={h} type="button" className={h === hours ? 'active' : ''} aria-pressed={h === hours} onClick={() => onChange(h)}>
          {span(h)}
        </button>
      ))}
    </div>
  );
}

/** One metric the page fetched as `metric:<name>`. */
export function MetricChart({ p, name, title, statistic = 'Sum' }: { p: Page; name: string; title: string; statistic?: 'Sum' | 'Average' }) {
  const key = `metric:${name}`;
  const points = (res<{ Datapoints: Record<string, number | string>[] }>(p, key)?.Datapoints ?? []).map((d) => [Math.floor(Date.parse(String(d.Timestamp)) / 1000), Number(d[statistic])] as [number, number]).sort((a, b) => a[0] - b[0]);
  return (
    <div>
      <h3>{title}</h3>
      <CallError p={p} k={key} what={name} />
      {points.length ? <LinePlot compact data={{ series: [{ label: name, points }], hidden: 0 }} end={Math.floor(p.now / 1000)} range={Number(p.hours) * 3600} label={`${title}, last ${span(Number(p.hours))}`} /> : <p className="muted">No data available in this time range.</p>}
    </div>
  );
}
