import { createRequire } from 'node:module';
import { join } from 'node:path';
import type * as t from '@babel/types';
import MagicString from 'magic-string';
import { parseModule, unwrap, walk } from './rewrite';

/** Whether the app uses Zod 3, whose schemas can't describe themselves as JSON Schema. */
export function usesZod3(root: string): boolean {
  try {
    const { version } = createRequire(join(root, 'package.json'))('zod/package.json') as { version: string };
    return version.startsWith('3.');
  } catch {
    return false;
  }
}

/** The function `name` that a module exports, if all it does is return an expression. */
function exportedFactory(code: string, name: string): { params: t.Function['params']; result: t.Node } | undefined {
  for (const n of parseModule(code).program.body) {
    if (n.type !== 'ExportNamedDeclaration' || !n.declaration) continue;
    const d = n.declaration;
    let fn: t.Node | null | undefined;
    if (d.type === 'FunctionDeclaration' && d.id?.name === name) fn = d;
    else if (d.type === 'VariableDeclaration') fn = d.declarations.find((x) => x.id.type === 'Identifier' && x.id.name === name)?.init;
    if (!fn || (fn.type !== 'FunctionDeclaration' && fn.type !== 'ArrowFunctionExpression' && fn.type !== 'FunctionExpression')) continue;
    if (fn.body.type !== 'BlockStatement') return { params: fn.params, result: unwrap(fn.body) };
    const [only] = fn.body.body;
    return fn.body.body.length === 1 && only?.type === 'ReturnStatement' && only.argument ? { params: fn.params, result: unwrap(only.argument) } : undefined;
  }
  return undefined;
}

/**
 * `zodResolver(userSchema(1))` → the schema `userSchema` returns, with its arguments filled in.
 * Zod 4 schemas are run to find out what they describe. Zod 3 schemas are read, and reading can't follow a call.
 * `source` gives the module that a name in `code` is imported from, and the name it has there.
 * Returns the code and the imports it now needs.
 */
export function inlineSchemaFactories(code: string, source: (name: string) => { code: string; name: string; from: string } | undefined): { code: string; imports: string[] } {
  const imports = new Set<string>();
  if (!/zodResolver\(\s*[\w$]+\s*\(/.test(code)) return { code, imports: [] };
  const s = new MagicString(code);
  try {
    walk(parseModule(code).program, (n) => {
      if (n.type !== 'CallExpression' || n.callee.type !== 'Identifier' || n.callee.name !== 'zodResolver') return;
      const call = n.arguments[0];
      if (call?.type !== 'CallExpression' || call.callee.type !== 'Identifier') return;
      const from = source(call.callee.name);
      const factory = from && exportedFactory(from.code, from.name);
      if (!from || !factory) return;
      const values = new Map<string, string>();
      factory.params.forEach((p, i) => {
        const arg = call.arguments[i];
        const id = p.type === 'AssignmentPattern' ? p.left : p;
        if (id.type !== 'Identifier') return;
        if (arg) values.set(id.name, code.slice(arg.start!, arg.end!));
        else if (p.type === 'AssignmentPattern') values.set(id.name, from.code.slice(p.right.start!, p.right.end!));
      });
      const { result } = factory;
      const text = new MagicString(from.code.slice(result.start!, result.end!));
      const exported = (name: string) => new RegExp(`export\\s+(?:const|function)\\s+${name}\\b`).test(from.code);
      const needed = ["import { z } from 'zod';"];
      let known = true;
      walk(result, (x, parent, key) => {
        // What a refinement checks can't be described by a schema.
        if (x.type === 'ArrowFunctionExpression' || x.type === 'FunctionExpression') return false;
        if (x.type !== 'Identifier') return;
        if ((parent?.type === 'MemberExpression' && key === 'property' && !parent.computed) || (parent?.type === 'ObjectProperty' && key === 'key' && !parent.computed)) return;
        const value = values.get(x.name);
        if (value !== undefined) text.overwrite(x.start! - result.start!, x.end! - result.start!, value);
        else if (x.name === 'z' || x.name === 'undefined') return;
        else if (exported(x.name)) needed.push(`import { ${x.name} } from ${JSON.stringify(from.from)};`);
        // Private to the other module.
        else known = false;
      });
      if (!known) return;
      s.overwrite(call.start!, call.end!, text.toString());
      for (const i of needed) imports.add(i);
    });
  } catch {
    return { code, imports: [] };
  }
  return { code: s.toString(), imports: [...imports] };
}
