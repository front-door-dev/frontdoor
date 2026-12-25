import { isAbsolute } from 'node:path';
import type { HmrContext, Plugin, ResolvedConfig, ViteDevServer } from 'vite';
import { AI_CATALOG_PATH, MANIFEST_PATH } from '@front-door/core';
import { applyInjections, toPosix, type FrontdoorOptions, type ImportAlias } from '@front-door/compiler';
import {
  COVERAGE_PATH,
  COVERAGE_REPORT_FILENAME,
  formatDiagnostic,
  FRONTDOOR_HMR_EVENT,
  MANIFEST_MODULE_ID,
  outputFiles,
  uncoveredError,
  writeCoverageReport,
  type AppAnalysis,
} from '../compiler';

const RESOLVED_MANIFEST_ID = `\0${MANIFEST_MODULE_ID}`;

/** An analysis together with the source of every file it can tag, as it was analyzed. */
export interface TaggedAnalysis extends AppAnalysis {
  sources: ReadonlyMap<string, string>;
}

export interface AdapterPlugin {
  /** Files whose templates are tagged, e.g. `/\.vue$/`. */
  components: RegExp;
  /** Folders to watch in dev, absolute or relative to the root. */
  srcDirs: readonly string[];
  analyze(root: string, context: { aliases: ImportAlias[] }): Promise<TaggedAnalysis>;
  /** Add the published files to the client bundle (default). False when the framework puts them in place itself. */
  publish?: boolean;
}

const SCRIPT = /\.([mc]?[jt]s|[jt]sx)$/;

/** The app's own `resolve.alias` entries (Vite adds internal `/@vite/…` ones). */
function userAliases(c: ResolvedConfig): ImportAlias[] {
  const all = c.resolve.alias as readonly { find: string | RegExp; replacement: unknown }[];
  return all.filter((a) => typeof a.replacement === 'string' && !String(a.find).includes('@vite')).map((a) => ({ find: a.find, replacement: a.replacement as string }));
}

/** The Vite plugin shared by adapters for single-file components (Vue, Svelte). */
export function createAdapterPlugin(adapter: AdapterPlugin, options: FrontdoorOptions): Plugin {
  let root = toPosix(process.cwd());
  let config: ResolvedConfig | undefined;
  let server: ViteDevServer | undefined;
  let result: TaggedAnalysis | undefined;
  let analyzing: Promise<TaggedAnalysis> | undefined;

  const tagsOf = (r: TaggedAnalysis | undefined, file: string) =>
    (r?.injections ?? [])
      .filter((i) => i.file === file)
      .map((i) => i.attr)
      .join('\n');

  /** Analyses run one after another; the dev server hears about a manifest that changed. */
  const analyze = (): Promise<TaggedAnalysis> => {
    analyzing = (analyzing ?? Promise.resolve(undefined))
      .catch(() => undefined)
      .then(async () => {
        const before = result;
        result = await adapter.analyze(root, { aliases: config ? userAliases(config) : [] });
        if (server && before && JSON.stringify(before.manifest) !== JSON.stringify(result.manifest)) notify(server, before, result);
        return result;
      });
    return analyzing;
  };

  const notify = (srv: ViteDevServer, before: TaggedAnalysis, now: TaggedAnalysis) => {
    const manifest = srv.moduleGraph.getModuleById(RESOLVED_MANIFEST_ID);
    if (manifest) srv.moduleGraph.invalidateModule(manifest);
    // An edit can rename a tool in another file. That file is still served with its old tags.
    for (const [file, code] of now.sources) {
      if (before.sources.get(file) !== code || tagsOf(before, file) === tagsOf(now, file)) continue;
      for (const mod of srv.moduleGraph.getModulesByFile(file) ?? []) void srv.reloadModule(mod);
    }
    srv.ws.send({ type: 'custom', event: FRONTDOOR_HMR_EVENT, data: now.manifest });
    srv.config.logger.info(`[frontdoor] manifest updated: ${now.manifest.routes.length} routes, ${now.manifest.actions.length} tools`, { timestamp: true });
  };

  /** Tag a component file. Analyzes again first if it changed since the last time. */
  const tag = async (file: string, code: string) => {
    await analyzing;
    if (!result?.sources.has(file)) return null;
    if (result.sources.get(file) !== code) await analyze();
    return result.sources.get(file) === code ? applyInjections(code, file, result.injections) : null;
  };

  return {
    name: 'frontdoor',
    enforce: 'pre',

    configResolved(c) {
      config = c;
      root = toPosix(c.root);
    },

    async buildStart() {
      const r = await analyze();
      await writeCoverageReport(root, r, options);
      for (const d of r.diagnostics) {
        if (d.level === 'error' && options.strict) this.error(formatDiagnostic(d));
        else if (d.level === 'info') this.info(formatDiagnostic(d));
        else this.warn(formatDiagnostic(d));
      }
      const uncovered = uncoveredError(r, options);
      if (uncovered) this.error(uncovered);
    },

    resolveId(id) {
      return id === MANIFEST_MODULE_ID ? RESOLVED_MANIFEST_ID : null;
    },

    async load(id) {
      if (id !== RESOLVED_MANIFEST_ID) return null;
      const r = await (analyzing ?? analyze());
      return [
        `const manifest = ${JSON.stringify(r.manifest)};`,
        'export default manifest;',
        'const listeners = new Set();',
        'export function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }',
        `if (import.meta.hot) import.meta.hot.on(${JSON.stringify(FRONTDOOR_HMR_EVENT)}, (m) => { for (const l of listeners) l(m); });`,
      ].join('\n');
    },

    transform: {
      // Before any other plugin, wherever this one is in the list: they must see the tags.
      order: 'pre',
      handler(code, id) {
        // `App.vue?vue&type=template` and the like are cut from the file that was already tagged.
        const [file, query] = id.split('?') as [string, string | undefined];
        if (!adapter.components.test(file) || (query && /(^|&)(vue|svelte|raw|url)\b/.test(query))) return null;
        return tag(toPosix(file), code);
      },
    },

    generateBundle() {
      if (!result || adapter.publish === false || this.environment?.config.consumer === 'server' || config?.build.ssr) return;
      for (const [path, source] of outputFiles(result, options)) this.emitFile({ type: 'asset', fileName: path.slice(1), source });
    },

    handleHotUpdate(ctx: HmrContext) {
      const file = toPosix(ctx.file);
      if (!adapter.components.test(file)) return;
      // Framework plugins read the file again to see what changed: show them the tagged version, like the one they have.
      const { read } = ctx;
      ctx.read = async () => {
        const code = await read();
        return (await tag(file, code))?.code ?? code;
      };
    },

    configureServer(srv) {
      server = srv;
      const dirs = adapter.srcDirs.map((d) => toPosix(isAbsolute(d) ? `${d}/` : `${root}/${d}/`).replace(/\/(\.?\/)+/g, '/'));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const changed = (path: string) => {
        const f = toPosix(path);
        if (!(SCRIPT.test(f) || adapter.components.test(f)) || f.includes('/node_modules/') || !dirs.some((d) => f.startsWith(d))) return;
        clearTimeout(timer);
        timer = setTimeout(() => void analyze().catch((e: Error) => srv.config.logger.error(`[frontdoor] ${e.message}`)), 60);
      };
      for (const event of ['add', 'change', 'unlink'] as const) srv.watcher.on(event, changed);
      srv.middlewares.use((req, res, next) => {
        const path = req.url?.split('?')[0];
        if (path !== AI_CATALOG_PATH && path !== MANIFEST_PATH && path !== COVERAGE_PATH && path !== `/${COVERAGE_REPORT_FILENAME}`) return next();
        void (analyzing ?? analyze())
          .then((r) => {
            const body = path === COVERAGE_PATH ? JSON.stringify(r.coverage, null, 2) : outputFiles(r, options).get(path);
            if (body === undefined) return next();
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Cache-Control', 'no-cache');
            res.end(body);
          })
          .catch(next);
      });
    },
  };
}
