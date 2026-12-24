import type { CommandDef } from '../../shell/types';
import { type HttpResult, httpRequest, parseUrl } from '../../net';
import { errText } from './util';
import { resolveHost } from '../../netsim/resolve';

const STATUS_TEXT: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  204: 'No Content',
  301: 'Moved Permanently',
  302: 'Found',
  304: 'Not Modified',
  307: 'Temporary Redirect',
  308: 'Permanent Redirect',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  408: 'Request Timeout',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Temporarily Unavailable',
  504: 'Gateway Time-out',
};

/** HTTP answers --retry tries again (curl's own list); everything else is final. */
const TRANSIENT = [408, 429, 500, 502, 503, 504];
/** The longest pause --retry doubles up to. */
const RETRY_SLEEP_MAX = 600;

/**
 * Mocked curl: responses come from simulated services (e.g. Docker containers)
 * or static `state.network` entries. No real network access, ever.
 */
export const curl: CommandDef = {
  name: 'curl',
  summary: 'transfer a URL (simulated, offline)',
  run(ctx) {
    let silent = false;
    let showErrors = false;
    let include = false;
    let headOnly = false;
    let fail = false;
    let verbose = false;
    let follow = false;
    let writeOut: string | undefined;
    let timeout: number | undefined;
    let outFile: string | undefined;
    let headerFile: string | undefined;
    let retries = 0;
    let retryDelay = 0;
    let retryMaxTime = 0;
    let retryRefused = false;
    let retryAll = false;
    const urls: string[] = [];
    let method: string | undefined;
    let body: string | undefined;
    let getData = false;
    let insecure = false;
    let cacert: string | undefined;
    const reqHeaders: Record<string, string> = {};
    const resolves: { host: string; port: number; addr: string }[] = [];
    // Expand combined boolean short flags: -sSfL → -s -S -f -L
    const args = ctx.args.flatMap((a) => (/^-[sSiIfLvkGN]{2,}$/.test(a) ? [...a.slice(1)].map((c) => '-' + c) : [a]));
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '--help' || a === '-h') {
        ctx.out('Usage: curl [options...] <url>\n -f, --fail        Fail fast with no output on HTTP errors\n -i, --include     Include response headers in output\n -I, --head        Show document info only\n -o, --output <file> Write to file instead of stdout\n -s, --silent      Silent mode\n -S, --show-error  Show error even when -s is used\n -u, --user <user:password> Server user and password\n -b, --cookie <data> Send cookies (name=value)\n');
        return 0;
      }
      if (a === '-s' || a === '--silent') silent = true;
      else if (a === '-S' || a === '--show-error') showErrors = true;
      else if (a === '-i' || a === '--include') include = true;
      else if (a === '-I' || a === '--head') headOnly = true;
      else if (a === '-f' || a === '--fail') fail = true;
      else if (a === '-N' || a === '--no-buffer') continue; // answers arrive whole here
      else if (a === '-v' || a === '--verbose') verbose = true;
      else if (a === '-w' || a === '--write-out') writeOut = args[++i] ?? '';
      else if (a === '--retry-connrefused') retryRefused = true;
      else if (a === '--retry-all-errors') retryAll = true;
      else if (a === '-D' || a === '--dump-header') headerFile = args[++i];
      else if (a === '--retry' || a === '--retry-delay' || a === '--retry-max-time') {
        const v = args[++i] ?? '';
        if (!/^\d+$/.test(v)) {
          ctx.err(`curl: option ${a}: expected a proper numerical parameter\ncurl: try 'curl --help' for more information\n`);
          return 2;
        }
        if (a === '--retry') retries = Number(v);
        else if (a === '--retry-delay') retryDelay = Number(v);
        else retryMaxTime = Number(v);
      } else if (a === '--connect-timeout' || a === '-m' || a === '--max-time') {
        const n = Number(args[++i]);
        if (!Number.isFinite(n) || n < 0) {
          ctx.err(`curl: option ${a}: expected a proper numerical parameter\ncurl: try 'curl --help' for more information\n`);
          return 2;
        }
        timeout = timeout === undefined ? n : Math.min(timeout, n);
      } else if (a === '-L' || a === '--location') follow = true;
       else if (a === '-o' || a === '--output') outFile = args[++i];
      else if (a === '-H' || a === '--header') {
        const h = args[++i] ?? '';
        const colon = h.indexOf(':');
        if (colon > 0) reqHeaders[h.slice(0, colon).trim().toLowerCase()] = h.slice(colon + 1).trim();
      } else if (a === '-u' || a === '--user') {
        const up = args[++i] ?? '';
        reqHeaders.authorization = 'Basic ' + btoa(up.includes(':') ? up : up + ':');
      } else if (a === '-b' || a === '--cookie') {
        const c = args[++i] ?? '';
        if (c.includes('=')) reqHeaders.cookie = reqHeaders.cookie ? `${reqHeaders.cookie}; ${c}` : c;
      } else if (a === '-X' || a === '--request') method = (args[++i] ?? 'GET').toUpperCase();
      else if (a === '-d' || a === '--data' || a === '--data-raw' || a === '--data-urlencode' || a === '--data-binary') {
        let d = args[++i] ?? '';
        if (d.startsWith('@') && a !== '--data-raw' && a !== '--data-urlencode') {
          // -d @file: read the body from a file (-d drops newlines, --data-binary keeps them).
          const name = d.slice(1);
          try {
            d = name === '-' ? ctx.stdin : ctx.vfs.readFile(ctx.resolve(name));
          } catch {
            ctx.err(`Warning: Couldn't read data from file "${name}", this makes an empty\nWarning: POST.\n`);
            d = '';
          }
          if (a !== '--data-binary') d = d.replace(/\r?\n/g, '');
        }
        // --data-urlencode name@file (or @file): the file's content, URL-encoded.
        const fromFile = a === '--data-urlencode' ? /^([^=@]*)@(.+)$/s.exec(d) : null;
        if (fromFile) {
          let content = '';
          try {
            content = fromFile[2] === '-' ? ctx.stdin : ctx.vfs.readFile(ctx.resolve(fromFile[2]));
          } catch {
            ctx.err(`Warning: Couldn't read data from file "${fromFile[2]}", this makes an empty\nWarning: POST.\n`);
          }
          const part = (fromFile[1] ? `${fromFile[1]}=` : '') + encodeURIComponent(content);
          body = body === undefined ? part : body + '&' + part;
          continue;
        }
        const enc = a === '--data-urlencode' ? d.replace(/^([^=]*=)?(.*)$/s, (_m, k: string | undefined, v: string) => (k ?? '') + encodeURIComponent(v)) : d;
        body = body === undefined ? enc : body + '&' + enc;
      } else if (a === '-G' || a === '--get') getData = true;
      else if (a === '-k' || a === '--insecure') insecure = true;
      else if (a === '--cacert') cacert = args[++i];
      else if (a === '--resolve') {
        const spec = args[++i] ?? '';
        const m = /^(\[?[^:\]]+\]?):(\d+):(.+)$/.exec(spec);
        if (!m) {
          ctx.err(`curl: (49) Couldn't parse CURLOPT_RESOLVE entry '${spec}'\n`);
          return 49;
        }
        resolves.push({ host: m[1].toLowerCase(), port: Number(m[2]), addr: m[3].replace(/^\[|\]$/g, '') });
      }
      else if (a.startsWith('-')) {
        ctx.err(`curl: option ${a}: is unknown (or not supported in opsipelago)\ncurl: try 'curl --help' for more information\n`);
        return 2;
      } else urls.push(a);
    }
    if (!urls.length) {
      ctx.err("curl: try 'curl --help' for more information\n");
      return 2;
    }
    const quietErrors = silent && !showErrors;
    let code = 0;
    const todo = urls.map((u) => ({ raw: u, hops: 0 }));
    for (let qi = 0; qi < todo.length; qi++) {
      const { raw, hops } = todo[qi];
      const url = parseUrl(getData && body !== undefined ? raw + (raw.includes('?') ? '&' : '?') + body : raw, method ?? (body !== undefined && !getData ? 'POST' : 'GET'));
      if (url) {
        if (body !== undefined && !getData) (url as typeof url & { body?: string }).body = body;
        if (insecure) url.insecure = true;
        if (cacert) {
          try {
            url.cacert = ctx.vfs.readFile(ctx.resolve(cacert));
          } catch {
            if (!quietErrors) ctx.err(`curl: (77) error setting certificate file: ${cacert}\n`);
            code = 77;
            continue;
          }
        }
      }
      if (!url) {
        if (!quietErrors) ctx.err(`curl: (3) URL rejected: Malformed input to a URL function\n`);
        code = 3;
        continue;
      }
      const pinned = resolves.find((r) => r.host === url.host.toLowerCase() && r.port === url.port);
      if (pinned) url.resolved = pinned.addr;
      const ip = pinned?.addr ?? remoteIp(ctx.state, url.host);
      if (verbose && ip) ctx.err(`*   Trying ${ip}:${url.port}...\n`);
      if (Object.keys(reqHeaders).length) url.headers = reqHeaders;
      let latency = 0;
      const attempt = (): HttpResult => {
        const r = httpRequest(ctx.state, timeout !== undefined ? { ...url, giveUpMs: timeout * 1000 } : url);
        latency = 0;
        if (r.kind === 'error' && r.code === 28 && timeout !== undefined) {
          return { kind: 'error', code: 28, message: `Failed to connect to ${url.host} port ${url.port} after ${Math.round(timeout * 1000) + 1} ms: Timeout was reached` };
        }
        // A slow answer (a model at work, a Chaos Mesh delay) arrives late, or after curl gave up.
        latency = r.kind === 'response' ? (r.res.latencyMs ?? 0) / 1000 : 0;
        const late = latency && timeout !== undefined && latency > timeout;
        ctx.state.clock += Math.round((late ? timeout! : latency) * 1000);
        return late ? { kind: 'error', code: 28, message: `Operation timed out after ${Math.round(timeout! * 1000)} milliseconds with 0 bytes received` } : r;
      };
      const began = ctx.state.clock;
      let result = attempt();
      let pause = retryDelay || 1;
      for (let left = retries; left > 0; left--) {
        const why =
          result.kind === 'error'
            ? result.code === 28 || result.code === 6 ? ': timeout' : result.code === 7 && retryRefused ? ': connection refused' : retryAll ? '(retrying all errors)' : null
            : TRANSIENT.includes(result.res.status) ? ': HTTP error' : fail && retryAll && result.res.status >= 400 ? '(retrying all errors)' : null;
        const spent = (ctx.state.clock - began) / 1000;
        if (!why || (retryMaxTime && spent >= retryMaxTime)) break;
        const after = result.kind === 'response' && why === ': HTTP error' ? Number(Object.entries(result.res.headers ?? {}).find(([k]) => k.toLowerCase() === 'retry-after')?.[1] ?? 0) : 0;
        const wait = after > 0 ? after : pause;
        if (after > 0 && retryMaxTime && spent + after > retryMaxTime) {
          if (!silent) ctx.err('Warning: The Retry-After: time would make this command line exceed the maximum \nWarning: allowed time for retries.\n');
          break;
        }
        // Without -o and -f every answer was already written when curl decides to try again.
        if (result.kind === 'response' && !fail && outFile === undefined && !headOnly) ctx.out(result.res.body);
        if (!quietErrors && result.kind === 'error') ctx.err(`curl: (${result.code}) ${result.message}\n`);
        if (!silent) ctx.err(`Warning: Problem ${why}. Will retry in ${wait} seconds. ${left} retries left.\n`);
        ctx.state.clock += wait * 1000;
        if (!retryDelay) pause = Math.min(pause * 2, RETRY_SLEEP_MAX);
        result = attempt();
      }
      const writeStats = (status: number) => {
        if (writeOut !== undefined) ctx.out(formatWriteOut(writeOut, { status, ip: ip ?? '', url: raw, time: result.kind === 'error' && result.code === 28 ? (timeout ?? 133.012) : 0.012 + latency }));
      };
      if (result.kind === 'error') {
        if (verbose) ctx.err(`* ${result.message}\n* Closing connection\n`);
        if (!quietErrors) ctx.err(`curl: (${result.code}) ${result.message}\n`);
        code = result.code;
        writeStats(0);
        continue;
      }
      const res = result.res;
      if (verbose) {
        let v = `* Connected to ${url.host} (${ip}) port ${url.port}\n> ${headOnly ? 'HEAD' : url.method} ${url.path} HTTP/1.1\n> Host: ${reqHeaders.host ?? url.host + (url.port === 80 || url.port === 443 ? '' : ':' + url.port)}\n> User-Agent: curl/8.5.0\n> Accept: */*\n>\n`;
        v += `< HTTP/1.1 ${res.status} ${STATUS_TEXT[res.status] ?? ''}\n`;
        const hs = { 'Content-Length': String(new TextEncoder().encode(res.body).length), ...(res.headers ?? {}) };
        for (const [k, val] of Object.entries(hs)) v += `< ${k}: ${val}\n`;
        ctx.err(v + '<\n');
      }
      if (headerFile !== undefined) {
        const hs = { 'Content-Length': String(new TextEncoder().encode(res.body).length), ...(res.headers ?? {}) };
        const text = `HTTP/1.1 ${res.status} ${STATUS_TEXT[res.status] ?? ''}\n${Object.entries(hs).map(([k, v]) => `${k}: ${v}\n`).join('')}\n`;
        if (headerFile === '-') ctx.out(text);
        else if (headerFile !== '/dev/null') {
          try {
            ctx.vfs.writeFile(ctx.resolve(headerFile), text);
          } catch (e) {
            if (!quietErrors) ctx.err(`curl: (23) Failed writing headers: ${headerFile}: ${errText(e)}\n`);
            code = 23;
            continue;
          }
        }
      }
      if (fail && res.status >= 400) {
        if (!quietErrors) ctx.err(`curl: (22) The requested URL returned error: ${res.status}\n`);
        code = 22;
        writeStats(res.status);
        continue;
      }
      let headerText = `HTTP/1.1 ${res.status} ${STATUS_TEXT[res.status] ?? ''}\n`;
      const headers = { 'Content-Length': String(new TextEncoder().encode(res.body).length), ...(res.headers ?? {}) };
      for (const [k, v] of Object.entries(headers)) headerText += `${k}: ${v}\n`;
      headerText += '\n';
      // -L: follow the Location header (curl prints only the headers of the hops, with -i / -I).
      const location = Object.entries(res.headers ?? {}).find(([k]) => k.toLowerCase() === 'location')?.[1];
      if (follow && [301, 302, 303, 307, 308].includes(res.status) && location) {
        if (hops >= 50) {
          if (!quietErrors) ctx.err('curl: (47) Maximum (50) redirects followed\n');
          code = 47;
          continue;
        }
        if (headOnly || include) ctx.out(headerText);
        todo.splice(qi + 1, 0, { raw: new URL(String(location), raw.includes('://') ? raw : `http://${raw}`).toString(), hops: hops + 1 });
        continue;
      }
      const output = headOnly ? headerText : (include ? headerText : '') + res.body;
      if (outFile === '/dev/null') {
        /* discarded */
      } else if (outFile !== undefined) {
        try {
          ctx.vfs.writeFile(ctx.resolve(outFile), output);
        } catch (e) {
          if (!quietErrors) ctx.err(`curl: (23) Failed writing body: ${outFile}: ${errText(e)}\n`);
          code = 23;
        }
      } else {
        ctx.out(output);
      }
      if (verbose) ctx.err(`* Connection #0 to host ${url.host} left intact\n`);
      writeStats(res.status);
    }
    return code;
  },
};

function remoteIp(state: Parameters<typeof resolveHost>[0], host: string): string | null {
  if (host === 'localhost' || host === '::1' || host === '[::1]') return '127.0.0.1';
  return state.net ? resolveHost(state, host) : null;
}

/** curl -w: the handful of variables people actually use in health checks. */
function formatWriteOut(fmt: string, v: { status: number; ip: string; url: string; time: number }): string {
  const vars: Record<string, string> = {
    http_code: String(v.status).padStart(3, '0'),
    response_code: String(v.status).padStart(3, '0'),
    remote_ip: v.ip,
    time_total: v.time.toFixed(6),
    time_connect: (v.time / 2).toFixed(6),
    url_effective: v.url,
  };
  return fmt
    .replace(/%\{(\w+)\}/g, (m, k: string) => vars[k] ?? m)
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t');
}
