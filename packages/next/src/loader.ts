import { transformNextModule } from './index';
import type { NextFrontdoorOptions } from './coordinator';

export interface LoaderOptions {
  root?: string;
  options?: NextFrontdoorOptions;
}

export interface LoaderContext {
  resourcePath: string;
  rootContext?: string;
  async(): (err: Error | null, content?: string, sourceMap?: unknown) => void;
  getOptions?: () => LoaderOptions;
}

/**
 * Webpack & Turbopack pre-transform JSX loader for `@front-door/next`.
 * Injects `data-fd-id` and `data-fd-key` attributes onto interactive JSX elements
 * before SWC compiles JSX, preserving `'use client'` / `'use server'` directives and line numbers.
 */
export default function frontdoorNextLoader(this: LoaderContext, source: string, inputSourceMap?: unknown): void {
  const callback = this.async();
  const id = this.resourcePath.split('?')[0]!.replaceAll('\\', '/');
  if (id.includes('/node_modules/') || !/\.[jt]sx$/.test(id)) {
    callback(null, source, inputSourceMap);
    return;
  }

  const opts = typeof this.getOptions === 'function' ? this.getOptions() : {};
  const root = opts.root ?? this.rootContext ?? process.cwd();
  const fdOptions = opts.options ?? {};

  transformNextModule(root, fdOptions, id, source)
    .then((transformed) => {
      if (!transformed) {
        callback(null, source, inputSourceMap);
      } else {
        callback(null, transformed.code, transformed.map);
      }
    })
    .catch((err: unknown) => {
      callback(err instanceof Error ? err : new Error(String(err)));
    });
}
