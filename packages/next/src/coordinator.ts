import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { AI_CATALOG_PATH, generateAiCatalog, MANIFEST_PATH } from '@front-door/core';
import { analyzeProject, toPosix, type AnalysisResult, type FrontdoorOptions } from '@front-door/compiler';

export const NEXT_DEFAULT_SRC_DIRS = ['app', 'pages', 'src', 'components', 'lib', 'actions'];
export const NEXT_CACHE_DIR = '.next/cache/frontdoor';
export const COVERAGE_REPORT_FILENAME = 'frontdoor-coverage.json';

export interface NextFrontdoorOptions extends FrontdoorOptions {
  /** Project root directory. Defaults to Next.js `dir` / `process.cwd()`. */
  root?: string;
  /** Emit `public/.well-known/{ai-catalog.json,frontdoor/manifest.json}`. Default true. */
  writePublic?: boolean;
  /** Configure `turbopack.rules` in addition to Webpack loaders. Default true on Next.js 15.3 and later. */
  turbopack?: boolean;
}

interface CacheEntry {
  promise: Promise<AnalysisResult>;
  latestResult?: AnalysisResult;
}

const GLOBAL_CACHE_KEY = Symbol.for('frontdoor.next.analysis.cache');

function getAnalysisCache(): Map<string, CacheEntry> {
  const g = globalThis as typeof globalThis & { [GLOBAL_CACHE_KEY]?: Map<string, CacheEntry> };
  if (!g[GLOBAL_CACHE_KEY]) g[GLOBAL_CACHE_KEY] = new Map();
  return g[GLOBAL_CACHE_KEY];
}

export function normalizeNextOptions(options: NextFrontdoorOptions = {}): NextFrontdoorOptions {
  return {
    ...options,
    srcDirs: options.srcDirs ?? NEXT_DEFAULT_SRC_DIRS,
    app: { framework: 'next', ...options.app },
  };
}

export function checkNextDiagnostics(
  result: AnalysisResult,
  options: NextFrontdoorOptions,
  logger: { warn: (msg: string) => void; info?: (msg: string) => void } = console,
): void {
  for (const d of result.diagnostics) {
    const msg = `[frontdoor] ${d.message}${d.source ? ` (${d.source.file}:${d.source.line})` : ''}`;
    if (d.level === 'error' && options.strict) {
      throw new Error(msg);
    } else if (d.level === 'info') {
      (logger.info ?? logger.warn)(msg);
    } else {
      logger.warn(msg);
    }
  }
  if (options.failOnUncovered && result.coverage.uncovered.length > 0) {
    const details = result.coverage.uncovered.map((u) => `  - <${u.element}> ${u.reason} (${u.file}:${u.line})`).join('\n');
    throw new Error(`[frontdoor] Coverage check failed: ${result.coverage.uncovered.length} uncovered interactive element(s).\n${details}`);
  }
}

export async function writeNextArtifacts(rawRoot: string, result: AnalysisResult, options: NextFrontdoorOptions = {}): Promise<void> {
  const root = resolve(rawRoot);
  const manifestJson = JSON.stringify(result.manifest, null, 2) + '\n';
  const catalogJson = JSON.stringify(generateAiCatalog(result.manifest, { origin: options.origin }), null, 2) + '\n';
  const coverageJson = JSON.stringify(result.coverage, null, 2) + '\n';

  const cacheDir = resolve(root, NEXT_CACHE_DIR);
  await mkdir(cacheDir, { recursive: true });
  await Promise.all([
    writeFile(resolve(cacheDir, 'manifest.json'), manifestJson, 'utf8'),
    writeFile(resolve(cacheDir, 'manifest.mjs'), `const manifest = ${JSON.stringify(result.manifest)};\nexport default manifest;\n`, 'utf8'),
  ]);

  if (options.writePublic !== false) {
    const pubManifest = resolve(root, 'public', MANIFEST_PATH.slice(1));
    const pubCatalog = resolve(root, 'public', AI_CATALOG_PATH.slice(1));
    await Promise.all([mkdir(dirname(pubManifest), { recursive: true }), mkdir(dirname(pubCatalog), { recursive: true })]);
    await Promise.all([writeFile(pubManifest, manifestJson, 'utf8'), writeFile(pubCatalog, catalogJson, 'utf8')]);
    if (options.coverageReport !== false) {
      await writeFile(resolve(dirname(pubManifest), 'coverage.json'), coverageJson, 'utf8');
    }
  }

  if (typeof options.coverageReport === 'string') {
    const covPath = resolve(root, options.coverageReport);
    await mkdir(dirname(covPath), { recursive: true });
    await writeFile(covPath, coverageJson, 'utf8');
  } else if (options.coverageReport !== false) {
    const nextDir = resolve(root, '.next');
    await mkdir(nextDir, { recursive: true });
    await writeFile(resolve(nextDir, COVERAGE_REPORT_FILENAME), coverageJson, 'utf8');
  }
}

/**
 * Analyze a Next.js project once per build (or re-analyze on dev file edits),
 * write cache/public manifest + ai-catalog + coverage artifacts, and enforce diagnostics.
 */
export async function ensureNextAnalysis(
  rawRoot: string,
  rawOptions: NextFrontdoorOptions = {},
  changedFile?: string,
  changedCode?: string,
  silent = false,
): Promise<AnalysisResult> {
  const root = toPosix(resolve(rawRoot));
  const options = normalizeNextOptions(rawOptions);
  const key = `${root}::${JSON.stringify({
    srcDirs: options.srcDirs,
    origin: options.origin,
    strict: options.strict,
    failOnUncovered: options.failOnUncovered,
    expectedMisses: options.expectedMisses,
    coverageReport: options.coverageReport,
    writePublic: options.writePublic,
    app: options.app,
  })}`;

  const cache = getAnalysisCache();
  const existing = cache.get(key);
  if (existing) {
    const prev = await existing.promise;
    if (!changedFile || changedCode === undefined) return prev;
    const mod = prev.project.modules.get(toPosix(changedFile));
    if (mod && mod.code === changedCode) return prev;
  }

  const run = (async () => {
    const res = await analyzeProject(root, options);
    if (!silent) {
      checkNextDiagnostics(res, options, {
        warn: (m) => console.warn(m),
        info: () => undefined,
      });
    } else if (options.failOnUncovered && res.coverage.uncovered.length > 0) {
      checkNextDiagnostics(res, options, { warn: () => undefined, info: () => undefined });
    }
    await writeNextArtifacts(root, res, options);
    return res;
  })();

  const entry: CacheEntry = { promise: run };
  cache.set(key, entry);
  try {
    const res = await run;
    entry.latestResult = res;
    return res;
  } catch (err) {
    cache.delete(key);
    throw err;
  }
}

export function clearNextAnalysisCache(): void {
  getAnalysisCache().clear();
}
