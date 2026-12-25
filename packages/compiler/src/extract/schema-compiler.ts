import type * as t from '@babel/types';
import type { JsonSchema, JsonValue } from '@front-door/core';
import { literal } from '../ast/literal';
import { unwrapExpression, type Project } from '../ast/project';
import { evaluateZodSchema } from './zod-eval';
import { staticZodToJsonSchema, type StaticSchemaResult } from './zod-static';

export type SchemaDialect = 'zod' | 'valibot' | 'arktype' | 'yup' | 'standard';

interface CompiledField {
  schema: JsonSchema;
  optional: boolean;
}

const VALIBOT_PKG = /^valibot(\/|$)/;
const ARKTYPE_PKG = /^arktype(\/|$)/;
const YUP_PKG = /^yup(\/|$)/;

const VALIBOT_FORMATS: Record<string, string> = {
  email: 'email',
  url: 'uri',
  uuid: 'uuid',
  isoDate: 'date',
  isoDateTime: 'date-time',
  isoTime: 'time',
  isoTimestamp: 'date-time',
  ipv4: 'ipv4',
  ipv6: 'ipv6',
};

function callParts(
  project: Project,
  file: string,
  node: t.CallExpression,
): { fnName: string; ext?: string; ns?: string } | undefined {
  const c = node.callee;
  if (c.type === 'Identifier') {
    const sym = project.resolveBinding(file, c.name);
    if (sym?.external !== undefined) {
      return { fnName: sym.imported && sym.imported !== 'default' ? sym.imported : c.name, ext: sym.external };
    }
    return { fnName: c.name };
  }
  if (c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier' && c.object.type === 'Identifier') {
    const sym = project.resolveBinding(file, c.object.name);
    return {
      fnName: c.property.name,
      ns: c.object.name,
      ...(sym?.external !== undefined ? { ext: sym.external } : {}),
    };
  }
  return undefined;
}

/** Detect which schema library an AST expression belongs to (`zod`, `valibot`, `arktype`, `yup`). */
export function detectSchemaDialect(project: Project, file: string, rawNode: t.Node, depth = 0): SchemaDialect {
  if (depth > 8) return 'zod';
  const node = unwrapExpression(rawNode);
  if (node.type === 'Identifier') {
    const sym = project.resolveBinding(file, node.name);
    if (sym?.external !== undefined) {
      if (VALIBOT_PKG.test(sym.external)) return 'valibot';
      if (ARKTYPE_PKG.test(sym.external)) return 'arktype';
      if (YUP_PKG.test(sym.external)) return 'yup';
      if (sym.external.includes('standard-schema')) return 'standard';
    }
    if (sym?.node && sym.external === undefined && sym.node !== node) {
      return detectSchemaDialect(project, sym.file, sym.node, depth + 1);
    }
    return 'zod';
  }
  if (node.type === 'CallExpression') {
    const parts = callParts(project, file, node);
    if (parts?.ext) {
      if (VALIBOT_PKG.test(parts.ext)) return 'valibot';
      if (ARKTYPE_PKG.test(parts.ext)) return 'arktype';
      if (YUP_PKG.test(parts.ext)) return 'yup';
    }
    if (parts?.ns === 'v' || parts?.ns === 'valibot') return 'valibot';
    if (parts?.ns === 'yup' || parts?.ns === 'Yup') return 'yup';
    if (parts?.fnName === 'type' && node.arguments[0] && (unwrapExpression(node.arguments[0]).type === 'ObjectExpression' || unwrapExpression(node.arguments[0]).type === 'StringLiteral')) {
      return 'arktype';
    }
    if (parts?.fnName === 'toFormikValidationSchema' && node.arguments[0]) {
      return detectSchemaDialect(project, file, node.arguments[0], depth + 1);
    }
    // Chained calls like `yup.object().shape({...}).required()`
    if (node.callee.type === 'MemberExpression') {
      return detectSchemaDialect(project, file, node.callee.object, depth + 1);
    }
  }
  return 'zod';
}

// ============================================================================
// VALIBOT STATIC AST COMPILER
// ============================================================================
export function staticValibotToJsonSchema(project: Project, startFile: string, rootNode: t.Node): StaticSchemaResult {
  const warnings: string[] = [];

  function compile(file: string, raw: t.Node, path: string, depth = 0): CompiledField {
    const n = unwrapExpression(raw);
    if (depth > 30) return { schema: {}, optional: false };
    if (n.type === 'Identifier') {
      const sym = project.resolveBinding(file, n.name);
      if (sym?.node && sym.external === undefined && sym.node !== n) {
        return compile(sym.file, sym.node, path, depth + 1);
      }
      warnings.push(`${path || '(root)'}: could not resolve Valibot identifier \`${n.name}\``);
      return { schema: {}, optional: false };
    }
    if (n.type !== 'CallExpression') {
      warnings.push(`${path || '(root)'}: unsupported Valibot node ${n.type}`);
      return { schema: {}, optional: false };
    }
    const parts = callParts(project, file, n);
    if (!parts) return { schema: {}, optional: false };
    const fn = parts.fnName.replace(/_$/, '');
    const args = n.arguments as t.Node[];

    switch (fn) {
      case 'string':
        return { schema: { type: 'string' }, optional: false };
      case 'number':
        return { schema: { type: 'number' }, optional: false };
      case 'bigint':
        return { schema: { type: 'integer' }, optional: false };
      case 'boolean':
        return { schema: { type: 'boolean' }, optional: false };
      case 'date':
        return { schema: { type: 'string', format: 'date-time' }, optional: false };
      case 'any':
      case 'unknown':
        return { schema: {}, optional: false };
      case 'literal': {
        const v = literal(project, file, args[0]);
        return { schema: v !== undefined ? { const: v } : {}, optional: false };
      }
      case 'picklist':
      case 'enum': {
        const v = literal(project, file, args[0]);
        const vals = Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : undefined;
        if (!vals) return { schema: {}, optional: false };
        const allStr = vals.every((x) => typeof x === 'string');
        return { schema: { ...(allStr ? { type: 'string' } : {}), enum: vals }, optional: false };
      }
      case 'array':
        return {
          schema: { type: 'array', items: args[0] ? compile(file, args[0], `${path}[]`, depth + 1).schema : {} },
          optional: false,
        };
      case 'union':
      case 'variant': {
        const arrArg = unwrapExpression(args[fn === 'union' ? 0 : 1] ?? ({ type: 'NullLiteral' } as t.Node));
        if (arrArg.type !== 'ArrayExpression') return { schema: {}, optional: false };
        return {
          schema: {
            anyOf: arrArg.elements.flatMap((el) => (el && el.type !== 'SpreadElement' ? [compile(file, el, path, depth + 1).schema] : [])),
          },
          optional: false,
        };
      }
      case 'optional':
      case 'exactOptional':
      case 'undefinedable':
      case 'fallback': {
        const inner = args[0] ? compile(file, args[0], path, depth + 1) : { schema: {}, optional: true };
        const def = args[1] ? literal(project, file, args[1]) : undefined;
        return {
          schema: def !== undefined ? { ...inner.schema, default: def } : inner.schema,
          optional: true,
        };
      }
      case 'nullable': {
        const inner = args[0] ? compile(file, args[0], path, depth + 1) : { schema: {}, optional: false };
        return { schema: { anyOf: [inner.schema, { type: 'null' }] }, optional: inner.optional };
      }
      case 'nullish': {
        const inner = args[0] ? compile(file, args[0], path, depth + 1) : { schema: {}, optional: true };
        return { schema: { anyOf: [inner.schema, { type: 'null' }] }, optional: true };
      }
      case 'object':
      case 'strictObject':
      case 'looseObject':
        return { schema: compileObject(file, args[0], path, depth, fn !== 'looseObject'), optional: false };
      case 'pipe':
      case 'pipeAsync': {
        if (!args[0]) return { schema: {}, optional: false };
        let acc = compile(file, args[0], path, depth + 1);
        for (const step of args.slice(1)) {
          acc = applyValibotPipeStep(file, acc, step, path);
        }
        return acc;
      }
      default:
        warnings.push(`${path || '(root)'}: unknown Valibot schema v.${fn}()`);
        return { schema: {}, optional: false };
    }
  }

  function compileObject(file: string, shapeArg: t.Node | undefined, path: string, depth: number, closed: boolean): JsonSchema {
    let shape = shapeArg ? unwrapExpression(shapeArg) : undefined;
    if (shape?.type === 'Identifier') {
      const sym = project.resolveBinding(file, shape.name);
      if (sym?.node) {
        file = sym.file;
        shape = unwrapExpression(sym.node);
      }
    }
    if (shape?.type !== 'ObjectExpression') return { type: 'object' };
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const p of shape.properties) {
      if (p.type !== 'ObjectProperty' || p.computed) continue;
      const key = p.key.type === 'Identifier' ? p.key.name : p.key.type === 'StringLiteral' ? p.key.value : undefined;
      if (!key) continue;
      const field = compile(file, p.value, path ? `${path}.${key}` : key, depth + 1);
      properties[key] = field.schema;
      if (!field.optional) required.push(key);
    }
    return {
      type: 'object',
      properties,
      ...(required.length ? { required } : {}),
      ...(closed ? { additionalProperties: false } : {}),
    };
  }

  function applyValibotPipeStep(file: string, base: CompiledField, rawStep: t.Node, _path: string): CompiledField {
    const step = unwrapExpression(rawStep);
    if (step.type !== 'CallExpression') return base;
    const parts = callParts(project, file, step);
    if (!parts) return base;
    const s: Record<string, unknown> = { ...base.schema };
    const args = step.arguments as t.Node[];
    const numArg = () => {
      const v = literal(project, file, args[0]);
      return typeof v === 'number' ? v : undefined;
    };
    const fn = parts.fnName;
    if (VALIBOT_FORMATS[fn]) {
      s.format = VALIBOT_FORMATS[fn];
    } else if (fn === 'minLength') {
      const n = numArg();
      if (n !== undefined) s[s.type === 'array' ? 'minItems' : 'minLength'] = n;
    } else if (fn === 'maxLength') {
      const n = numArg();
      if (n !== undefined) s[s.type === 'array' ? 'maxItems' : 'maxLength'] = n;
    } else if (fn === 'length') {
      const n = numArg();
      if (n !== undefined) {
        if (s.type === 'array') Object.assign(s, { minItems: n, maxItems: n });
        else Object.assign(s, { minLength: n, maxLength: n });
      }
    } else if (fn === 'nonEmpty') {
      s[s.type === 'array' ? 'minItems' : 'minLength'] = 1;
    } else if (fn === 'minValue') {
      const n = numArg();
      if (n !== undefined) s.minimum = n;
    } else if (fn === 'maxValue') {
      const n = numArg();
      if (n !== undefined) s.maximum = n;
    } else if (fn === 'gtValue') {
      const n = numArg();
      if (n !== undefined) s.exclusiveMinimum = n;
    } else if (fn === 'ltValue') {
      const n = numArg();
      if (n !== undefined) s.exclusiveMaximum = n;
    } else if (fn === 'integer' || fn === 'safeInteger') {
      s.type = 'integer';
    } else if (fn === 'regex') {
      const r = args[0] ? unwrapExpression(args[0]) : undefined;
      if (r?.type === 'RegExpLiteral') s.pattern = r.pattern;
    } else if (fn === 'description') {
      const d = literal(project, file, args[0]);
      if (typeof d === 'string') s.description = d;
    } else if (fn === 'title') {
      const tVal = literal(project, file, args[0]);
      if (typeof tVal === 'string') s.title = tVal;
    }
    return { schema: s as JsonSchema, optional: base.optional };
  }

  return { schema: compile(startFile, rootNode, '').schema, warnings };
}

// ============================================================================
// ARKTYPE STATIC AST COMPILER
// ============================================================================
function parseArkTypeDslString(raw: string): CompiledField {
  let expr = raw.trim();
  let optional = false;
  let defaultVal: JsonValue | undefined;

  // Handle default syntax `'string = "IL"'` or `'number = 1'`
  const eqIdx = expr.indexOf('=');
  if (eqIdx > 0 && expr[eqIdx - 1] !== '>' && expr[eqIdx - 1] !== '<' && expr[eqIdx - 1] !== '!' && expr[eqIdx + 1] !== '=') {
    const rhs = expr.slice(eqIdx + 1).trim();
    expr = expr.slice(0, eqIdx).trim();
    optional = true;
    if ((rhs.startsWith("'") && rhs.endsWith("'")) || (rhs.startsWith('"') && rhs.endsWith('"'))) {
      defaultVal = rhs.slice(1, -1);
    } else if (rhs === 'true' || rhs === 'false') {
      defaultVal = rhs === 'true';
    } else if (!Number.isNaN(Number(rhs))) {
      defaultVal = Number(rhs);
    }
  }

  if (expr.endsWith('?')) {
    optional = true;
    expr = expr.slice(0, -1).trim();
  }

  const attachDefault = (schema: JsonSchema): CompiledField => ({
    schema: defaultVal !== undefined ? { ...schema, default: defaultVal } : schema,
    optional,
  });

  // Array suffix `'string[]'`, `'number.integer[]'`
  if (expr.endsWith('[]')) {
    const item = parseArkTypeDslString(expr.slice(0, -2)).schema;
    return attachDefault({ type: 'array', items: item });
  }

  // Literal union `"'admin' | 'member'"` or `'"US" | "IL"'`
  if (expr.includes('|')) {
    const parts = expr.split('|').map((p) => p.trim());
    if (parts.every((p) => (p.startsWith("'") && p.endsWith("'")) || (p.startsWith('"') && p.endsWith('"')))) {
      return attachDefault({ type: 'string', enum: parts.map((p) => p.slice(1, -1)) });
    }
    return attachDefault({ anyOf: parts.map((p) => parseArkTypeDslString(p).schema) });
  }

  // Regex literal `'/^[A-Z]{3}$/'`
  if (expr.startsWith('/') && expr.endsWith('/') && expr.length > 2) {
    return attachDefault({ type: 'string', pattern: expr.slice(1, -1) });
  }

  // Range bounds: `'2 <= string <= 40'`, `'string >= 3'`, `'number > 0'`, `'1 <= number.integer <= 10'`
  const between = /^(-?\d+(?:\.\d+)?)\s*(<=|<)\s*([A-Za-z.]+)\s*(<=|<)\s*(-?\d+(?:\.\d+)?)$/.exec(expr);
  if (between) {
    const low = Number(between[1]);
    const lowOp = between[2]!;
    const base = parseArkTypeDslString(between[3]!).schema;
    const highOp = between[4]!;
    const high = Number(between[5]);
    if (base.type === 'string') {
      return attachDefault({
        ...base,
        minLength: lowOp === '<' ? low + 1 : low,
        maxLength: highOp === '<' ? high - 1 : high,
      });
    }
    return attachDefault({
      ...base,
      ...(lowOp === '<' ? { exclusiveMinimum: low } : { minimum: low }),
      ...(highOp === '<' ? { exclusiveMaximum: high } : { maximum: high }),
    });
  }

  const rightBound = /^([A-Za-z.]+)\s*(>=|>|<=|<)\s*(-?\d+(?:\.\d+)?)$/.exec(expr);
  if (rightBound) {
    const base = parseArkTypeDslString(rightBound[1]!).schema;
    const op = rightBound[2]!;
    const val = Number(rightBound[3]);
    if (base.type === 'string') {
      if (op === '>=') return attachDefault({ ...base, minLength: val });
      if (op === '>') return attachDefault({ ...base, minLength: val + 1 });
      if (op === '<=') return attachDefault({ ...base, maxLength: val });
      if (op === '<') return attachDefault({ ...base, maxLength: Math.max(0, val - 1) });
    } else {
      if (op === '>=') return attachDefault({ ...base, minimum: val });
      if (op === '>') return attachDefault({ ...base, exclusiveMinimum: val });
      if (op === '<=') return attachDefault({ ...base, maximum: val });
      if (op === '<') return attachDefault({ ...base, exclusiveMaximum: val });
    }
  }

  switch (expr) {
    case 'string':
      return attachDefault({ type: 'string' });
    case 'string.email':
    case 'email':
      return attachDefault({ type: 'string', format: 'email' });
    case 'string.url':
    case 'url':
      return attachDefault({ type: 'string', format: 'uri' });
    case 'string.uuid':
    case 'uuid':
      return attachDefault({ type: 'string', format: 'uuid' });
    case 'string.date':
    case 'string.date.iso':
      return attachDefault({ type: 'string', format: 'date' });
    case 'number':
      return attachDefault({ type: 'number' });
    case 'number.integer':
    case 'integer':
      return attachDefault({ type: 'integer' });
    case 'boolean':
      return attachDefault({ type: 'boolean' });
    default:
      if ((expr.startsWith("'") && expr.endsWith("'")) || (expr.startsWith('"') && expr.endsWith('"'))) {
        return attachDefault({ const: expr.slice(1, -1) });
      }
      return attachDefault({});
  }
}

export function staticArkTypeToJsonSchema(project: Project, startFile: string, rootNode: t.Node): StaticSchemaResult {
  const warnings: string[] = [];

  function compileNode(file: string, raw: t.Node, depth = 0): CompiledField {
    const n = unwrapExpression(raw);
    if (depth > 25) return { schema: {}, optional: false };
    if (n.type === 'Identifier') {
      const sym = project.resolveBinding(file, n.name);
      if (sym?.node && sym.external === undefined && sym.node !== n) return compileNode(sym.file, sym.node, depth + 1);
      return { schema: {}, optional: false };
    }
    if (n.type === 'StringLiteral') {
      return parseArkTypeDslString(n.value);
    }
    if (n.type === 'ArrayExpression' && n.elements.length === 3) {
      // ArkType default tuple `['string', '=', 'IL']`
      const base = n.elements[0] && n.elements[0].type !== 'SpreadElement' ? compileNode(file, n.elements[0], depth + 1) : { schema: {}, optional: false };
      const op = n.elements[1] ? literal(project, file, n.elements[1]) : undefined;
      const def = n.elements[2] ? literal(project, file, n.elements[2]) : undefined;
      if (op === '=') {
        return { schema: def !== undefined ? { ...base.schema, default: def } : base.schema, optional: true };
      }
    }
    if (n.type === 'ObjectExpression') {
      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];
      for (const p of n.properties) {
        if (p.type !== 'ObjectProperty' || p.computed) continue;
        const rawKey = p.key.type === 'Identifier' ? p.key.name : p.key.type === 'StringLiteral' ? p.key.value : undefined;
        if (!rawKey || rawKey === '+') continue;
        const keyOptional = rawKey.endsWith('?');
        const cleanKey = keyOptional ? rawKey.slice(0, -1) : rawKey;
        const compiled = compileNode(file, p.value, depth + 1);
        properties[cleanKey] = compiled.schema;
        if (!keyOptional && !compiled.optional) required.push(cleanKey);
      }
      return {
        schema: {
          type: 'object',
          properties,
          ...(required.length ? { required } : {}),
          additionalProperties: false,
        },
        optional: false,
      };
    }
    if (n.type === 'CallExpression') {
      const parts = callParts(project, file, n);
      if (parts?.fnName === 'enumerated') {
        const vals = n.arguments.map((a) => literal(project, file, a)).filter((v): v is JsonValue => v !== undefined);
        const allStr = vals.every((x) => typeof x === 'string');
        return { schema: { ...(allStr ? { type: 'string' } : {}), enum: vals }, optional: false };
      }
      if (parts?.fnName === 'optional' && n.callee.type === 'MemberExpression') {
        const inner = compileNode(file, n.callee.object, depth + 1);
        return { schema: inner.schema, optional: true };
      }
      if (parts?.fnName === 'default' && n.callee.type === 'MemberExpression') {
        const inner = compileNode(file, n.callee.object, depth + 1);
        const def = literal(project, file, n.arguments[0]);
        return { schema: def !== undefined ? { ...inner.schema, default: def } : inner.schema, optional: true };
      }
      if (parts?.fnName === 'describe' && n.callee.type === 'MemberExpression') {
        const inner = compileNode(file, n.callee.object, depth + 1);
        const desc = literal(project, file, n.arguments[0]);
        return { schema: typeof desc === 'string' ? { ...inner.schema, description: desc } : inner.schema, optional: inner.optional };
      }
      if (n.arguments[0] && n.arguments[0].type !== 'SpreadElement') {
        return compileNode(file, n.arguments[0], depth + 1);
      }
    }
    return { schema: {}, optional: false };
  }

  return { schema: compileNode(startFile, rootNode).schema, warnings };
}

// ============================================================================
// YUP STATIC AST COMPILER
// ============================================================================
export function staticYupToJsonSchema(project: Project, startFile: string, rootNode: t.Node): StaticSchemaResult {
  const warnings: string[] = [];

  function isYupRoot(file: string, node: t.Node): boolean {
    if (node.type !== 'Identifier') return false;
    const sym = project.resolveBinding(file, node.name);
    if (sym?.external !== undefined) return YUP_PKG.test(sym.external);
    return !sym && (node.name === 'yup' || node.name === 'Yup');
  }

  function compile(file: string, raw: t.Node, path: string, depth = 0): CompiledField {
    const n = unwrapExpression(raw);
    if (depth > 30) return { schema: {}, optional: true };
    if (n.type === 'Identifier') {
      const sym = project.resolveBinding(file, n.name);
      if (sym?.node && sym.external === undefined && sym.node !== n) return compile(sym.file, sym.node, path, depth + 1);
      return { schema: {}, optional: true };
    }
    if (n.type !== 'CallExpression') return { schema: {}, optional: true };

    const args = n.arguments as t.Node[];
    // Direct named import from 'yup': `object({...})`, `string()`, `number()`, `boolean()`, `array()`
    if (n.callee.type === 'Identifier') {
      const sym = project.resolveBinding(file, n.callee.name);
      const fn = sym?.imported && sym.imported !== 'default' ? sym.imported : n.callee.name;
      if (fn === 'toFormikValidationSchema' && args[0]) {
        return { schema: staticZodToJsonSchema(project, file, args[0]).schema, optional: false };
      }
      return baseYup(file, fn, args, path, depth);
    }

    if (n.callee.type === 'MemberExpression' && !n.callee.computed && n.callee.property.type === 'Identifier') {
      const method = n.callee.property.name;
      const obj = n.callee.object;
      if (isYupRoot(file, obj)) {
        return baseYup(file, method, args, path, depth);
      }
      const inner = compile(file, obj, path, depth + 1);
      return modifyYup(file, inner, method, args, path, depth);
    }

    return { schema: {}, optional: true };
  }

  function baseYup(file: string, method: string, args: t.Node[], path: string, depth: number): CompiledField {
    // In Yup, fields are optional unless `.required()` / `.defined()` is chained!
    switch (method) {
      case 'string':
        return { schema: { type: 'string' }, optional: true };
      case 'number':
        return { schema: { type: 'number' }, optional: true };
      case 'boolean':
      case 'bool':
        return { schema: { type: 'boolean' }, optional: true };
      case 'date':
        return { schema: { type: 'string', format: 'date-time' }, optional: true };
      case 'mixed':
        return { schema: {}, optional: true };
      case 'array':
        return {
          schema: { type: 'array', items: args[0] ? compile(file, args[0], `${path}[]`, depth + 1).schema : {} },
          optional: true,
        };
      case 'object':
        return {
          schema: args[0] ? compileShape(file, args[0], path, depth) : { type: 'object', properties: {}, additionalProperties: false },
          optional: false,
        };
      default:
        warnings.push(`${path || '(root)'}: unknown Yup builder yup.${method}()`);
        return { schema: {}, optional: true };
    }
  }

  function compileShape(file: string, shapeArg: t.Node, path: string, depth: number): JsonSchema {
    let shape = unwrapExpression(shapeArg);
    if (shape.type === 'Identifier') {
      const sym = project.resolveBinding(file, shape.name);
      if (sym?.node) {
        file = sym.file;
        shape = unwrapExpression(sym.node);
      }
    }
    if (shape.type !== 'ObjectExpression') return { type: 'object' };
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const p of shape.properties) {
      if (p.type !== 'ObjectProperty' || p.computed) continue;
      const key = p.key.type === 'Identifier' ? p.key.name : p.key.type === 'StringLiteral' ? p.key.value : undefined;
      if (!key) continue;
      const field = compile(file, p.value, path ? `${path}.${key}` : key, depth + 1);
      properties[key] = field.schema;
      if (!field.optional) required.push(key);
    }
    return {
      type: 'object',
      properties,
      ...(required.length ? { required } : {}),
      additionalProperties: false,
    };
  }

  function modifyYup(file: string, base: CompiledField, method: string, args: t.Node[], path: string, depth: number): CompiledField {
    const s: Record<string, unknown> = { ...base.schema };
    const numArg = () => {
      const v = literal(project, file, args[0]);
      return typeof v === 'number' ? v : undefined;
    };

    switch (method) {
      case 'shape':
        return { schema: args[0] ? compileShape(file, args[0], path, depth) : base.schema, optional: base.optional };
      case 'required':
      case 'defined':
        return { schema: s as JsonSchema, optional: false };
      case 'optional':
      case 'notRequired':
        return { schema: s as JsonSchema, optional: true };
      case 'nullable':
        return { schema: { anyOf: [s as JsonSchema, { type: 'null' }] }, optional: base.optional };
      case 'default': {
        const def = literal(project, file, args[0]);
        if (def !== undefined) s.default = def;
        return { schema: s as JsonSchema, optional: true };
      }
      case 'label': {
        const lbl = literal(project, file, args[0]);
        if (typeof lbl === 'string') s.description = lbl;
        break;
      }
      case 'meta': {
        const m = literal(project, file, args[0]);
        if (m && typeof m === 'object' && !Array.isArray(m) && typeof m.description === 'string') s.description = m.description;
        break;
      }
      case 'oneOf':
      case 'equals': {
        const arr = literal(project, file, args[0]);
        if (Array.isArray(arr)) s.enum = arr;
        break;
      }
      case 'email':
        s.format = 'email';
        break;
      case 'url':
        s.format = 'uri';
        break;
      case 'uuid':
        s.format = 'uuid';
        break;
      case 'min': {
        const n = numArg();
        if (n !== undefined) s[s.type === 'string' ? 'minLength' : s.type === 'array' ? 'minItems' : 'minimum'] = n;
        break;
      }
      case 'max': {
        const n = numArg();
        if (n !== undefined) s[s.type === 'string' ? 'maxLength' : s.type === 'array' ? 'maxItems' : 'maximum'] = n;
        break;
      }
      case 'length': {
        const n = numArg();
        if (n !== undefined) {
          if (s.type === 'array') Object.assign(s, { minItems: n, maxItems: n });
          else Object.assign(s, { minLength: n, maxLength: n });
        }
        break;
      }
      case 'positive':
        s.exclusiveMinimum = 0;
        break;
      case 'negative':
        s.exclusiveMaximum = 0;
        break;
      case 'moreThan': {
        const n = numArg();
        if (n !== undefined) s.exclusiveMinimum = n;
        break;
      }
      case 'lessThan': {
        const n = numArg();
        if (n !== undefined) s.exclusiveMaximum = n;
        break;
      }
      case 'integer':
        s.type = 'integer';
        break;
      case 'matches': {
        const r = args[0] ? unwrapExpression(args[0]) : undefined;
        if (r?.type === 'RegExpLiteral') s.pattern = r.pattern;
        break;
      }
      case 'of': {
        if (args[0]) s.items = compile(file, args[0], `${path}[]`, depth + 1).schema;
        break;
      }
      case 'noUnknown':
        s.additionalProperties = false;
        break;
      default:
        break;
    }
    return { schema: s as JsonSchema, optional: base.optional };
  }

  return { schema: compile(startFile, rootNode, '').schema, warnings };
}

/** Dispatch static AST schema compilation to Zod, Valibot, ArkType, or Yup automatically. */
export function staticSchemaToJsonSchema(project: Project, file: string, node: t.Node): StaticSchemaResult {
  const unwrapped = unwrapExpression(node);
  if (
    unwrapped.type === 'CallExpression' &&
    unwrapped.callee.type === 'Identifier' &&
    unwrapped.callee.name === 'toFormikValidationSchema' &&
    unwrapped.arguments[0]
  ) {
    return staticSchemaToJsonSchema(project, file, unwrapped.arguments[0]);
  }
  const dialect = detectSchemaDialect(project, file, unwrapped);
  switch (dialect) {
    case 'valibot':
      return staticValibotToJsonSchema(project, file, unwrapped);
    case 'arktype':
      return staticArkTypeToJsonSchema(project, file, unwrapped);
    case 'yup':
      return staticYupToJsonSchema(project, file, unwrapped);
    default:
      return staticZodToJsonSchema(project, file, unwrapped);
  }
}

const PARSE_METHODS = new Set(['parse', 'safeParse', 'parseAsync', 'safeParseAsync', 'validate', 'validateSync']);
const BUILTIN_PARSE_OBJECTS = new Set(['JSON', 'Date', 'Number', 'Object', 'URL', 'Math']);

/**
 * The schema a function checks its data with: `Schema.parse(data)` (Zod, Yup), or `v.parse(Schema, data)`
 * and `parse(Schema, data)` (Valibot, under whatever name it is imported).
 */
export function findParsedSchema(project: Project, file: string, fnNode: t.Node): t.Node | undefined {
  let found: t.Node | undefined;
  const walk = (n: unknown): void => {
    if (found || !n || typeof n !== 'object') return;
    if (Array.isArray(n)) {
      n.forEach(walk);
      return;
    }
    const node = n as t.Node;
    if (node.type === 'CallExpression') {
      const parts = callParts(project, file, node);
      const first = node.arguments[0];
      if (parts?.ext && VALIBOT_PKG.test(parts.ext) && PARSE_METHODS.has(parts.fnName) && first && first.type !== 'SpreadElement') {
        found = unwrapExpression(first);
        return;
      }
      if (node.callee.type === 'MemberExpression' && !node.callee.computed && node.callee.property.type === 'Identifier' && PARSE_METHODS.has(node.callee.property.name)) {
        const obj = unwrapExpression(node.callee.object);
        if (!(obj.type === 'Identifier' && BUILTIN_PARSE_OBJECTS.has(obj.name))) {
          found = obj;
          return;
        }
      }
    }
    for (const [k, v] of Object.entries(node)) {
      if (k !== 'loc' && k !== 'start' && k !== 'end' && k !== 'leadingComments' && k !== 'trailingComments') walk(v);
    }
  };
  walk(fnNode);
  return found;
}

function exportedAs(project: Project, file: string, node: t.Node): { file: string; exportName: string } | undefined {
  const n = unwrapExpression(node);
  if (n.type !== 'Identifier') return undefined;
  const sym = project.resolveBinding(file, n.name);
  if (!sym?.file) return undefined;
  const mod = project.modules.get(sym.file);
  for (const [exported, b] of mod?.exports ?? []) {
    if ('local' in b && b.local === sym.name) return { file: sym.file, exportName: exported };
  }
  return undefined;
}

/**
 * Compile any supported schema expression (Zod, Valibot, ArkType, Yup, or Standard Schema v1)
 * using build-time evaluation when exported + supported, with full static AST fallback.
 */
export async function compileSchemaNode(
  project: Project,
  file: string,
  schemaNode: t.Node,
  cache = new Map<string, Promise<JsonSchema>>(),
): Promise<{ schema: JsonSchema; source: 'evaluated' | 'static'; warnings: string[]; dialect: SchemaDialect }> {
  const arg = unwrapExpression(schemaNode);
  const dialect = detectSchemaDialect(project, file, arg);
  const warnings: string[] = [];

  if (dialect === 'zod' || dialect === 'arktype' || dialect === 'standard') {
    const factory = arg.type === 'CallExpression' && arg.callee.type === 'Identifier' && arg.callee.name !== 'type' ? arg.callee : undefined;
    const exp = exportedAs(project, file, factory ?? arg);
    if (exp) {
      const key = `${exp.file}#${exp.exportName}${factory ? '()' : ''}`;
      if (!cache.has(key)) cache.set(key, evaluateZodSchema(project.root, exp.file, exp.exportName, !!factory));
      try {
        const schema = await cache.get(key)!;
        return { schema, source: 'evaluated', warnings, dialect };
      } catch (e) {
        if (dialect === 'zod') {
          const schemaName = arg.type === 'Identifier' ? arg.name : 'schema';
          warnings.push(`could not evaluate ${schemaName} (${(e as Error).message.split('\n')[0]}); compiled statically instead`);
        }
      }
    }
  }

  const s = staticSchemaToJsonSchema(project, file, arg);
  warnings.push(...s.warnings);
  return { schema: s.schema, source: 'static', warnings, dialect };
}
