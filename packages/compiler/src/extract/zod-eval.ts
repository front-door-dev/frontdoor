import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { JsonSchema } from '@front-door/core';

let counter = 0;

/**
 * Evaluate an exported Zod 4, ArkType, or Standard JSON Schema (`~standard.jsonSchema`)
 * at build time and convert it to JSON Schema.
 * Throws if the module can't be bundled/evaluated or doesn't expose a runtime JSON Schema converter.
 */
export async function evaluateZodSchema(root: string, file: string, exportName: string, call = false): Promise<JsonSchema> {
  if (!existsSync(file)) throw new Error(`${file} is not on disk`);
  const { build } = await import('esbuild');
  const entry = [
    `import * as m from ${JSON.stringify(file)};`,
    `const e = m[${JSON.stringify(exportName)}];`,
    call ? `const s = typeof e === 'function' ? e() : undefined;` : `const s = e;`,
    `let out;`,
    `if (s && typeof s === 'object' && '_zod' in s) {`,
    `  const { toJSONSchema } = await import('zod');`,
    `  out = toJSONSchema(s, { io: 'input', unrepresentable: 'any' });`,
    `} else if (s && (typeof s === 'object' || typeof s === 'function') && typeof s.toJsonSchema === 'function') {`,
    `  out = s.toJsonSchema();`,
    `} else if (s && (typeof s === 'object' || typeof s === 'function') && s['~standard'] && typeof s['~standard'].jsonSchema?.input === 'function') {`,
    `  out = s['~standard'].jsonSchema.input({ target: 'draft-2020-12' });`,
    `} else {`,
    `  throw new Error('not an evaluable Zod 4 / ArkType / Standard JSON Schema');`,
    `}`,
    `export default out;`,
  ].join('\n');
  const result = await build({
    stdin: { contents: entry, resolveDir: root, loader: 'ts', sourcefile: 'frontdoor-schema-entry.ts' },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    jsx: 'automatic',
    logLevel: 'silent',
    define: { 'import.meta.env': '{}' },
    loader: { '.css': 'empty', '.scss': 'empty', '.svg': 'empty', '.png': 'empty', '.jpg': 'empty', '.webp': 'empty' },
  });
  const dir = join(root, 'node_modules', '.frontdoor');
  await mkdir(dir, { recursive: true });
  const out = join(dir, `schema-${process.pid}-${++counter}-${Date.now()}.mjs`);
  await writeFile(out, result.outputFiles[0]!.text);
  try {
    const mod = (await import(/* @vite-ignore */ pathToFileURL(out).href)) as { default: Record<string, unknown> };
    const { $schema: _drop, ...schema } = mod.default;
    void _drop;
    return schema as JsonSchema;
  } finally {
    await rm(out, { force: true });
  }
}
