import type * as t from '@babel/types';
import type { JsonSchema } from '@front-door/core';
import { unwrapExpression, type Project } from '../ast/project';
import { literal } from '../ast/literal';

export interface StaticSchemaResult {
  schema: JsonSchema;
  warnings: string[];
}

interface Compiled {
  schema: JsonSchema;
  optional: boolean;
}

type S = Record<string, unknown>;

const NOOP_MODIFIERS = new Set([
  'trim', 'toLowerCase', 'toUpperCase', 'refine', 'superRefine', 'check', 'transform', 'catch', 'brand',
  'readonly', 'pipe', 'overwrite', 'normalize', 'startsWith', 'endsWith', 'includes', 'strict', 'strip', 'passthrough', 'loose',
]);
const FORMATS: Record<string, string> = { email: 'email', url: 'uri', uuid: 'uuid', guid: 'uuid', datetime: 'date-time', date: 'date', time: 'time', ipv4: 'ipv4', ipv6: 'ipv6' };

function typeOf(s: S): string | undefined {
  return typeof s.type === 'string' ? s.type : undefined;
}

class StaticCompiler {
  warnings: string[] = [];
  constructor(private project: Project) {}

  private warn(path: string, what: string) {
    this.warnings.push(`${path || '(root)'}: could not statically compile ${what}; using an unconstrained schema`);
  }

  /** Is `node` the zod namespace (`z`, `zod`, or an import from 'zod')? */
  private isZ(file: string, node: t.Node): boolean {
    if (node.type === 'MemberExpression' && node.property.type === 'Identifier' && node.property.name === 'coerce') return this.isZ(file, node.object);
    if (node.type !== 'Identifier') return false;
    const sym = this.project.resolveBinding(file, node.name);
    if (sym?.external !== undefined) return /^zod(\/|$)/.test(sym.external);
    return !sym && (node.name === 'z' || node.name === 'zod');
  }

  compile(file: string, node: t.Node, path: string, depth = 0): Compiled {
    const n = unwrapExpression(node);
    if (depth > 30) return { schema: {}, optional: false };
    if (n.type === 'Identifier') {
      const sym = this.project.resolveBinding(file, n.name);
      if (sym?.node && sym.node !== n) return this.compile(sym.file, sym.node, path, depth + 1);
      this.warn(path, `\`${n.name}\``);
      return { schema: {}, optional: false };
    }
    if (n.type !== 'CallExpression' || n.callee.type !== 'MemberExpression' || n.callee.property.type !== 'Identifier') {
      this.warn(path, `a ${n.type}`);
      return { schema: {}, optional: false };
    }
    const method = n.callee.property.name;
    const obj = n.callee.object;
    const args = n.arguments as t.Node[];
    if (this.isZ(file, obj)) return this.base(file, method, args, path, depth);
    const inner = this.compile(file, obj, path, depth + 1);
    return this.modify(file, inner, method, args, path, depth);
  }

  private base(file: string, method: string, args: t.Node[], path: string, depth: number): Compiled {
    const req = (schema: JsonSchema): Compiled => ({ schema, optional: false });
    switch (method) {
      case 'string':
        return req({ type: 'string' });
      case 'number':
        return req({ type: 'number' });
      case 'int':
      case 'int32':
      case 'bigint':
        return req({ type: 'integer' });
      case 'boolean':
        return req({ type: 'boolean' });
      case 'date':
        return req({ type: 'string', format: 'date-time' });
      case 'null':
        return req({ type: 'null' });
      case 'any':
      case 'unknown':
        return req({});
      case 'literal': {
        const v = literal(this.project, file, args[0]);
        if (v === undefined) break;
        return req(Array.isArray(v) ? { enum: v } : { const: v });
      }
      case 'enum':
      case 'nativeEnum': {
        const v = literal(this.project, file, args[0]);
        const values = Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : undefined;
        if (!values) break;
        const allStrings = values.every((x) => typeof x === 'string');
        return req({ ...(allStrings ? { type: 'string' } : {}), enum: values });
      }
      case 'object':
      case 'strictObject':
      case 'looseObject':
        return req(this.object(file, args[0], path, depth, method !== 'looseObject'));
      case 'array':
        return req({ type: 'array', items: args[0] ? this.compile(file, args[0], `${path}[]`, depth + 1).schema : {} });
      case 'union':
      case 'discriminatedUnion': {
        const list = unwrapExpression(args[method === 'union' ? 0 : 1] ?? ({ type: 'NullLiteral' } as t.Node));
        if (list.type !== 'ArrayExpression') break;
        return req({ anyOf: list.elements.flatMap((e) => (e && e.type !== 'SpreadElement' ? [this.compile(file, e, path, depth + 1).schema] : [])) });
      }
      case 'optional':
        return args[0] ? { schema: this.compile(file, args[0], path, depth + 1).schema, optional: true } : req({});
      case 'nullable':
        return args[0] ? req({ anyOf: [this.compile(file, args[0], path, depth + 1).schema, { type: 'null' }] }) : req({});
      default:
        if (FORMATS[method]) return req({ type: 'string', format: FORMATS[method] });
    }
    this.warn(path, `z.${method}()`);
    return req({});
  }

  private object(file: string, shapeNode: t.Node | undefined, path: string, depth: number, closed: boolean): JsonSchema {
    let shape = shapeNode ? unwrapExpression(shapeNode) : undefined;
    if (shape?.type === 'Identifier') {
      const sym = this.project.resolveBinding(file, shape.name);
      if (sym?.node) {
        file = sym.file;
        shape = unwrapExpression(sym.node);
      }
    }
    if (shape?.type !== 'ObjectExpression') {
      this.warn(path, 'an object shape');
      return { type: 'object' };
    }
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const p of shape.properties) {
      if (p.type !== 'ObjectProperty' || p.computed) {
        this.warn(path, 'a spread or computed key');
        continue;
      }
      const key = p.key.type === 'Identifier' ? p.key.name : p.key.type === 'StringLiteral' ? p.key.value : undefined;
      if (!key) continue;
      const c = this.compile(file, p.value, path ? `${path}.${key}` : key, depth + 1);
      properties[key] = c.schema;
      if (!c.optional) required.push(key);
    }
    return { type: 'object', properties, ...(required.length ? { required } : {}), ...(closed ? { additionalProperties: false } : {}) };
  }

  private modify(file: string, c: Compiled, method: string, args: t.Node[], path: string, depth: number): Compiled {
    const s = { ...(c.schema as S) };
    const num = () => {
      const v = literal(this.project, file, args[0]);
      return typeof v === 'number' ? v : undefined;
    };
    const ty = typeOf(s);
    const bound = (str: string, numKey: string, arr: string) => {
      const v = num();
      if (v === undefined) return;
      s[ty === 'string' ? str : ty === 'array' ? arr : numKey] = v;
    };
    switch (method) {
      case 'optional':
        return { schema: s as JsonSchema, optional: true };
      case 'nullable':
        return { schema: { anyOf: [s, { type: 'null' }] } as JsonSchema, optional: c.optional };
      case 'nullish':
        return { schema: { anyOf: [s, { type: 'null' }] } as JsonSchema, optional: true };
      case 'default':
      case 'prefault': {
        const v = literal(this.project, file, args[0]);
        if (v !== undefined) s.default = v;
        return { schema: s as JsonSchema, optional: true };
      }
      case 'describe': {
        const v = literal(this.project, file, args[0]);
        if (typeof v === 'string') s.description = v;
        break;
      }
      case 'meta': {
        const v = literal(this.project, file, args[0]);
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          if (typeof v.description === 'string') s.description = v.description;
          if (typeof v.title === 'string') s.title = v.title;
        }
        break;
      }
      case 'min':
      case 'gte':
        bound('minLength', 'minimum', 'minItems');
        break;
      case 'max':
      case 'lte':
        bound('maxLength', 'maximum', 'maxItems');
        break;
      case 'length': {
        const v = num();
        if (v !== undefined) {
          if (ty === 'array') Object.assign(s, { minItems: v, maxItems: v });
          else Object.assign(s, { minLength: v, maxLength: v });
        }
        break;
      }
      case 'nonempty':
        s[ty === 'array' ? 'minItems' : 'minLength'] = 1;
        break;
      case 'gt': {
        const v = num();
        if (v !== undefined) s.exclusiveMinimum = v;
        break;
      }
      case 'lt': {
        const v = num();
        if (v !== undefined) s.exclusiveMaximum = v;
        break;
      }
      case 'positive':
        s.exclusiveMinimum = 0;
        break;
      case 'nonnegative':
        s.minimum = 0;
        break;
      case 'negative':
        s.exclusiveMaximum = 0;
        break;
      case 'nonpositive':
        s.maximum = 0;
        break;
      case 'multipleOf':
      case 'step': {
        const v = num();
        if (v !== undefined) s.multipleOf = v;
        break;
      }
      case 'int':
      case 'safe':
        s.type = 'integer';
        break;
      case 'regex': {
        const r = args[0] ? unwrapExpression(args[0]) : undefined;
        if (r?.type === 'RegExpLiteral') s.pattern = r.pattern;
        break;
      }
      case 'array':
        return { schema: { type: 'array', items: s } as JsonSchema, optional: false };
      case 'or':
        return { schema: { anyOf: [s, args[0] ? this.compile(file, args[0], path, depth + 1).schema : {}] } as JsonSchema, optional: c.optional };
      default:
        if (FORMATS[method]) s.format = FORMATS[method];
        else if (!NOOP_MODIFIERS.has(method)) this.warn(path, `.${method}()`);
    }
    return { schema: s as JsonSchema, optional: c.optional };
  }
}

/**
 * Compile a Zod schema expression to JSON Schema from its AST alone.
 * Used when the schema can't be evaluated at build time (inline in a component,
 * not exported, browser-only imports). Unknown constructs become `{}` plus a warning.
 */
export function staticZodToJsonSchema(project: Project, file: string, node: t.Node): StaticSchemaResult {
  const c = new StaticCompiler(project);
  const { schema } = c.compile(file, node, '');
  return { schema, warnings: c.warnings };
}
