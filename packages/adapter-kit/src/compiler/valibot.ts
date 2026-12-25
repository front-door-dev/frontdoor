import type MagicString from 'magic-string';
import type * as t from '@babel/types';
import { walk } from './rewrite';

/** Valibot schemas and actions → what Zod calls them. `undefined` arguments are kept as written. */
const SCHEMAS: Record<string, string> = {
  string: 'string',
  number: 'number',
  boolean: 'boolean',
  date: 'date',
  any: 'any',
  unknown: 'unknown',
  object: 'object',
  strictObject: 'strictObject',
  looseObject: 'looseObject',
  array: 'array',
  picklist: 'enum',
  enum: 'nativeEnum',
  enum_: 'nativeEnum',
  literal: 'literal',
  union: 'union',
  variant: 'discriminatedUnion',
};
const ACTIONS: Record<string, string> = {
  email: 'email',
  url: 'url',
  uuid: 'uuid',
  minLength: 'min',
  maxLength: 'max',
  length: 'length',
  nonEmpty: 'min(1)',
  minValue: 'min',
  maxValue: 'max',
  integer: 'int',
  regex: 'regex',
  multipleOf: 'multipleOf',
  description: 'describe',
};
const WRAPPERS: Record<string, string> = { optional: 'optional', exactOptional: 'optional', nullable: 'nullable', nullish: 'nullish' };

/** `v.object({ email: v.pipe(v.string(), v.email()) })` → `z.object({ email: z.string().email() })`. */
export function valibotToZod(s: MagicString, ast: t.File, code: string): void {
  let namespace: string | undefined;
  const named = new Map<string, string>();
  for (const n of ast.program.body) {
    if (n.type !== 'ImportDeclaration' || n.source.value !== 'valibot') continue;
    for (const x of n.specifiers) {
      if (x.type === 'ImportSpecifier') named.set(x.local.name, x.imported.type === 'Identifier' ? x.imported.name : x.imported.value);
      else namespace = x.local.name;
    }
  }
  if (!namespace && named.size === 0) return;

  const called = (n: t.Node | undefined): string | undefined => {
    if (n?.type !== 'CallExpression') return undefined;
    const { callee } = n;
    if (callee.type === 'Identifier') return named.get(callee.name);
    return callee.type === 'MemberExpression' && callee.object.type === 'Identifier' && callee.object.name === namespace && callee.property.type === 'Identifier' ? callee.property.name : undefined;
  };
  const list = (nodes: readonly t.Node[]) => nodes.map(convert).join(', ');
  const convert = (n: t.Node): string => {
    const name = called(n);
    const args = n.type === 'CallExpression' ? n.arguments : [];
    if (name === 'pipe') {
      const [base, ...actions] = args;
      return base ? convert(base) + actions.map(action).join('') : 'z.any()';
    }
    if (name && WRAPPERS[name] && args[0]) {
      const fallback = args[1] && (args[1].type.endsWith('Literal') || args[1].type === 'ArrayExpression' || args[1].type === 'ObjectExpression') ? `.default(${convert(args[1])})` : '';
      return `${convert(args[0])}.${WRAPPERS[name]}()${fallback}`;
    }
    if (name && SCHEMAS[name]) return `z.${SCHEMAS[name]}(${list(/^(object|strictObject|looseObject|array|picklist|enum_?|literal|union|variant)$/.test(name) ? args.slice(0, name === 'variant' ? 2 : 1) : [])})`;
    if (name) return 'z.any()';
    if (n.type === 'ObjectExpression') return `{ ${n.properties.map((p) => (p.type === 'ObjectProperty' ? `${code.slice(p.key.start!, p.key.end!)}: ${convert(p.value)}` : code.slice(p.start!, p.end!))).join(', ')} }`;
    if (n.type === 'ArrayExpression') return `[${list(n.elements.filter((e) => e !== null))}]`;
    return code.slice(n.start!, n.end!);
  };
  const action = (n: t.Node): string => {
    const name = called(n);
    const to = name && ACTIONS[name];
    if (!to || n.type !== 'CallExpression') return '';
    return to.includes('(') ? `.${to}` : `.${to}(${n.arguments[0] && /^(min|max|length|regex|multipleOf|describe)$/.test(to) ? code.slice(n.arguments[0].start!, n.arguments[0].end!) : ''})`;
  };

  let converted = false;
  walk(ast.program, (n) => {
    const name = called(n);
    if (!name || !(SCHEMAS[name] || WRAPPERS[name] || name === 'pipe')) return;
    s.overwrite(n.start!, n.end!, convert(n));
    converted = true;
    return false;
  });
  if (converted) s.prepend("import { z } from 'zod';\n");
}
