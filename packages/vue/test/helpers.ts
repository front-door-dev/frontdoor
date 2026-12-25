import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { applyInjections, toPosix, type FrontdoorOptions } from '@front-door/adapter-kit/compiler';
import { analyzeVue, type VueAppContext } from '../src/compiler';

/** Analyze an app given as files under `src/`. */
export async function analyze(files: Record<string, string>, options: FrontdoorOptions = {}, context: VueAppContext | ((root: string) => VueAppContext) = {}) {
  const root = await mkdtemp(join(tmpdir(), 'fd-vue-'));
  try {
    for (const [name, code] of Object.entries(files)) {
      const file = join(root, 'src', name);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, code);
    }
    // Schemas are evaluated with the app's own zod.
    await symlink(resolve(import.meta.dirname, '../node_modules'), join(root, 'node_modules'), 'junction').catch(() => undefined);
    const result = await analyzeVue(root, options, { aliases: [{ find: '@', replacement: `${toPosix(root)}/src` }], ...(typeof context === 'function' ? context(toPosix(root)) : context) });
    const tagged = (name: string) => applyInjections(files[name]!, `${toPosix(root)}/src/${name}`, result.injections)?.code ?? files[name]!;
    const tool = (name: string) => result.manifest.actions.find((a) => a.name === name);
    const errors = result.diagnostics.filter((d) => d.level !== 'info').map((d) => d.message);
    return { ...result, tagged, tool, errors, names: result.manifest.actions.map((a) => a.name).sort() };
  } finally {
    await rm(join(root, 'node_modules'), { force: true }).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
}

/** One routed page with this template and `<script setup>`. */
export const page = (template: string, script = '') => ({
  'router.ts': `import { createRouter, createWebHistory } from 'vue-router';\nimport Page from './Page.vue';\nexport const router = createRouter({ history: createWebHistory(), routes: [{ path: '/', component: Page }] });`,
  'Page.vue': `<script setup lang="ts">\n${script}\n</script>\n\n<template>\n${template}\n</template>\n`,
});
