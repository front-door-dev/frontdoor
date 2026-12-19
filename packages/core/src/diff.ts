import type { DiffOp, JsonValue, StateDiff } from './ir';

type Obj = { [key: string]: JsonValue };
const isObj = (v: JsonValue): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: Obj, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** RFC 6901 segment escaping. */
export const escapePointer = (segment: string) => segment.replace(/~/g, '~0').replace(/\//g, '~1');
const unescapePointer = (segment: string) => segment.replace(/~1/g, '/').replace(/~0/g, '~');

export function deepEqual(a: JsonValue, b: JsonValue): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => deepEqual(v, b[i]!));
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => has(b, k) && deepEqual(a[k]!, b[k]!));
  }
  return false;
}

const SYMBOL = { add: '+', remove: '-', replace: '~' } as const;
const encodeOp = (op: DiffOp) => (op.op === 'remove' ? [SYMBOL.remove, op.path] : [SYMBOL[op.op], op.path, op.value]);

/** Compact wire form: `[["~","/a",1],["-","/b"],["+","/c",[1]]]`. */
export function encodeDiff(diff: StateDiff): string {
  return JSON.stringify(diff.ops.map(encodeOp));
}

/** Rough token estimate (~4 chars/token) used for budgets and benchmarks. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

const cost = (ops: DiffOp[]) => JSON.stringify(ops.map(encodeOp)).length;

function diffAt(a: JsonValue, b: JsonValue, path: string, out: DiffOp[]): void {
  if (deepEqual(a, b)) return;
  const local: DiffOp[] = [];
  if (isObj(a) && isObj(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    for (const k of keys) {
      const p = `${path}/${escapePointer(k)}`;
      if (!has(a, k)) local.push({ op: 'add', path: p, value: b[k]! });
      else if (!has(b, k)) local.push({ op: 'remove', path: p });
      else diffAt(a[k]!, b[k]!, p, local);
    }
  } else if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = a.length - 1; i >= b.length; i--) local.push({ op: 'remove', path: `${path}/${i}` });
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) diffAt(a[i]!, b[i]!, `${path}/${i}`, local);
    for (let i = a.length; i < b.length; i++) local.push({ op: 'add', path: `${path}/${i}`, value: b[i]! });
  } else {
    out.push({ op: 'replace', path, value: b });
    return;
  }
  // Token-minimal: one replace beats many small ops. The root is never collapsed.
  const whole: DiffOp = { op: 'replace', path, value: b };
  if (path !== '' && cost([whole]) <= cost(local)) out.push(whole);
  else out.push(...local);
}

/** Structural diff from `a` to `b` as JSON-Pointer ops, deterministic and size-aware. */
export function diffState(a: JsonValue, b: JsonValue): StateDiff {
  const ops: DiffOp[] = [];
  diffAt(a, b, '', ops);
  return { ops };
}

function setKey(o: Obj, k: string, v: JsonValue) {
  Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
}

/** Apply a diff to a copy of `a`. */
export function applyDiff(a: JsonValue, diff: StateDiff): JsonValue {
  let root: JsonValue = structuredClone(a);
  for (const op of diff.ops) {
    if (op.path === '') {
      if (op.op === 'remove') throw new Error('cannot remove root');
      root = structuredClone(op.value);
      continue;
    }
    const segs = op.path.slice(1).split('/').map(unescapePointer);
    const last = segs.pop()!;
    let parent: JsonValue = root;
    for (const s of segs) parent = Array.isArray(parent) ? parent[Number(s)]! : (parent as Obj)[s]!;
    const value = op.op === 'remove' ? undefined : structuredClone(op.value);
    if (Array.isArray(parent)) {
      const i = last === '-' ? parent.length : Number(last);
      if (op.op === 'add') parent.splice(i, 0, value!);
      else if (op.op === 'remove') parent.splice(i, 1);
      else parent[i] = value!;
    } else if (isObj(parent)) {
      if (op.op === 'remove') delete parent[last];
      else setKey(parent, last, value!);
    } else throw new Error(`invalid path ${op.path}`);
  }
  return root;
}
