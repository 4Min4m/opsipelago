/**
 * Python's way out of the notebook. Pyodide has no sockets; here every way out leads to the simulated network of the
 * notebook's machine (`src/sim/pyhost.ts`), never to the real one. `requests` is the real library: only the place
 * where urllib3 would write to a socket is replaced, so errors, retries, timeouts and sessions are its own.
 */
export const NETWORK = String.raw`
import json as __dq_json, time as __dq_time

__dq_host = None

def __dq_bridge(name, args):
    if __dq_host is None:
        return '{"ms": null}' if name == 'clock' else '{"unsupported": "opsipelago: this notebook has no network and no servers"}'
    return __dq_host(name, __dq_json.dumps(args))

def __dq_use(host):
    global __dq_host
    __dq_host = host

def __dq_patch_time():
    # With a machine behind the notebook its clock counts: a slow answer takes its seconds, sleep() returns at once.
    real_sleep = __dq_time.sleep
    def clock(real):
        def now():
            ms = __dq_json.loads(__dq_bridge('clock', {}))['ms'] if __dq_host is not None else None
            return real() if ms is None else ms / 1000
        now.__name__ = now.__qualname__ = real.__name__
        return now
    def sleep(seconds):
        if __dq_host is None:
            return real_sleep(seconds)
        if seconds < 0:
            raise ValueError('sleep length must be non-negative')
        __dq_bridge('sleep', {'seconds': seconds})
    for name in ('time', 'perf_counter', 'monotonic'):
        setattr(__dq_time, name, clock(getattr(__dq_time, name)))
    __dq_time.sleep = sleep
__dq_patch_time()

def __dq_http(method, url, headers, body, timeout, insecure=False):
    if hasattr(body, 'read'):
        body = body.read()
    if body is not None and not isinstance(body, (str, bytes)):
        body = b''.join(b if isinstance(b, bytes) else b.encode() for b in body)
    if isinstance(body, bytes):
        body = body.decode('utf-8', 'replace')
    r = __dq_json.loads(__dq_bridge('http', {'method': method, 'url': url, 'headers': {str(k).lower(): v.decode() if isinstance(v, bytes) else str(v) for k, v in headers.items()}, 'body': body, 'timeout': timeout, 'insecure': insecure}))
    if 'unsupported' in r:
        raise RuntimeError(r['unsupported'])
    return r

def __dq_drip(r):
    # The pieces of a streamed answer, each at its time.
    for i, p in enumerate(r['pieces']):
        if i:
            __dq_bridge('drip', {'ms': r['gapMs'], 'last': i == len(r['pieces']) - 1})
        yield p.encode()

def __dq_patch_urllib():
    import email.message, http.client, io, socket, urllib.error, urllib.request, urllib.response
    def do_open(self, http_class, req, **kw):
        t = req.timeout if isinstance(req.timeout, (int, float)) else None
        r = __dq_http(req.get_method(), req.full_url, dict(req.header_items()), req.data, t)
        if 'error' in r:
            code = r['error']['code']
            if r['error'].get('read'):
                raise TimeoutError('timed out')
            raise urllib.error.URLError({6: socket.gaierror(-2, 'Name or service not known'), 7: ConnectionRefusedError(111, 'Connection refused'), 28: TimeoutError('timed out')}.get(code) or OSError(r['error']['message']))
        if 'pieces' in r:
            r['body'] = b''.join(__dq_drip(r)).decode()
        h = email.message.Message()
        for k, v in r['headers'].items():
            h[k] = v
        res = urllib.response.addinfourl(io.BytesIO(r['body'].encode()), h, req.full_url, r['status'])
        res.msg = res.reason = http.client.responses.get(r['status'], '')
        return res
    urllib.request.AbstractHTTPHandler.do_open = do_open
    if not hasattr(urllib.request, 'HTTPSHandler'):
        class HTTPSHandler(urllib.request.AbstractHTTPHandler):
            def https_open(self, req):
                return self.do_open(None, req)
            https_request = urllib.request.AbstractHTTPHandler.do_request_
        urllib.request.HTTPSHandler = HTTPSHandler
        urllib.request.install_opener(urllib.request.build_opener(HTTPSHandler))
__dq_patch_urllib()
`;

/** Run once, when the `requests` package has been loaded. */
export const REQUESTS = String.raw`
def __dq_patch_urllib3():
    import http.client, io, socket, urllib3, urllib3.connection, urllib3.connectionpool as pool
    from urllib3 import exceptions as ex
    Plain = pool.HTTPConnection  # imported before urllib3 swapped in its browser classes
    Secure = type('HTTPSConnection', (Plain,), {'__module__': 'urllib3.connection', 'default_port': 443})
    pool.HTTPConnectionPool.ConnectionCls = Plain
    pool.HTTPSConnectionPool.ConnectionCls = Secure
    pool.HTTPSConnectionPool._prepare_conn = lambda self, conn: conn
    # The certificate options of an HTTPS pool are for the simulated network, not for the connection object.
    def new_conn(self):
        self.num_connections += 1
        return Secure(host=self.host, port=self.port, timeout=self.timeout.connect_timeout)
    pool.HTTPSConnectionPool._new_conn = new_conn

    class Original:
        def __init__(self, headers):
            self.msg = http.client.HTTPMessage()
            for k, v in headers.items():
                self.msg[k] = v
        def isclosed(self):
            return True
        def close(self):
            pass

    class Streamed(urllib3.HTTPResponse):
        def stream(self, amt=2**16, decode_content=None):
            yield from self.dq_pieces
        def read(self, amt=None, decode_content=None, cache_content=False):
            return b''.join(self.dq_pieces)

    def make_request(self, conn, method, url, body=None, headers=None, retries=None, timeout=pool._DEFAULT_TIMEOUT, chunked=False, response_conn=None, preload_content=True, decode_content=True, enforce_content_length=True):
        t = self._get_timeout(timeout)
        read = t.read_timeout
        wait = read if isinstance(read, (int, float)) else None
        default = 443 if self.scheme == 'https' else 80
        port = '' if self.port in (None, default) else f':{self.port}'
        insecure = str(getattr(self, 'cert_reqs', '')) in ('CERT_NONE', '0')
        r = __dq_http(method, url if '://' in url else f'{self.scheme}://{self.host}{port}{url}', dict(headers or {}), body, wait, insecure)
        if 'error' in r:
            code, text = r['error']['code'], r['error']['message']
            if r['error'].get('read'):
                raise ex.ReadTimeoutError(self, url, f'Read timed out. (read timeout={read})')
            if code == 6:
                raise ex.NameResolutionError(self.host, conn, socket.gaierror(-2, 'Name or service not known'))
            if code == 28:
                raise ex.ConnectTimeoutError(conn, f'Connection to {self.host} timed out. (connect timeout={t.connect_timeout})')
            if code in (35, 51, 60):
                raise ex.SSLError(f'[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed: {text}')
            if code == 52:
                raise ex.ProtocolError('Connection aborted.', http.client.RemoteDisconnected('Remote end closed connection without response'))
            raise ex.NewConnectionError(conn, 'Failed to establish a new connection: [Errno 111] Connection refused')
        kind = urllib3.HTTPResponse
        if 'pieces' in r:
            kind = Streamed
        res = kind(body=io.BytesIO(r['body'].encode()), headers=r['headers'], status=r['status'], reason=http.client.responses.get(r['status']), version=11, preload_content=preload_content, decode_content=False, original_response=Original(r['headers']), request_method=method, request_url=url, retries=retries)
        if 'pieces' in r:
            res.dq_pieces = __dq_drip(r)
        return res
    pool.HTTPConnectionPool._make_request = make_request
__dq_patch_urllib3()
`;
