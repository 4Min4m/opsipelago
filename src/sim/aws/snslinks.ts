/**
 * The links in SNS emails, https://sns.<region>.amazonaws.com/confirmation.html and /unsubscribe.html: opened in the
 * browser or with curl, they confirm or end a subscription. No sign-in: whoever has the link may use it, as on AWS.
 */
import { registerHttpProvider, type HttpResult } from '../net';
import type { SimState } from '../state';
import { snsOf } from './sns';

const page = (status: number, title: string, body: string): HttpResult => ({
  kind: 'response',
  res: { status, headers: { 'Content-Type': 'text/html; charset=utf-8' }, body: `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>\n<body style="font: 16px sans-serif; margin: 40px; color: #16191f; background: #fff">\n<h1>Simple Notification Service</h1>\n<h2>${title}</h2>\n${body}\n</body></html>\n` },
});
const invalid = () => page(400, 'Invalid token', '<p>This link is not valid, or the subscription no longer exists.</p>');

function open(state: SimState, region: string, url: URL): HttpResult {
  const topics = snsOf(state.aws!).topics.filter((t) => t.region === region);
  const q = url.searchParams;
  if (url.pathname === '/confirmation.html') {
    const t = topics.find((x) => x.arn === q.get('TopicArn'));
    const s = t?.subs.find((x) => x.token && x.token === q.get('Token'));
    if (!t || !s) return invalid();
    s.confirmed = true;
    return page(200, 'Subscription confirmed!', `<p>You have successfully subscribed.</p>\n<p>Your subscription's id is:<br><code>${s.arn}</code></p>`);
  }
  if (url.pathname === '/unsubscribe.html') {
    const arn = q.get('SubscriptionArn');
    const t = topics.find((x) => x.subs.some((s) => s.arn === arn));
    if (!t) return invalid();
    t.subs = t.subs.filter((s) => s.arn !== arn);
    return page(200, 'Subscription removed!', `<p>Your subscription's id was:<br><code>${arn}</code></p>`);
  }
  return page(404, 'Not found', '');
}

export function wireSnsLinks(): void {
  registerHttpProvider((state, req) => {
    const m = /^sns\.([a-z0-9-]+)\.amazonaws\.com$/.exec(req.host.toLowerCase());
    if (!m || state.context || !state.aws) return undefined;
    return open(state, m[1], new URL(req.key));
  }, 2);
}
