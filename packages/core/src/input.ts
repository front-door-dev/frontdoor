import type { JsonSchema, ObjectJsonSchema } from './ir';

type S = {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, S>;
  required?: string[];
  additionalProperties?: boolean | S;
  items?: S;
  anyOf?: S[];
  oneOf?: S[];
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  multipleOf?: number;
  minItems?: number;
  maxItems?: number;
};

const FORMATS: Record<string, RegExp> = {
  email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  uri: /^[a-z][a-z0-9+.-]*:\S+$/i,
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  date: /^\d{4}-\d{2}-\d{2}$/,
};

function typeOk(type: string, v: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof v === 'string';
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'integer':
      return typeof v === 'number' && Number.isInteger(v);
    case 'boolean':
      return typeof v === 'boolean';
    case 'array':
      return Array.isArray(v);
    case 'object':
      return typeof v === 'object' && v !== null && !Array.isArray(v);
    case 'null':
      return v === null;
    default:
      return true;
  }
}

function check(s: S, v: unknown, path: string, out: string[]): void {
  const at = path || '(input)';
  const fail = (msg: string) => out.push(`${at}: ${msg}`);
  const alts = s.anyOf ?? s.oneOf;
  if (alts) {
    if (!alts.some((alt) => (check(alt, v, path, []), validate(alt, v)))) fail('does not match any allowed schema');
    return;
  }
  if (s.type) {
    const types = Array.isArray(s.type) ? s.type : [s.type];
    if (!types.some((t) => typeOk(t, v))) {
      const t = types[0];
      return void fail(t === 'integer' && typeof v === 'number' ? 'must be an integer' : t === 'object' ? 'must be an object' : `must be ${types.join(' or ')}`);
    }
  }
  if (s.const !== undefined && v !== s.const) fail(`must be ${JSON.stringify(s.const)}`);
  if (s.enum && !s.enum.includes(v)) fail(`must be one of ${s.enum.map((e) => JSON.stringify(e)).join(', ')}`);
  if (typeof v === 'string') {
    if (s.minLength !== undefined && v.length < s.minLength) fail(`must be at least ${s.minLength} characters`);
    if (s.maxLength !== undefined && v.length > s.maxLength) fail(`must be at most ${s.maxLength} characters`);
    if (s.pattern !== undefined && !new RegExp(s.pattern, 'u').test(v)) fail(`must match ${s.pattern}`);
    if (s.format && FORMATS[s.format] && !FORMATS[s.format]!.test(v)) fail(`must be a valid ${s.format}`);
  }
  if (typeof v === 'number') {
    if (s.minimum !== undefined && v < s.minimum) fail(`must be ≥ ${s.minimum}`);
    if (s.maximum !== undefined && v > s.maximum) fail(`must be ≤ ${s.maximum}`);
    if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) fail(`must be > ${s.exclusiveMinimum}`);
    if (s.exclusiveMaximum !== undefined && v >= s.exclusiveMaximum) fail(`must be < ${s.exclusiveMaximum}`);
    if (s.multipleOf !== undefined && Math.abs(v / s.multipleOf - Math.round(v / s.multipleOf)) > 1e-9) fail(`must be a multiple of ${s.multipleOf}`);
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) fail(`must have at least ${s.minItems} item(s)`);
    if (s.maxItems !== undefined && v.length > s.maxItems) fail(`must have at most ${s.maxItems} item(s)`);
    if (s.items) v.forEach((item, i) => check(s.items!, item, `${path ? path + '/' : ''}${i}`, out));
  }
  if (typeOk('object', v) && (s.properties || s.required)) {
    const obj = v as Record<string, unknown>;
    for (const r of s.required ?? []) if (obj[r] === undefined) out.push(`${path ? path + '/' : ''}${r}: required`);
    for (const [k, val] of Object.entries(obj)) {
      const sub = s.properties?.[k];
      const p = `${path ? path + '/' : ''}${k}`;
      if (sub) {
        if (val !== undefined) check(sub, val, p, out);
      } else if (s.additionalProperties === false) out.push(`${p}: unknown property`);
    }
    // unknown-property errors last for readability
    out.sort((a, b) => Number(a.endsWith('unknown property')) - Number(b.endsWith('unknown property')));
  }
}

function validate(s: S, v: unknown): boolean {
  const out: string[] = [];
  check(s, v, '', out);
  return out.length === 0;
}

/**
 * Validate tool input against an action's JSON Schema (the subset Frontdoor
 * emits). Returns human/agent-readable problems; empty means valid.
 */
export function validateInput(schema: ObjectJsonSchema | JsonSchema, input: unknown): string[] {
  const out: string[] = [];
  const s = schema as S;
  if (!typeOk('object', input)) return ['(input): must be an object'];
  check(s, input, '', out);
  return out;
}
