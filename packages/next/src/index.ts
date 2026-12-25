import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeProject, applyInjections, toPosix, type AnalysisResult, type TransformedModule } from '@front-door/compiler';
import {
  COVERAGE_REPORT_FILENAME,
  NEXT_CACHE_DIR,
  NEXT_DEFAULT_SRC_DIRS,
  clearNextAnalysisCache,
  ensureNextAnalysis,
  normalizeNextOptions,
  writeNextArtifacts,
  type NextFrontdoorOptions,
} from './coordinator';

export const PACKAGE_NAME = '@front-door/next';

export {
  COVERAGE_REPORT_FILENAME,
  NEXT_CACHE_DIR,
  NEXT_DEFAULT_SRC_DIRS,
  clearNextAnalysisCache,
  ensureNextAnalysis,
  normalizeNextOptions,
  writeNextArtifacts,
  type NextFrontdoorOptions,
};

// Minimal structural NextConfig typing so callers using Next 15 or 16 never hit version-skewed type clashes.
export interface NextWebpackContext {
  dir: string;
  dev: boolean;
  isServer: boolean;
  nextRuntime?: 'nodejs' | 'edge';
  [key: string]: unknown;
}

export interface NextConfigLike {
  webpack?: (config: Record<string, unknown>, context: NextWebpackContext) => Record<string, unknown>;
  turbopack?: Record<string, unknown>;
  [key: string]: unknown;
}

export type NextConfigInput<T extends NextConfigLike = NextConfigLike> =
  | T
  | ((phase: string, ctx: { defaultConfig: NextConfigLike }) => T | Promise<T>);

/** Resolve the bundled CommonJS Webpack/Turbopack loader path (`dist/loader.cjs`). */
export function resolveNextLoaderPath(): string {
  let here: string;
  try {
    here = dirname(fileURLToPath(import.meta.url));
  } catch {
    here = __dirname;
  }
  const inSameDir = resolve(here, 'loader.cjs');
  if (existsSync(inSameDir)) return inSameDir;
  const inDist = resolve(here, '..', 'dist', 'loader.cjs');
  if (existsSync(inDist)) return inDist;
  return inSameDir;
}

/** Programmatically analyze a Next.js project (App Router and/or Pages Router) and return the full AnalysisResult. */
export async function analyzeNextProject(root: string, options: NextFrontdoorOptions = {}): Promise<AnalysisResult> {
  return analyzeProject(root, normalizeNextOptions(options));
}

/** Run cached project analysis and return injected JSX code + sourcemap for a single module. */
export async function transformNextModule(
  root: string,
  options: NextFrontdoorOptions,
  id: string,
  source: string,
): Promise<TransformedModule | null> {
  const normalizedId = toPosix(id);
  const result = await ensureNextAnalysis(root, options, normalizedId, source, true);
  return applyInjections(source, normalizedId, result.injections);
}

/** Whether the project's Next.js reads the top-level `turbopack` config (15.3 and later). Next.js 16 builds with it by default. */
function readsTurbopackConfig(root: string): boolean {
  try {
    const file = createRequire(join(root, 'package.json')).resolve('next/package.json');
    const { version } = JSON.parse(readFileSync(file, 'utf8')) as { version: string };
    const [major = 0, minor = 0] = version.split('.').map(Number);
    return major > 15 || (major === 15 && minor >= 3);
  } catch {
    return false;
  }
}

function applyFrontdoorToConfig<T extends NextConfigLike>(baseConfig: T, options: NextFrontdoorOptions): T {
  const root = resolve(options.root ?? process.cwd());
  const loaderPath = resolveNextLoaderPath();
  const userWebpack = baseConfig.webpack;

  const nextOut: NextConfigLike = {
    ...baseConfig,
    webpack(config: Record<string, unknown>, context: NextWebpackContext) {
      const projectDir = resolve(options.root ?? context.dir ?? root);
      const mod = (config.module ?? {}) as { rules?: unknown[] };
      mod.rules = mod.rules ?? [];
      mod.rules.unshift({
        test: /\.[jt]sx$/,
        exclude: /node_modules/,
        enforce: 'pre',
        use: [
          {
            loader: loaderPath,
            options: {
              root: projectDir,
              options,
            },
          },
        ],
      });
      config.module = mod;

      const res = (config.resolve ?? {}) as { alias?: Record<string, string> };
      res.alias = {
        ...(res.alias ?? {}),
        '@front-door/next/manifest': resolve(projectDir, NEXT_CACHE_DIR, 'manifest.mjs'),
      };
      config.resolve = res;

      const plugins = ((config.plugins as unknown[]) ?? []);
      plugins.push({
        apply(compiler: { hooks?: { beforeCompile?: { tapPromise: (name: string, fn: () => Promise<void>) => void } } }) {
          compiler.hooks?.beforeCompile?.tapPromise('FrontdoorNextPlugin', async () => {
            await ensureNextAnalysis(projectDir, options);
          });
        },
      });
      config.plugins = plugins;

      return typeof userWebpack === 'function' ? userWebpack(config, context) : config;
    },
  };

  if (options.turbopack ?? (baseConfig.turbopack !== undefined || readsTurbopackConfig(root))) {
    const existingTurbo = (baseConfig.turbopack ?? {}) as {
      rules?: Record<string, unknown>;
      resolveAlias?: Record<string, string>;
    };
    const loaderEntry = {
      loaders: [
        {
          loader: loaderPath,
          options: { root, options },
        },
      ],
    };
    nextOut.turbopack = {
      ...existingTurbo,
      rules: {
        '*.tsx': loaderEntry,
        '*.jsx': loaderEntry,
        ...(existingTurbo.rules ?? {}),
      },
      resolveAlias: {
        '@front-door/next/manifest': `./${NEXT_CACHE_DIR}/manifest.mjs`,
        ...(existingTurbo.resolveAlias ?? {}),
      },
    };
  }

  return nextOut as T;
}

/**
 * Wrap a Next.js config (`next.config.{js,mjs,ts}`) with Frontdoor build-time extraction,
 * JSX `data-fd-id` / `data-fd-key` attribute injection, and `/.well-known/frontdoor/*` + `ai-catalog.json` output.
 */
export function withFrontdoor<T extends NextConfigLike = NextConfigLike>(
  nextConfig: NextConfigInput<T> = {} as T,
  options: NextFrontdoorOptions = {},
): NextConfigInput<T> {
  if (typeof nextConfig === 'function') {
    return async (phase: string, ctx: { defaultConfig: NextConfigLike }) => {
      const resolved = await nextConfig(phase, ctx);
      return applyFrontdoorToConfig(resolved, options);
    };
  }
  return applyFrontdoorToConfig(nextConfig, options);
}
