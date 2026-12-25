import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { applyInjections, toPosix, type FrontdoorOptions } from '@front-door/adapter-kit/compiler';
import { compile } from 'svelte/compiler';
import { analyzeSvelte } from '../src/compiler';

/** Analyze an app given as files under `src/`. */
export async function analyze(files: Record<string, string>, options: FrontdoorOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), 'fd-svelte-'));
  try {
    for (const [name, code] of Object.entries(files)) {
      const file = join(root, 'src', name);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, code);
    }
    // Schemas are evaluated with the app's own zod.
    await symlink(resolve(import.meta.dirname, '../node_modules'), join(root, 'node_modules'), 'junction').catch(() => undefined);
    const result = await analyzeSvelte(root, options);
    const tagged = (name: string) => applyInjections(files[name]!, `${toPosix(root)}/src/${name}`, result.injections)?.code ?? files[name]!;
    // What is injected must be valid Svelte.
    for (const name of Object.keys(files)) if (name.endsWith('.svelte')) compile(tagged(name), { generate: 'client' });
    const tool = (name: string) => result.manifest.actions.find((a) => a.name === name);
    const errors = result.diagnostics.filter((d) => d.level !== 'info').map((d) => d.message);
    return { ...result, tagged, tool, errors, names: result.manifest.actions.map((a) => a.name).sort() };
  } finally {
    await rm(join(root, 'node_modules'), { force: true }).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
}

/** One page with this markup and script. */
export const page = (markup: string, script = '') => ({ 'routes/+page.svelte': `<script lang="ts">\n${script}\n</script>\n\n${markup}\n` });
export const PAGE = 'routes/+page.svelte';
