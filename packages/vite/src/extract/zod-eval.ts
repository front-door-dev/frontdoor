import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { JsonSchema } from '@front-door/core';

let counter = 0;

/**
 * Evaluate an exported Zod schema at build time and convert it with the app's own
 * `z.toJSONSchema` (Zod 4). The schema module is bundled with esbuild, packages
 * kept external so they resolve from the app's node_modules, then imported.
 * Throws if the module can't be bundled/evaluated or isn't a Zod 4 schema.
 */
export async function evaluateZodSchema(root: string, file: string, exportName: string, call = false): Promise<JsonSchema> {
  if (!existsSync(file)) throw new Error(`${file} is not on disk`);
  const { build } = await import('esbuild');
  const entry = [
    `import * as m from ${JSON.stringify(file)};`,
    `import { toJSONSchema } from 'zod';`,
    `const e = m[${JSON.stringify(exportName)}];`,
    // with `call`, the export is a schema factory: call it with no arguments
    call ? `const s = typeof e === 'function' ? e() : undefined;` : `const s = e;`,
    `if (!s || typeof s !== 'object' || !('_zod' in s)) throw new Error('not a Zod 4 schema');`,
    `export default toJSONSchema(s, { io: 'input', unrepresentable: 'any' });`,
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
