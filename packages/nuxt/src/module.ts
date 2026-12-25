import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { addDevServerHandler, addPlugin, addVitePlugin, createResolver, defineNuxtModule } from '@nuxt/kit';
import type { NuxtModule, NuxtPage } from '@nuxt/schema';
import { defineEventHandler, setResponseHeader } from 'h3';
import { outputFiles, toPosix, writeCoverageReport, writeOutput, type FrontdoorOptions } from '@front-door/adapter-kit/compiler';
import { createAdapterPlugin } from '@front-door/adapter-kit/vite';
import { analyzeVue, type Page, type VueAnalysis } from '@front-door/vue/compiler';

export type ModuleOptions = FrontdoorOptions;

/** Pages with the components around them: `app.vue`, the layout, and parent pages. */
export function flattenPages(pages: readonly NuxtPage[], around: (page: NuxtPage) => string[], base = '', parents: string[] = []): Page[] {
  return pages.flatMap((p): Page[] => {
    if (p.redirect && !p.file) return [];
    const path = p.path.startsWith('/') ? p.path : `${base}/${p.path}`.replace(/\/$/, '') || '/';
    const files = [...parents, ...(p.file ? [p.file] : [])];
    const children = flattenPages(p.children ?? [], around, path, files);
    // `shop/[[category]].vue` is also the page at `/shop`.
    const optional = /\/:[^/]+\?$/.test(path) ? path.replace(/\/[^/]+$/, '') || '/' : undefined;
    // A parent's own URL belongs to its index page, if it has one.
    const own = p.file && !(p.children ?? []).some((c) => c.path === '' || c.path === p.path);
    const { title } = pageMeta(p);
    const at = [...around(p), ...files];
    return [...(own ? [...(optional ? [{ path: optional, files: at, ...(title ? { title } : {}) }] : []), { path, files: at, ...(p.name ? { name: String(p.name) } : {}), ...(title ? { title } : {}) }] : []), ...children.map((c) => (parents.length || !p.file ? c : { ...c, files: c.files.includes(p.file) ? c.files : [p.file, ...c.files] }))];
  });
}

/** `definePageMeta({ layout: 'admin', title: 'Users' })`. Nuxt itself reads it only after the pages are resolved. */
function pageMeta(page: NuxtPage): { layout: string | false; title?: string } {
  let code = '';
  try {
    code = page.file ? readFileSync(page.file, 'utf8') : '';
  } catch {
    // Deleted since: the next analysis won't have it.
  }
  const meta = /definePageMeta\(\s*\{[\s\S]*?\}\s*\)/.exec(code)?.[0] ?? '';
  const text = (key: string): string | undefined => {
    const known = page.meta?.[key];
    return typeof known === 'string' ? known : new RegExp(`\\b${key}\\s*:\\s*(['"])((?:(?!\\1).)+)\\1`).exec(meta)?.[2];
  };
  const title = text('title');
  const none = page.meta?.layout === false || /\blayout\s*:\s*false\b/.test(meta);
  return { layout: none ? false : (text('layout') ?? 'default'), ...(title ? { title } : {}) };
}

const module: NuxtModule<ModuleOptions> = defineNuxtModule<ModuleOptions>({
  meta: { name: '@front-door/nuxt', configKey: 'frontdoor', compatibility: { nuxt: '^4.0.0' } },
  setup(options, nuxt) {
    const { resolve } = createResolver(import.meta.url);
    const root = nuxt.options.rootDir;
    const inRoot = (dir: string) => toPosix(relative(root, dir)) || '.';
    const srcDirs = options.srcDirs ?? [...new Set([inRoot(nuxt.options.srcDir), ...(nuxt.options.srcDir === root ? [] : ['shared'])])];

    // --- what Nuxt knows and the code doesn't say ---
    let pages: NuxtPage[] = [];
    let layouts: Record<string, string> = {};
    let shell: string | undefined;
    const components = new Map<string, string>();
    const autoImports = new Map<string, { file: string; name: string }>();
    nuxt.hook('pages:resolved', (resolved) => void (pages = resolved));
    nuxt.hook('app:resolve', (app) => {
      shell = app.mainComponent ?? undefined;
      layouts = Object.fromEntries(Object.values(app.layouts).map((l) => [l.name, l.file]));
    });
    nuxt.hook('components:extend', (all) => {
      for (const c of all) {
        if (!c.filePath.endsWith('.vue') || c.filePath.includes('node_modules')) continue;
        components.set(c.pascalName, c.filePath);
        components.set(`Lazy${c.pascalName}`, c.filePath);
      }
    });
    nuxt.hook('imports:context', (context) => {
      nuxt.hook('build:before', async () => {
        for (const i of await context.getImports()) if (/^([A-Za-z]:)?[\\/]/.test(i.from) && !i.from.includes('node_modules')) autoImports.set(i.as ?? i.name, { file: toPosix(i.from), name: i.name });
      });
    });

    let last: VueAnalysis | undefined;
    const analyze = async () => {
      const around = (p: NuxtPage) => {
        const layout = pageMeta(p).layout;
        return [shell, layout ? layouts[layout] : undefined].filter((f): f is string => !!f);
      };
      last = await analyzeVue(
        root,
        { ...options, srcDirs },
        {
          framework: 'nuxt',
          aliases: Object.entries(nuxt.options.alias).map(([find, replacement]) => ({ find, replacement: toPosix(replacement) })),
          components,
          autoImports,
          // An app without a `pages` folder is one page.
          pages: pages.length || !shell ? flattenPages(pages, around) : [{ path: '/', files: [shell] }],
        },
      );
      return last;
    };

    addVitePlugin(() => createAdapterPlugin({ components: /\.vue$/, srcDirs: srcDirs.map((d) => join(root, d)), analyze, publish: false }, { ...options, coverageReport: false }));
    addPlugin({ src: resolve('./runtime/plugin.client.js'), mode: 'client' });
    nuxt.options.build.transpile.push('@front-door/nuxt', '@front-door/vue', '@front-door/adapter-kit', '@front-door/core');

    // --- the published files: static assets in a build, served live in dev ---
    nuxt.hook('nitro:build:public-assets', async (nitro) => {
      const result = last ?? (await analyze());
      await writeOutput(nitro.options.output.publicDir, result, options);
      await writeCoverageReport(root, result, options);
    });
    if (nuxt.options.dev)
      for (const route of ['/.well-known', '/frontdoor-coverage.json'])
        addDevServerHandler({
          route,
          handler: defineEventHandler(async (event) => {
            const path = event.node.req.originalUrl?.split('?')[0] ?? '';
            const body = outputFiles(last ?? (await analyze()), options).get(path);
            if (body === undefined) return undefined;
            setResponseHeader(event, 'Content-Type', 'application/json; charset=utf-8');
            setResponseHeader(event, 'Access-Control-Allow-Origin', '*');
            return body;
          }),
        });
  },
});

export default module;
