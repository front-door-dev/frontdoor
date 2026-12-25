import type * as t from '@babel/types';
import type { JsonValue } from '@front-door/core';
import { unwrapExpression, type Project } from './project';

/** An expression and the module it is written in. */
export interface NodeRef {
  file: string;
  node: t.Node;
}

/** Name of an object key or a non-computed (or string-literal) member; undefined when it is computed. */
function staticKey(n: t.Node, computed: boolean): string | undefined {
  if (n.type === 'StringLiteral') return n.value;
  if (n.type === 'NumericLiteral') return String(n.value);
  return n.type === 'Identifier' && !computed ? n.name : undefined;
}

/** The value of `key` in an object literal or enum. The last definition wins, looking through spreads. */
function memberNode(project: Project, ref: NodeRef, key: string, depth: number): NodeRef | undefined {
  if (ref.node.type === 'TSEnumDeclaration') {
    const m = ref.node.members.find((x) => staticKey(x.id, false) === key);
    return m?.initializer ? { file: ref.file, node: m.initializer } : undefined;
  }
  if (ref.node.type !== 'ObjectExpression') return undefined;
  for (const p of [...ref.node.properties].reverse()) {
    if (p.type === 'SpreadElement') {
      const inner = resolveNode(project, ref.file, p.argument, depth + 1);
      if (inner?.node.type !== 'ObjectExpression') return undefined;
      const hit = memberNode(project, inner, key, depth + 1);
      if (hit) return hit;
      continue;
    }
    const k = staticKey(p.key, p.computed);
    if (k === undefined) return undefined;
    if (k === key) return { file: ref.file, node: p.type === 'ObjectProperty' ? p.value : p };
  }
  return undefined;
}

/**
 * Follow module-level names and member access (`paths.app.orders.path`) to the expression
 * they stand for, across files. Undefined when any step is not statically known.
 */
export function resolveNode(project: Project, file: string, node: t.Node, depth = 0): NodeRef | undefined {
  if (depth > 12) return undefined;
  const n = unwrapExpression(node);
  if (n.type === 'Identifier') {
    const sym = project.resolveBinding(file, n.name);
    return sym?.node && sym.node !== n ? resolveNode(project, sym.file, sym.node, depth + 1) : undefined;
  }
  if (n.type === 'MemberExpression') {
    const key = staticKey(n.property, n.computed);
    if (key === undefined) return undefined;
    const ns = n.object.type === 'Identifier' ? project.resolveMember(file, n.object.name, key) : undefined;
    if (ns) return ns.node ? resolveNode(project, ns.file, ns.node, depth + 1) : undefined;
    const obj = resolveNode(project, file, n.object, depth + 1);
    const hit = obj && memberNode(project, obj, key, depth + 1);
    return hit && resolveNode(project, hit.file, hit.node, depth + 1);
  }
  if (
    n.type === 'CallExpression' &&
    n.callee.type === 'MemberExpression' &&
    n.callee.object.type === 'Identifier' &&
    n.callee.object.name === 'Object' &&
    staticKey(n.callee.property, n.callee.computed) === 'freeze' &&
    n.arguments[0]
  )
    return resolveNode(project, file, n.arguments[0], depth + 1);
  return { file, node: n };
}

/** Evaluate a literal-ish expression (strings, numbers, arrays, objects, consts) to JSON. */
export function literal(project: Project, file: string, node: t.Node | undefined, depth = 0): JsonValue | undefined {
  if (!node || depth > 8) return undefined;
  const n = unwrapExpression(node);
  switch (n.type) {
    case 'StringLiteral':
    case 'NumericLiteral':
    case 'BooleanLiteral':
      return n.value;
    case 'NullLiteral':
      return null;
    case 'TemplateLiteral': {
      let text = n.quasis[0]!.value.cooked ?? '';
      for (const [i, e] of n.expressions.entries()) {
        const v = literal(project, file, e, depth + 1);
        if (typeof v !== 'string' && typeof v !== 'number') return undefined;
        text += `${v}${n.quasis[i + 1]!.value.cooked ?? ''}`;
      }
      return text;
    }
    case 'UnaryExpression':
      if (n.operator === '-') {
        const v = literal(project, file, n.argument, depth + 1);
        return typeof v === 'number' ? -v : undefined;
      }
      return undefined;
    case 'ArrayExpression': {
      const out: JsonValue[] = [];
      for (const e of n.elements) {
        const v = e && e.type !== 'SpreadElement' ? literal(project, file, e, depth + 1) : undefined;
        if (v === undefined) return undefined;
        out.push(v);
      }
      return out;
    }
    case 'ObjectExpression': {
      const out: Record<string, JsonValue> = {};
      for (const p of n.properties) {
        if (p.type !== 'ObjectProperty' || p.computed) return undefined;
        const k = p.key.type === 'Identifier' ? p.key.name : p.key.type === 'StringLiteral' ? p.key.value : undefined;
        const v = literal(project, file, p.value, depth + 1);
        if (k === undefined || v === undefined) return undefined;
        out[k] = v;
      }
      return out;
    }
    case 'Identifier': {
      const sym = project.resolveBinding(file, n.name);
      return sym?.node ? literal(project, sym.file, sym.node, depth + 1) : undefined;
    }
    case 'MemberExpression':
    case 'CallExpression': {
      const ref = resolveNode(project, file, n);
      return ref && ref.node !== n ? literal(project, ref.file, ref.node, depth + 1) : undefined;
    }
    default:
      return undefined;
  }
}
