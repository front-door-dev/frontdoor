import type { Plugin } from 'vite';
import { createAdapterPlugin } from '@front-door/adapter-kit/vite';
import type { FrontdoorOptions } from '@front-door/adapter-kit/compiler';
import { analyzeVue, type VueAppContext } from './compiler';

export type { CoverageReport, ExpectedMiss, FrontdoorOptions } from '@front-door/adapter-kit/compiler';

/**
 * Frontdoor for Vue 3 and Vite. Compiles routes, templates and forms into tools at build time, tags the
 * elements behind them, and publishes the manifest. Add it before or after `vue()`:
 *
 * ```ts
 * export default defineConfig({ plugins: [vue(), frontdoor()] });
 * ```
 */
export function frontdoor(options: FrontdoorOptions = {}, context: () => Omit<VueAppContext, 'aliases'> | Promise<Omit<VueAppContext, 'aliases'>> = () => ({})): Plugin {
  return createAdapterPlugin(
    {
      components: /\.vue$/,
      srcDirs: options.srcDirs ?? ['src'],
      analyze: async (root, { aliases }) => analyzeVue(root, options, { ...(await context()), aliases }),
    },
    options,
  );
}
