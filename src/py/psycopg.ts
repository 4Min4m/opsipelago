/**
 * `import psycopg` in a notebook: a small part of psycopg 3, written for Opsipelago with the names, rules and
 * messages of the real driver (which needs a C library that has no build for the browser). Connections go to the
 * simulated PostgreSQL servers through the bridge (`src/sim/pg/client.ts`).
 */
const INIT = String.raw`
"""A small part of psycopg 3 for the notebooks of Opsipelago: synchronous connections, cursors, transactions."""
import os as _os, re as _re, datetime as _dt
from collections import namedtuple as _nt
from decimal import Decimal as _Decimal
from . import errors
from .errors import (Warning, Error, InterfaceError, DatabaseError, DataError, OperationalError, IntegrityError,
                     InternalError, ProgrammingError, NotSupportedError)
from .rows import tuple_row
from .errors import _call

__version__ = "3.2.3"
apilevel, threadsafety, paramstyle = "2.0", 2, "pyformat"
Column = _nt("Column", "name type_code")

def _quote(text):
    return "'" + str(text).replace("'", "''") + "'"

def _literal(v, mark):
    if v is None:
        return "NULL"
    if isinstance(v, bool):
        return "true" if v else "false"
    if type(v).__module__ == "numpy" and hasattr(v, "item") and getattr(v, "ndim", 1) == 0:
        v = v.item()
    if isinstance(v, (int, float, _Decimal)):
        if v != v or v in (float("inf"), float("-inf")):
            return _quote(v) + "::double precision"
        return " " + format(v, "f") if isinstance(v, float) and "e" in repr(v) else " " + str(v)
    if isinstance(v, str):
        if "\x00" in v:
            raise DataError("PostgreSQL text fields cannot contain NUL (0x00) bytes")
        return _quote(v)
    if isinstance(v, (_dt.datetime, _dt.date)):
        return _quote(v.isoformat(sep=" ") if isinstance(v, _dt.datetime) else v.isoformat())
    if isinstance(v, (list, tuple)) and not isinstance(v, str):
        if isinstance(v, tuple):
            raise NotSupportedError("opsipelago: a tuple as a parameter (a composite value) is not simulated; use = ANY(%s) or one %s per value")
        items = [x.item() if type(x).__module__ == "numpy" and hasattr(x, "item") else x for x in v]
        if items and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in items):
            kind = "double precision" if any(isinstance(x, float) for x in items) else "integer"
            return _quote("{" + ",".join(repr(x) for x in items) + "}") + "::" + kind + "[]"
        raise NotSupportedError("opsipelago: lists of numbers are the only lists simulated as parameters")
    raise ProgrammingError(f"cannot adapt type '{type(v).__name__}' using placeholder '{mark}' (format: AUTO)")

_MARK = _re.compile(r"%(?:%|\(([^)]*)\)(.)|(.)|$)", _re.S)

def _bind(query, params):
    if params is None:
        return query
    if isinstance(params, str) or not hasattr(params, "__len__"):
        raise TypeError(f"query parameters should be a sequence or a mapping, got {type(params).__name__}")
    named = hasattr(params, "keys")
    used = 0
    def one(m):
        nonlocal used
        if m.group(0) == "%%":
            return "%"
        kind = m.group(2) or m.group(3)
        if kind is None:
            raise ProgrammingError("incomplete placeholder: '%'; if you want to use '%' as an operator you can double it up, i.e. use '%%'")
        if kind not in "sbt":
            raise ProgrammingError(f"only '%s', '%b', '%t' are allowed as placeholders, got '{m.group(0)}'")
        if m.group(1) is not None:
            if not named:
                raise TypeError("named placeholders require a mapping of parameters")
            if m.group(1) not in params:
                raise ProgrammingError(f"query parameter missing: {m.group(1)}")
            return _literal(params[m.group(1)], m.group(0))
        if named:
            raise TypeError("positional placeholders (%s) require a sequence of parameters")
        used += 1
        return _literal(params[used - 1], m.group(0)) if used <= len(params) else "NULL"
    out = _MARK.sub(one, query)
    if not named and used != len(params):
        raise ProgrammingError(f"the query has {used} placeholders but {len(params)} parameters were passed")
    return out

def _value(v, kind):
    if v is None:
        return None
    if kind == "numeric":
        return _Decimal(v)
    if kind == "double":
        return float(v)
    if kind == "timestamp" and isinstance(v, str):
        try:
            return _dt.datetime.fromisoformat(v)
        except ValueError:
            return v
    return v

class Cursor:
    def __init__(self, connection, row_factory=None):
        self.connection, self.row_factory = connection, row_factory or connection.row_factory
        self.closed, self.rownumber, self.arraysize = False, None, 1
        self._clear()

    def _clear(self):
        self.description, self.rowcount, self.statusmessage, self._rows, self.rownumber = None, -1, None, None, None

    def execute(self, query, params=None, *, prepare=None, binary=None):
        if self.closed:
            raise InterfaceError("the cursor is closed")
        if not isinstance(query, (str, bytes)):
            raise TypeError(f"the query should be a string, bytes, or Composable, got {type(query).__name__}")
        text = _bind(query.decode() if isinstance(query, bytes) else query, params)
        self._clear()
        r = self.connection._run(text)
        self.statusmessage = r["tag"] or None
        n = _re.search(r"(\d+)$", r["tag"])
        self.rowcount = int(n.group(1)) if n else -1
        if "columns" in r:
            self.description = [Column(n, t) for n, t in zip(r["columns"], r["types"])]
            self._rows = [tuple(_value(v, t) for v, t in zip(row, r["types"])) for row in r["rows"]]
            self._make = self.row_factory(self)
            self.rowcount, self.rownumber = len(self._rows), 0
        return self

    def executemany(self, query, params_seq, *, returning=False):
        total = 0
        for p in params_seq:
            self.execute(query, p)
            total += max(self.rowcount, 0)
        self._rows = self.description = None
        self.rowcount = total

    def _need(self):
        if self.closed:
            raise InterfaceError("the cursor is closed")
        if self._rows is None:
            raise ProgrammingError("the last operation didn't produce records (command status: %s)" % self.statusmessage if self.statusmessage else "no result available")

    def fetchone(self):
        self._need()
        if self.rownumber >= len(self._rows):
            return None
        self.rownumber += 1
        return self._make(self._rows[self.rownumber - 1])

    def fetchmany(self, size=0):
        self._need()
        part = self._rows[self.rownumber:self.rownumber + (size or self.arraysize)]
        self.rownumber += len(part)
        return [self._make(r) for r in part]

    def fetchall(self):
        self._need()
        part, self.rownumber = self._rows[self.rownumber:], len(self._rows)
        return [self._make(r) for r in part]

    def __iter__(self):
        self._need()
        while (row := self.fetchone()) is not None:
            yield row

    def copy(self, *a, **k):
        raise NotSupportedError("opsipelago: COPY through psycopg is not simulated; use executemany()")

    def close(self):
        self.closed = True

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

class _Transaction:
    def __init__(self, conn):
        self.conn = conn

    def __enter__(self):
        if self.conn._status != "IDLE":
            raise NotSupportedError("opsipelago: a nested transaction() needs savepoints, which are not simulated")
        self.conn._send("BEGIN")
        return self

    def __exit__(self, kind, *exc):
        if not self.conn.closed:
            self.conn._send("ROLLBACK" if kind else "COMMIT")

class _Info:
    def __init__(self, r, host, port):
        self.user, self.dbname, self.backend_pid, self.host, self.port = r["user"], r["dbname"], r["pid"], host, port

class Connection:
    def __init__(self, r, autocommit, row_factory, host, port):
        self._id, self._autocommit, self.row_factory, self.closed, self._status = r["id"], autocommit, row_factory or tuple_row, False, "IDLE"
        self.info, self._notice = _Info(r, host, port), []

    @classmethod
    def connect(cls, conninfo="", *, autocommit=False, row_factory=None, **kw):
        return connect(conninfo, autocommit=autocommit, row_factory=row_factory, **kw)

    def _send(self, text):
        if self.closed:
            raise OperationalError("the connection is closed")
        r = _call("pg.run", id=self._id, sql=text)
        self._status = r.get("status", "IDLE")
        for n in r.get("notices", []):
            for f in self._notice:
                f(n)
        if "error" in r:
            if r["error"].get("lost"):
                self.closed = True
            raise errors._make(r["error"])
        return r

    def _run(self, text):
        if not self._autocommit and self._status == "IDLE" and not self.closed:
            self._send("BEGIN")
        return self._send(text)

    @property
    def autocommit(self):
        return self._autocommit

    @autocommit.setter
    def autocommit(self, value):
        if self._status != "IDLE":
            raise ProgrammingError(f"can't change 'autocommit' now: connection in transaction status {self._status}")
        self._autocommit = bool(value)

    def cursor(self, *, row_factory=None, name=None, binary=False):
        if self.closed:
            raise OperationalError("the connection is closed")
        return Cursor(self, row_factory)

    def execute(self, query, params=None, **kw):
        return self.cursor().execute(query, params)

    def commit(self):
        if self.closed:
            raise OperationalError("the connection is closed")
        if self._status != "IDLE":
            self._send("COMMIT")

    def rollback(self):
        if self.closed:
            raise OperationalError("the connection is closed")
        if self._status != "IDLE":
            self._send("ROLLBACK")

    def transaction(self, *a, **k):
        return _Transaction(self)

    def add_notice_handler(self, f):
        self._notice.append(f)

    def close(self):
        if not self.closed:
            self.closed = True
            _call("pg.close", id=self._id)

    def __enter__(self):
        return self

    def __exit__(self, kind, *exc):
        if self.closed:
            return
        try:
            self.rollback() if kind else self.commit()
        finally:
            self.close()

_KEYS = ("host", "port", "dbname", "user", "password", "application_name", "connect_timeout", "sslmode", "options")

def _parse(conninfo):
    if conninfo.startswith(("postgresql://", "postgres://")):
        from urllib.parse import urlsplit, unquote, parse_qsl
        u = urlsplit(conninfo)
        out = {"host": u.hostname, "port": u.port, "user": u.username and unquote(u.username), "password": u.password and unquote(u.password), "dbname": unquote(u.path.lstrip("/"))}
        out.update(parse_qsl(u.query))
        return {k: v for k, v in out.items() if v}
    out, rest = {}, conninfo.strip()
    while rest:
        m = _re.match(r"(\w+)\s*=\s*(?:'((?:[^'\\]|\\.)*)'|(\S*))\s*", rest)
        if not m:
            word = _re.match(r"[^\s=]*", rest).group(0)
            raise ProgrammingError(f'missing "=" after "{word}" in connection info string')
        out[m.group(1)] = _re.sub(r"\\(.)", r"\1", m.group(2)) if m.group(2) is not None else m.group(3)
        rest = rest[m.end():]
    return out

def connect(conninfo="", *, autocommit=False, row_factory=None, prepare_threshold=5, cursor_factory=None, **kw):
    p = {**_parse(conninfo), **{k: v for k, v in kw.items() if v is not None}}
    for k in p:
        if k not in _KEYS:
            raise ProgrammingError(f'invalid connection option "{k}"')
    for k, env in (("host", "PGHOST"), ("port", "PGPORT"), ("dbname", "PGDATABASE"), ("user", "PGUSER"), ("password", "PGPASSWORD")):
        if not p.get(k) and _os.environ.get(env):
            p[k] = _os.environ[env]
    r = _call("pg.connect", **{k: p.get(k) for k in ("host", "port", "dbname", "user", "password", "application_name")})
    if "error" in r:
        raise OperationalError("connection failed: " + r["error"]["message"])
    return Connection(r, autocommit, row_factory, p.get("host"), int(p.get("port") or 5432))

def __getattr__(name):
    if name in ("AsyncConnection", "AsyncCursor", "ClientCursor", "ServerCursor", "RawCursor", "sql", "types", "Pipeline"):
        raise NotSupportedError(f"opsipelago: psycopg.{name} is not simulated")
    raise AttributeError(f"module 'psycopg' has no attribute '{name}'")
`;

const ERRORS = String.raw`
import json as _json, sys as _sys

class Warning(Exception): pass

class Diagnostic:
    def __init__(self, e):
        self.severity, self.sqlstate = "ERROR", e.get("sqlstate")
        self.message_primary, self.message_detail, self.message_hint = e.get("message"), e.get("detail"), e.get("hint")

class Error(Exception):
    sqlstate = None
    def __init__(self, *args):
        super().__init__(*args)
        self.diag = Diagnostic({})

class InterfaceError(Error): pass
class DatabaseError(Error): pass
class DataError(DatabaseError): pass
class OperationalError(DatabaseError): pass
class IntegrityError(DatabaseError): pass
class InternalError(DatabaseError): pass
class ProgrammingError(DatabaseError): pass
class NotSupportedError(DatabaseError): pass
for _c in (Warning, Error, InterfaceError, DatabaseError, DataError, OperationalError, IntegrityError, InternalError, ProgrammingError, NotSupportedError):
    _c.__module__ = "psycopg"

_BY_STATE = {}
for _state, _name, _base in (
    ("42P01", "UndefinedTable", ProgrammingError), ("42703", "UndefinedColumn", ProgrammingError), ("42601", "SyntaxError", ProgrammingError),
    ("42883", "UndefinedFunction", ProgrammingError), ("42704", "UndefinedObject", ProgrammingError), ("42P07", "DuplicateTable", ProgrammingError),
    ("42710", "DuplicateObject", ProgrammingError), ("42501", "InsufficientPrivilege", ProgrammingError), ("42702", "AmbiguousColumn", ProgrammingError),
    ("42803", "GroupingError", ProgrammingError), ("23505", "UniqueViolation", IntegrityError), ("23502", "NotNullViolation", IntegrityError),
    ("23503", "ForeignKeyViolation", IntegrityError), ("22P02", "InvalidTextRepresentation", DataError), ("22000", "DataException", DataError),
    ("22001", "StringDataRightTruncation", DataError), ("22012", "DivisionByZero", DataError), ("22023", "InvalidParameterValue", DataError),
    ("57014", "QueryCanceled", OperationalError), ("55P03", "LockNotAvailable", OperationalError), ("25P02", "InFailedSqlTransaction", InternalError),
    ("25001", "ActiveSqlTransaction", InternalError), ("25006", "ReadOnlySqlTransaction", InternalError), ("0A000", "FeatureNotSupported", NotSupportedError),
):
    _BY_STATE[_state] = globals()[_name] = type(_name, (_base,), {"sqlstate": _state, "__module__": "psycopg.errors"})

def lookup(sqlstate):
    return _BY_STATE[sqlstate]

def _make(e):
    text = e["message"]
    if e.get("detail"):
        text += "\nDETAIL:  " + e["detail"]
    if e.get("hint"):
        text += "\nHINT:  " + e["hint"]
    x = _BY_STATE.get(e.get("sqlstate"), OperationalError if e.get("lost") else InternalError if e.get("sqlstate") else DatabaseError)(text)
    x.diag = Diagnostic(e)
    return x

def _call(name, **args):
    r = _json.loads(_sys.modules["__main__"].__dq_bridge(name, args))
    if "unsupported" in r:
        raise NotSupportedError(r["unsupported"])
    return r
`;

const ROWS = String.raw`
from collections import namedtuple as _nt

def _names(cur):
    return [c.name for c in cur.description or []]

def tuple_row(cur):
    return tuple

def dict_row(cur):
    names = _names(cur)
    return lambda values: dict(zip(names, values))

def namedtuple_row(cur):
    return _nt("Row", _names(cur), rename=True)._make

def scalar_row(cur):
    return lambda values: values[0]

def class_row(cls):
    def factory(cur):
        names = _names(cur)
        return lambda values: cls(**dict(zip(names, values)))
    return factory
`;

/** Files of the package, below a folder on Python's import path. */
export const PSYCOPG: Record<string, string> = { 'psycopg/__init__.py': INIT, 'psycopg/errors.py': ERRORS, 'psycopg/rows.py': ROWS };
