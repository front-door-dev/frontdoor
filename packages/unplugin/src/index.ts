import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createUnplugin, type UnpluginInstance } from 'unplugin';
import { AI_CATALOG_PATH, generateAiCatalog, MANIFEST_PATH } from '@front-door/core';
import {
  analyzeProject,
  applyInjections,
  toPosix,
  type AnalysisResult,
  type FrontdoorOptions,
  type ImportAlias,
} from '@front-door/compiler';

export const PACKAGE_NAME = '@front-door/unplugin';
export const MANIFEST_MODULE_ID = 'virtual:frontdoor/manifest';
export const ALT_MANIFEST_MODULE_ID = 'frontdoor:manifest';
/** What the manifest import becomes in webpack, which reads `virtual:` as a URL scheme and never asks a plugin to resolve it. */
const PLAIN_MANIFEST_ID = 'frontdoor-virtual-manifest';
const RESOLVED_MANIFEST_ID = '\0' + MANIFEST_MODULE_ID;
export const COVERAGE_REPORT_FILENAME = 'frontdoor-coverage.json';

export interface FrontdoorUnpluginOptions extends FrontdoorOptions {
  /** Project root directory (auto-detected from Webpack/Rspack/Vite context when omitted). */
  root?: string;
}

export interface RsbuildFrontdoorPlugin {
  name: string;
  setup(api: {
    context?: { rootPath?: string };
    modifyRspackConfig: (fn: (config: { plugins?: unknown[] }) => void) => void;
  }): void;
}

export interface CracoFrontdoorPlugin {
  plugin: {
    overrideWebpackConfig(ctx: {
      webpackConfig: { plugins?: unknown[] };
      context?: { paths?: { appPath?: string } };
      pluginOptions?: FrontdoorUnpluginOptions;
    }): unknown;
  };
  options?: FrontdoorUnpluginOptions;
}

interface CompilerLike {
  options: {
    context?: string;
    resolve?: { alias?: Record<string, string | false | string[]> };
  };
  webpack?: {
    sources?: { RawSource: new (s: string) => unknown };
    Compilation?: { PROCESS_ASSETS_STAGE_ADDITIONS?: number };
  };
  hooks: {
    thisCompilation: {
      tap(
        name: string,
        cb: (compilation: {
          emitAsset?: (file: string, source: unknown) => void;
          getAsset?: (file: string) => unknown;
          hooks?: {
            processAssets?: {
              tapPromise: (opts: { name: string; stage?: number }, fn: () => Promise<void>) => void;
            };
          };
        }) => void,
      ): void;
    };
  };
}

const isManifestId = (id: string) => id === RESOLVED_MANIFEST_ID || id.endsWith(MANIFEST_MODULE_ID) || id.endsWith(ALT_MANIFEST_MODULE_ID);
const cleanId = (id: string) => toPosix(id.split('?')[0]!);

function extractRecordAliases(aliasObj: Record<string, string | false | string[]> | undefined): ImportAlias[] {
  if (!aliasObj) return [];
  const out: ImportAlias[] = [];
  for (const [find, replacement] of Object.entries(aliasObj)) {
    if (typeof replacement === 'string') {
      out.push({ find: find.replace(/\$$/, ''), replacement });
    }
  }
  return out;
}

export const baseUnplugin: UnpluginInstance<FrontdoorUnpluginOptions | undefined, false> = createUnplugin(
  (rawOptions = {}) => {
    let root = toPosix(resolve(rawOptions.root ?? process.cwd()));
    let bundlerAliases: ImportAlias[] = [];
    let result: AnalysisResult | undefined;
    let analyzing: Promise<AnalysisResult> | undefined;

    const ensureAnalyzed = (force = false): Promise<AnalysisResult> => {
      if (!analyzing || force) {
        const prev = analyzing ?? Promise.resolve(undefined);
        analyzing = prev
          .catch(() => undefined)
          .then(async () => {
            result = await analyzeProject(root, rawOptions, { aliases: bundlerAliases });
            return result;
          });
      }
      return analyzing;
    };

    const catalogJson = () => JSON.stringify(generateAiCatalog(result!.manifest, { origin: rawOptions.origin }), null, 2);
    const manifestJson = () => JSON.stringify(result!.manifest, null, 2);
    const coverageJson = () => JSON.stringify(result!.coverage, null, 2);

    const attachCompilerAssets = (compiler: CompilerLike) => {
      if (!rawOptions.root && compiler.options.context) {
        root = toPosix(resolve(compiler.options.context));
      }
      bundlerAliases = extractRecordAliases(compiler.options.resolve?.alias);

      compiler.hooks.thisCompilation.tap('FrontdoorUnpluginAssets', (compilation) => {
        const RawSource = compiler.webpack?.sources?.RawSource;
        const makeSource = (text: string) =>
          RawSource
            ? new RawSource(text)
            : { source: () => text, size: () => Buffer.byteLength(text, 'utf8') };

        const emitIfMissing = (name: string, text: string) => {
          if (typeof compilation.getAsset === 'function' && compilation.getAsset(name)) return;
          compilation.emitAsset?.(name, makeSource(text));
        };

        if (compilation.hooks?.processAssets?.tapPromise) {
          const stage = compiler.webpack?.Compilation?.PROCESS_ASSETS_STAGE_ADDITIONS;
          compilation.hooks.processAssets.tapPromise(
            { name: 'FrontdoorUnpluginAssets', ...(stage !== undefined ? { stage } : {}) },
            async () => {
              await ensureAnalyzed();
              if (!result) return;
              emitIfMissing(AI_CATALOG_PATH.slice(1), catalogJson());
              emitIfMissing(MANIFEST_PATH.slice(1), manifestJson());
              if (rawOptions.coverageReport !== false) {
                emitIfMissing(COVERAGE_REPORT_FILENAME, coverageJson());
              }
            },
          );
        }
      });
    };

    return {
      name: 'frontdoor',
      enforce: 'pre',

      async buildStart() {
        const r = await ensureAnalyzed(true);
        if (typeof rawOptions.coverageReport === 'string') {
          const outPath = resolve(root, rawOptions.coverageReport);
          await mkdir(dirname(outPath), { recursive: true });
          await writeFile(outPath, coverageJson(), 'utf8');
        }
        const ctx = this as unknown as { warn?: (m: string) => void; error?: (m: string) => never };
        const fail = (msg: string): never => {
          if (typeof ctx.error === 'function') return ctx.error(msg);
          throw new Error(msg);
        };
        const warn = (msg: string) => {
          if (typeof ctx.warn === 'function') ctx.warn(msg);
          else console.warn(msg);
        };
        for (const d of r.diagnostics) {
          const msg = `[frontdoor] ${d.message}${d.source ? ` (${d.source.file}:${d.source.line})` : ''}`;
          if (d.level === 'error' && rawOptions.strict) fail(msg);
          else if (d.level !== 'info') warn(msg);
        }
        if (rawOptions.failOnUncovered && r.coverage.uncovered.length > 0) {
          fail(`[frontdoor] Coverage check failed: ${r.coverage.uncovered.length} uncovered interactive element(s).`);
        }
      },

      resolveId(id) {
        if (id === MANIFEST_MODULE_ID || id === ALT_MANIFEST_MODULE_ID || id === PLAIN_MANIFEST_ID) {
          return RESOLVED_MANIFEST_ID;
        }
        return null;
      },

      // Without this, bundlers send every file through the load hook, HTML templates included.
      loadInclude: isManifestId,

      async load(id) {
        if (!isManifestId(id)) return null;
        const r = await ensureAnalyzed();
        // Any source file can change the manifest, so a dev server rebuilds it with them.
        const native = this.getNativeBuildContext?.() as { loaderContext?: { addDependency(file: string): void } } | undefined;
        for (const file of [...r.project.modules.keys()].map((f) => resolve(f))) {
          // On Rspack, `addWatchFile` starts a new build but doesn't rebuild this module.
          if (native?.loaderContext) native.loaderContext.addDependency(file);
          else this.addWatchFile(file);
        }
        return [
          `const manifest = ${JSON.stringify(r.manifest)};`,
          'export default manifest;',
          'export function subscribe() { return () => {}; }',
        ].join('\n');
      },

      transformInclude(id) {
        const cleaned = cleanId(id);
        return !cleaned.includes('/node_modules/') && /\.[jt]sx$/.test(cleaned);
      },

      async transform(code, rawId) {
        const id = cleanId(rawId);
        let r = await ensureAnalyzed();
        const known = r.project.modules.get(id);
        if (!known) return null;
        if (known.code !== code) {
          r = await ensureAnalyzed(true);
          const fresh = r.project.modules.get(id);
          if (!fresh || fresh.code !== code) return null;
        }
        return applyInjections(code, id, r.injections);
      },

      vite: {
        configResolved(config) {
          if (!rawOptions.root) root = toPosix(resolve(config.root));
        },
        generateBundle() {
          if (!result) return;
          this.emitFile({ type: 'asset', fileName: AI_CATALOG_PATH.slice(1), source: catalogJson() });
          this.emitFile({ type: 'asset', fileName: MANIFEST_PATH.slice(1), source: manifestJson() });
          if (rawOptions.coverageReport !== false) {
            this.emitFile({ type: 'asset', fileName: COVERAGE_REPORT_FILENAME, source: coverageJson() });
          }
        },
      },

      rollup: {
        generateBundle() {
          if (!result) return;
          this.emitFile({ type: 'asset', fileName: AI_CATALOG_PATH.slice(1), source: catalogJson() });
          this.emitFile({ type: 'asset', fileName: MANIFEST_PATH.slice(1), source: manifestJson() });
          if (rawOptions.coverageReport !== false) {
            this.emitFile({ type: 'asset', fileName: COVERAGE_REPORT_FILENAME, source: coverageJson() });
          }
        },
      },

      webpack(compiler) {
        compiler.hooks.normalModuleFactory.tap('FrontdoorUnplugin', (factory) => {
          factory.hooks.beforeResolve.tap('FrontdoorUnplugin', (data) => {
            if (data.request === MANIFEST_MODULE_ID || data.request === ALT_MANIFEST_MODULE_ID) data.request = PLAIN_MANIFEST_ID;
          });
        });
        attachCompilerAssets(compiler as unknown as CompilerLike);
      },

      rspack(compiler) {
        attachCompilerAssets(compiler as unknown as CompilerLike);
      },

      esbuild: {
        setup(build) {
          const outdir = build.initialOptions.outdir
            ? resolve(root, build.initialOptions.outdir)
            : build.initialOptions.outfile
              ? dirname(resolve(root, build.initialOptions.outfile))
              : undefined;
          if (!outdir) return;
          build.onEnd(async () => {
            const r = await ensureAnalyzed();
            const catPath = resolve(outdir, AI_CATALOG_PATH.slice(1));
            const manPath = resolve(outdir, MANIFEST_PATH.slice(1));
            await Promise.all([mkdir(dirname(catPath), { recursive: true }), mkdir(dirname(manPath), { recursive: true })]);
            await Promise.all([
              writeFile(catPath, JSON.stringify(generateAiCatalog(r.manifest, { origin: rawOptions.origin }), null, 2), 'utf8'),
              writeFile(manPath, JSON.stringify(r.manifest, null, 2), 'utf8'),
              ...(rawOptions.coverageReport !== false
                ? [writeFile(resolve(outdir, COVERAGE_REPORT_FILENAME), JSON.stringify(r.coverage, null, 2), 'utf8')]
                : []),
            ]);
          });
        },
      },
    };
  },
);

/** Zero-config Rsbuild plugin preset (`rsbuild.config.ts`: `plugins: [frontdoor.rsbuild()]`). */
export function frontdoorRsbuild(options: FrontdoorUnpluginOptions = {}): RsbuildFrontdoorPlugin {
  return {
    name: 'frontdoor:rsbuild',
    setup(api) {
      const root = options.root ?? api.context?.rootPath;
      api.modifyRspackConfig((config) => {
        config.plugins ??= [];
        config.plugins.push(baseUnplugin.rspack({ ...options, ...(root ? { root } : {}) }));
      });
    },
  };
}

/** Zero-config CRACO / legacy Create React App preset (`craco.config.js`: `plugins: [frontdoor.craco()]`). */
export function frontdoorCraco(options: FrontdoorUnpluginOptions = {}): CracoFrontdoorPlugin {
  return {
    plugin: {
      overrideWebpackConfig({ webpackConfig, context, pluginOptions }) {
        const merged = { ...options, ...pluginOptions };
        const root = merged.root ?? context?.paths?.appPath;
        webpackConfig.plugins ??= [];
        webpackConfig.plugins.push(baseUnplugin.webpack({ ...merged, ...(root ? { root } : {}) }));
        return webpackConfig;
      },
    },
    options,
  };
}

export type FrontdoorUnplugin = typeof baseUnplugin & {
  rsbuild: typeof frontdoorRsbuild;
  craco: typeof frontdoorCraco;
};

export const frontdoor: FrontdoorUnplugin = Object.assign(baseUnplugin, {
  rsbuild: frontdoorRsbuild,
  craco: frontdoorCraco,
});

export default frontdoor;
