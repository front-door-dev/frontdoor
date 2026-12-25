import type { Plugin } from 'vite';
import { createAdapterPlugin } from '@front-door/adapter-kit/vite';
import type { FrontdoorOptions } from '@front-door/adapter-kit/compiler';
import { analyzeSvelte } from './compiler';

export type { CoverageReport, ExpectedMiss, FrontdoorOptions } from '@front-door/adapter-kit/compiler';

export interface SvelteKitOptions extends FrontdoorOptions {
  /** Folder with the routes, relative to the root. Set it when `kit.files.routes` is. Default `src/routes`. */
  routesDir?: string;
}

/**
 * Frontdoor for SvelteKit. Compiles routes, components and form actions into tools at build time, tags the
 * elements behind them, and publishes the manifest:
 *
 * ```ts
 * export default defineConfig({ plugins: [frontdoor(), sveltekit()] });
 * ```
 */
export function frontdoor(options: SvelteKitOptions = {}): Plugin {
  return createAdapterPlugin(
    {
      components: /\.svelte$/,
      srcDirs: options.srcDirs ?? ['src'],
      analyze: (root, { aliases }) => analyzeSvelte(root, options, { aliases, ...(options.routesDir ? { routesDir: options.routesDir } : {}) }),
    },
    options,
  );
}
