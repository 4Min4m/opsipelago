// Step 160: how the link checker sorts an answer. Only a link that is clearly dead fails the check; a site that
// refuses or throttles automated requests (403, 429, a timeout) is listed to open by hand instead.
/** Answers that mean the page is gone. */
export const DEAD_STATUS = [404, 410];
/** Network errors that mean the address no longer exists. */
export const DEAD_CODES = ['ENOTFOUND', 'ERR_INVALID_URL', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED'];

/** 'ok' | 'dead' | 'unverified' for an HTTP status or an error code. */
export function classify(result) {
  if (result === null) return 'ok';
  if (typeof result === 'number') return DEAD_STATUS.includes(result) ? 'dead' : 'unverified';
  return DEAD_CODES.includes(result) ? 'dead' : 'unverified';
}

/** Groups urls by host, so one host gets one request at a time. */
export function byHost(urls) {
  const groups = new Map();
  for (const u of urls) {
    const host = new URL(u).host;
    groups.set(host, [...(groups.get(host) ?? []), u]);
  }
  return [...groups.values()];
}
