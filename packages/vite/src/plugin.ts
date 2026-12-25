import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { Plugin, ResolvedConfig, ViteDevServer } from 'vite';
import { AI_CATALOG_PATH, generateAiCatalog, MANIFEST_PATH } from '@front-door/core';
import {
  analyzeProject,
  applyInjections,
  toPosix,
  type AnalysisResult,
  type FrontdoorOptions,
  type ImportAlias,
} from '@front-door/compiler';

export const COVERAGE_REPORT_FILENAME = 'frontdoor-coverage.json';
export const COVERAGE_PATH = '/.well-known/frontdoor/coverage.json';

/** The app's own `resolve.alias` entries (Vite adds internal `/@vite/…` ones). */
function userAliases(c: ResolvedConfig): ImportAlias[] {
  const all = Array.isArray(c.resolve?.alias) ? (c.resolve.alias as { find: string | RegExp; replacement: unknown }[]) : [];
  return all.filter((a) => typeof a.replacement === 'string' && !String(a.find).includes('@vite')).map((a) => ({ find: a.find, replacement: a.replacement as string }));
}

export const MANIFEST_MODULE_ID = 'virtual:frontdoor/manifest';
const RESOLVED_MANIFEST_ID = '\0' + MANIFEST_MODULE_ID;
/** Custom HMR event carrying the new manifest whenever extraction output changes in dev. */
export const FRONTDOOR_HMR_EVENT = 'frontdoor:update';
const SOURCE_RE = /\.(tsx?|jsx?|mts|mjs)$/;

const cleanId = (id: string) => toPosix(id.split('?')[0]!);

/**
 * Frontdoor Vite plugin: compiles a React app's routes, forms and actions into
 * the Frontdoor IR at build time (before minification), tags interactive
 * elements with `data-fd-id`, and publishes the manifest and ai-catalog.
 */
export function frontdoor(options: FrontdoorOptions = {}): Plugin {
  let root = toPosix(process.cwd());
  let config: ResolvedConfig | undefined;
  let result: AnalysisResult | undefined;
  let analyzing: Promise<AnalysisResult | undefined> | undefined;
  let server: ViteDevServer | undefined;

  /** Serialized re-analysis; notifies the dev server when the manifest actually changed. */
  const analyze = (): Promise<AnalysisResult | undefined> => {
    const prev = analyzing ?? Promise.resolve(undefined);
    analyzing = prev
      .catch(() => undefined)
      .then(async () => {
        const before = result ? JSON.stringify(result.manifest) : undefined;
        result = await analyzeProject(root, options, { aliases: config ? userAliases(config) : [] });
        if (server && before !== undefined && before !== JSON.stringify(result.manifest)) notify(server, result);
        return result;
      });
    return analyzing;
  };

  const notify = (srv: ViteDevServer, r: AnalysisResult) => {
    const mod = srv.moduleGraph.getModuleById(RESOLVED_MANIFEST_ID);
    if (mod) srv.moduleGraph.invalidateModule(mod);
    srv.ws.send({ type: 'custom', event: FRONTDOOR_HMR_EVENT, data: r.manifest });
    srv.config.logger.info(`[frontdoor] manifest updated: ${r.manifest.routes.length} routes, ${r.manifest.actions.length} actions`, { timestamp: true });
  };

  const catalogJson = () => JSON.stringify(generateAiCatalog(result!.manifest, { origin: options.origin }), null, 2);
  const manifestJson = () => JSON.stringify(result!.manifest, null, 2);
  const coverageJson = () => JSON.stringify(result!.coverage, null, 2);

  return {
    name: 'frontdoor',
    enforce: 'pre',

    configResolved(c) {
      config = c;
      root = toPosix(c.root);
    },

    async buildStart() {
      const r = (await analyze())!;
      if (typeof options.coverageReport === 'string') {
        const outPath = resolve(root, options.coverageReport);
        await mkdir(dirname(outPath), { recursive: true });
        await writeFile(outPath, coverageJson(), 'utf8');
      }
      for (const d of r.diagnostics) {
        const msg = `[frontdoor] ${d.message}${d.source ? ` (${d.source.file}:${d.source.line})` : ''}`;
        if (d.level === 'error' && options.strict) this.error(msg);
        else if (d.level === 'info' && typeof this.info === 'function') this.info(msg);
        else this.warn(msg);
      }
      if (options.failOnUncovered && r.coverage.uncovered.length > 0) {
        this.error(`[frontdoor] Coverage check failed: ${r.coverage.uncovered.length} uncovered interactive element(s).`);
      }
    },

    resolveId(id) {
      return id === MANIFEST_MODULE_ID ? RESOLVED_MANIFEST_ID : null;
    },

    async load(id) {
      if (id !== RESOLVED_MANIFEST_ID) return null;
      await analyzing;
      return [
        `const manifest = ${JSON.stringify(result?.manifest)};`,
        'export default manifest;',
        'const listeners = new Set();',
        '/** Live manifest updates in dev (pass to <FrontdoorProvider subscribe>). */',
        'export function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }',
        `if (import.meta.hot) import.meta.hot.on(${JSON.stringify(FRONTDOOR_HMR_EVENT)}, (m) => { for (const l of listeners) l(m); });`,
      ].join('\n');
    },

    async transform(code, rawId) {
      const id = cleanId(rawId);
      if (!/\.[jt]sx$/.test(id)) return null;
      await analyzing;
      if (!result) return null;
      const known = result.project.modules.get(id);
      if (!known) return null;
      // Source changed since the last analysis (e.g. dev edit): re-analyze so offsets and ids match.
      if (known.code !== code) {
        await analyze();
        const fresh = result.project.modules.get(id);
        if (!fresh || fresh.code !== code) return null;
      }
      return applyInjections(code, id, result.injections);
    },

    generateBundle() {
      if (!result || config?.build.ssr) return;
      this.emitFile({ type: 'asset', fileName: AI_CATALOG_PATH.slice(1), source: catalogJson() });
      this.emitFile({ type: 'asset', fileName: MANIFEST_PATH.slice(1), source: manifestJson() });
      if (options.coverageReport !== false) {
        this.emitFile({ type: 'asset', fileName: COVERAGE_REPORT_FILENAME, source: coverageJson() });
      }
    },

    configureServer(srv) {
      server = srv;
      const srcRoots = (options.srcDirs ?? ['src']).map((d) => `${root}/${d}/`);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onFs = (file: string) => {
        const f = toPosix(file);
        if (!SOURCE_RE.test(f) || !srcRoots.some((r) => f.startsWith(r)) || f.includes('/node_modules/')) return;
        clearTimeout(timer);
        timer = setTimeout(() => void analyze(), 60);
      };
      srv.watcher.on('add', onFs);
      srv.watcher.on('change', onFs);
      srv.watcher.on('unlink', onFs);
      srv.middlewares.use(async (req, res, next) => {
        const path = req.url?.split('?')[0];
        if (path !== AI_CATALOG_PATH && path !== MANIFEST_PATH && path !== COVERAGE_PATH && path !== `/${COVERAGE_REPORT_FILENAME}`) return next();
        await analyzing;
        if (!result) return next();
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(path === AI_CATALOG_PATH ? catalogJson() : path === MANIFEST_PATH ? manifestJson() : coverageJson());
      });
    },
  };
}
