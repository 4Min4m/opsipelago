/** Structured output: the reply's fields in the shape a JSON schema asks for (the subset lessons use). */

export interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
}

const TYPES = ['object', 'array', 'string', 'integer', 'number', 'boolean', 'null'];

/** What is wrong with the schema itself, if anything. */
export function schemaProblem(s: unknown): string | null {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return 'the schema must be an object';
  const { type, properties, items } = s as JsonSchema;
  const bad = (Array.isArray(type) ? type : type === undefined ? [] : [type]).find((t) => !TYPES.includes(t));
  if (bad !== undefined) return `Unsupported type: ${JSON.stringify(bad)}`;
  for (const p of Object.values(properties ?? {})) {
    const e = schemaProblem(p);
    if (e) return e;
  }
  return items ? schemaProblem(items) : null;
}

/** The value in the shape of the schema; undefined when the script has nothing that fits. */
export function shape(value: unknown, s: JsonSchema): unknown {
  if (s.enum) return s.enum.find((e) => e === value || String(e).toLowerCase() === String(value).toLowerCase());
  const types = Array.isArray(s.type) ? s.type : s.type ? [s.type] : s.properties ? ['object'] : [];
  for (const t of types.length ? types : ['any']) {
    if (t === 'any') return value;
    if (t === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
      const v = value as Record<string, unknown>;
      if (!s.properties) return v;
      const out: Record<string, unknown> = {};
      let missing = false;
      for (const [k, sub] of Object.entries(s.properties)) {
        const got = k in v ? shape(v[k], sub) : undefined;
        if (got !== undefined) out[k] = got;
        else if (s.required?.includes(k)) missing = true;
      }
      if (!missing) return out;
    }
    if (t === 'array' && Array.isArray(value)) return s.items ? value.map((x) => shape(x, s.items!)).filter((x) => x !== undefined) : value;
    if (t === 'null' && value === null) return null;
    if (value === null || typeof value === 'object') continue;
    if (t === 'string') return String(value);
    if (t === 'boolean' && typeof value === 'boolean') return value;
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
    if (t === 'number' && Number.isFinite(n)) return n;
    if (t === 'integer' && Number.isInteger(n)) return n;
  }
  return undefined;
}

/** JSON as a model writes it: a space after each colon and comma. */
export function modelJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(modelJson).join(', ')}]`;
  if (v && typeof v === 'object') return `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${modelJson(x)}`).join(', ')}}`;
  return JSON.stringify(v ?? null);
}
