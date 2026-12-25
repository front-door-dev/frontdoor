import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { defineConfig } from 'tsup';

/**
 * The CLI only accepts flags (`--port`, `--watch`) that a builder's own schema lists, so ours are Angular's
 * schemas plus `frontdoor`. Unknown options stay allowed: Angular's schema checks them again at run time.
 */
async function writeSchemas(): Promise<void> {
  const angular = dirname(createRequire(import.meta.url).resolve('@angular/build/package.json'));
  const read = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as { properties: Record<string, unknown> };
  for (const name of ['application', 'dev-server']) {
    const schema = await read(join(angular, 'src/builders', name, 'schema.json'));
    const properties = name === 'application' ? { ...schema.properties, frontdoor: await read('schemas/frontdoor.json') } : schema.properties;
    await writeFile(`dist/builders/${name}.schema.json`, JSON.stringify({ ...schema, properties, additionalProperties: true }, null, 2));
  }
}

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    'compiler/index': 'src/compiler/index.ts',
    'builders/application': 'src/builders/application.ts',
    'builders/dev-server': 'src/builders/dev-server.ts',
    'builders/worker': 'src/builders/worker.ts',
  },
  format: 'esm',
  dts: { entry: { index: 'src/index.ts', 'compiler/index': 'src/compiler/index.ts' } },
  clean: true,
  sourcemap: true,
  // Each builder stays in dist/builders, next to the worker it starts.
  splitting: false,
  tsconfig: 'tsconfig.build.json',
  onSuccess: writeSchemas,
});
