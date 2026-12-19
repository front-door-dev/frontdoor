import type * as t from '@babel/types';
import type { JsonValue } from '@front-door/core';
import { unwrapExpression, type Project } from './project';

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
    case 'TemplateLiteral':
      return n.expressions.length === 0 ? (n.quasis[0]!.value.cooked ?? undefined) : undefined;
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
    default:
      return undefined;
  }
}
