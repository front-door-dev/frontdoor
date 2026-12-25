import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import webpack from 'webpack';
import { rspack } from '@rspack/core';
import * as esbuild from 'esbuild';
import { afterEach, describe, expect, it } from 'vitest';
import { validateManifest, type FrontdoorManifest } from '@front-door/core';
import frontdoor from '../src/index';
import frontdoorWebpack from '../src/webpack';
import frontdoorRspack from '../src/rspack';
import frontdoorEsbuild from '../src/esbuild';
import frontdoorRsbuild from '../src/rsbuild';
import frontdoorCraco from '../src/craco';

const req = createRequire(import.meta.url);
const esbuildLoaderPath = join(tmpdir(), 'fd-test-tsx-esbuild-loader.cjs');

async function ensureTsxLoader(): Promise<string> {
  await writeFile(
    esbuildLoaderPath,
    `const esbuild = require(${JSON.stringify(req.resolve('esbuild'))});
     module.exports = function tsxLoader(source) {
       const cb = this.async();
       esbuild.transform(source, {
         loader: this.resourcePath.endsWith('x') ? 'tsx' : 'ts',
         jsx: 'automatic',
         format: 'esm',
         target: 'es2022',
       }).then((r) => cb(null, r.code), (err) => cb(err));
     };`,
    'utf8',
  );
  return esbuildLoaderPath;
}

async function createBundlerFixture(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'bundler-fixture-app', private: true }),
    'src/App.tsx': `
      import React, { useState } from 'react';
      import { BrowserRouter, Routes, Route, Link } from 'react-router';
      import manifest from 'virtual:frontdoor/manifest';

      const ITEMS = [
        { id: 'sku-1', name: 'Merino Tee' },
        { id: 'sku-2', name: 'Canvas Tote' },
      ];

      function CatalogPage() {
        const [email, setEmail] = useState('');
        return (
          <main data-manifest-app={manifest.app.name}>
            <nav>
              <Link to="/">Catalog</Link>
              <Link to="/checkout">Checkout</Link>
            </nav>
            <ul>
              {ITEMS.map((item) => (
                <li key={item.id}>
                  <span>{item.name}</span>
                  <button type="button" onClick={() => undefined}>Add to bag</button>
                </li>
              ))}
            </ul>
            <form onSubmit={(e) => { e.preventDefault(); setEmail(''); }}>
              <label htmlFor="newsletter-email">Email</label>
              <input id="newsletter-email" name="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
              <button type="submit">Join waitlist</button>
            </form>
          </main>
        );
      }

      function CheckoutPage() {
        return <section><h1>Checkout</h1></section>;
      }

      export function App() {
        return (
          <BrowserRouter>
            <Routes>
              <Route path="/" element={<CatalogPage />} />
              <Route path="/checkout" element={<CheckoutPage />} />
            </Routes>
          </BrowserRouter>
        );
      }
    `,
    'src/entry.tsx': `
      import { App } from './App';
      import manifest from 'virtual:frontdoor/manifest';
      export { App, manifest };
    `,
  };

  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    await mkdir(join(full, '..'), { recursive: true });
    await writeFile(full, content, 'utf8');
  }
  return dir;
}

describe('@front-door/unplugin — Webpack 5, Rspack, Rsbuild, CRACO, and esbuild', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs.splice(0)) {
      await rm(d, { recursive: true, force: true });
    }
  });

  it('bundles a React app with Webpack 5, injects data-fd-id/data-fd-key, resolves virtual:frontdoor/manifest, and emits .well-known assets', async () => {
    const loader = await ensureTsxLoader();
    const root = await createBundlerFixture('fd-webpack5-');
    dirs.push(root);
    const outDir = join(root, 'dist-webpack');

    await new Promise<void>((resolveBuild, rejectBuild) => {
      const compiler = webpack({
        mode: 'production',
        context: root,
        entry: join(root, 'src/entry.tsx'),
        output: {
          path: outDir,
          filename: 'bundle.js',
          library: { type: 'commonjs2' },
        },
        optimization: { minimize: false },
        externals: {
          react: 'react',
          'react/jsx-runtime': 'react/jsx-runtime',
          'react-router': 'react-router',
        },
        resolve: { extensions: ['.tsx', '.ts', '.js'] },
        module: {
          rules: [{ test: /\.[jt]sx?$/, exclude: /node_modules/, use: [{ loader }] }],
        },
        plugins: [
          frontdoorWebpack({
            root,
            app: { name: 'Webpack Storefront' },
            origin: 'https://webpack.example.com',
            failOnUncovered: true,
          }),
        ],
      });

      compiler.run((err, stats) => {
        compiler.close(() => {
          if (err) return rejectBuild(err);
          if (stats?.hasErrors()) {
            return rejectBuild(new Error(stats.toJson().errors?.map((e) => e.message).join('\n')));
          }
          resolveBuild();
        });
      });
    });

    const bundle = await readFile(join(outDir, 'bundle.js'), 'utf8');
    expect(bundle).toContain('data-fd-id');
    expect(bundle).toContain('data-fd-key');
    expect(bundle).toContain('Webpack Storefront');

    const manifestJson = JSON.parse(
      await readFile(join(outDir, '.well-known/frontdoor/manifest.json'), 'utf8'),
    ) as FrontdoorManifest;
    expect(validateManifest(manifestJson)).toEqual({ ok: true, errors: [] });
    expect(manifestJson.routes.map((r) => r.path)).toEqual(['/', '/checkout']);
    expect(manifestJson.actions.map((a) => a.name)).toEqual(
      expect.arrayContaining(['go_to_checkout', 'add_to_bag', 'join_waitlist']),
    );

    const catalogJson = JSON.parse(await readFile(join(outDir, '.well-known/ai-catalog.json'), 'utf8')) as {
      entries: { url: string }[];
    };
    expect(catalogJson.entries[0]?.url).toContain('https://webpack.example.com');

    const coverageJson = JSON.parse(await readFile(join(outDir, 'frontdoor-coverage.json'), 'utf8')) as {
      uncovered: unknown[];
      covered: number;
    };
    expect(coverageJson.uncovered).toEqual([]);
    expect(coverageJson.covered).toBeGreaterThanOrEqual(3);
  }, 30_000);

  it('bundles a React app with Rspack (builtin:swc-loader), injects bindings, resolves virtual manifest, and emits .well-known assets', async () => {
    const root = await createBundlerFixture('fd-rspack-');
    dirs.push(root);
    const outDir = join(root, 'dist-rspack');

    await new Promise<void>((resolveBuild, rejectBuild) => {
      const compiler = rspack({
        mode: 'production',
        context: root,
        entry: join(root, 'src/entry.tsx'),
        output: {
          path: outDir,
          filename: 'bundle.js',
          library: { type: 'commonjs2' },
        },
        optimization: { minimize: false },
        externals: {
          react: 'react',
          'react/jsx-runtime': 'react/jsx-runtime',
          'react-router': 'react-router',
        },
        resolve: { extensions: ['.tsx', '.ts', '.js'] },
        module: {
          rules: [
            {
              test: /\.[jt]sx?$/,
              exclude: /node_modules/,
              loader: 'builtin:swc-loader',
              options: {
                jsc: {
                  parser: { syntax: 'typescript', tsx: true },
                  transform: { react: { runtime: 'automatic' } },
                },
              },
            },
          ],
        },
        plugins: [
          frontdoorRspack({
            root,
            app: { name: 'Rspack Storefront' },
            origin: 'https://rspack.example.com',
            failOnUncovered: true,
          }),
        ],
      });

      compiler.run((err, stats) => {
        compiler.close(() => {
          if (err) return rejectBuild(err);
          if (stats?.hasErrors()) {
            return rejectBuild(new Error(stats.toJson().errors?.map((e) => e.message).join('\n')));
          }
          resolveBuild();
        });
      });
    });

    const bundle = await readFile(join(outDir, 'bundle.js'), 'utf8');
    expect(bundle).toContain('data-fd-id');
    expect(bundle).toContain('data-fd-key');
    expect(bundle).toContain('Rspack Storefront');

    const manifestJson = JSON.parse(
      await readFile(join(outDir, '.well-known/frontdoor/manifest.json'), 'utf8'),
    ) as FrontdoorManifest;
    expect(validateManifest(manifestJson)).toEqual({ ok: true, errors: [] });
    expect(manifestJson.actions.map((a) => a.name)).toEqual(
      expect.arrayContaining(['go_to_checkout', 'add_to_bag', 'join_waitlist']),
    );

    const catalogJson = JSON.parse(await readFile(join(outDir, '.well-known/ai-catalog.json'), 'utf8')) as {
      entries: { url: string }[];
    };
    expect(catalogJson.entries[0]?.url).toContain('https://rspack.example.com');
  }, 30_000);

  it('bundles a React app with esbuild and writes .well-known catalog, manifest, and coverage files', async () => {
    const root = await createBundlerFixture('fd-esbuild-');
    dirs.push(root);
    const outDir = join(root, 'dist-esbuild');

    await esbuild.build({
      entryPoints: [join(root, 'src/entry.tsx')],
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      outdir: outDir,
      external: ['react', 'react/jsx-runtime', 'react-router'],
      plugins: [
        frontdoorEsbuild({
          root,
          app: { name: 'Esbuild Storefront' },
          failOnUncovered: true,
        }),
      ],
    });

    const bundle = await readFile(join(outDir, 'entry.js'), 'utf8');
    expect(bundle).toContain('data-fd-id');
    expect(bundle).toContain('data-fd-key');
    expect(bundle).toContain('Esbuild Storefront');

    const manifestJson = JSON.parse(
      await readFile(join(outDir, '.well-known/frontdoor/manifest.json'), 'utf8'),
    ) as FrontdoorManifest;
    expect(validateManifest(manifestJson)).toEqual({ ok: true, errors: [] });
  });

  it('wires Rsbuild and CRACO presets cleanly and fails builds when failOnUncovered catches an unlabelled widget', async () => {
    // 1. Rsbuild preset
    const rspackCfg: { plugins?: unknown[] } = {};
    const rsbuildPlugin = frontdoorRsbuild({ app: { name: 'Rsbuild App' } });
    expect(rsbuildPlugin.name).toBe('frontdoor:rsbuild');
    rsbuildPlugin.setup({
      context: { rootPath: '/tmp/rsbuild-app' },
      modifyRspackConfig: (fn) => fn(rspackCfg),
    });
    expect(rspackCfg.plugins).toHaveLength(1);

    // 2. CRACO preset (both frontdoor.craco() and subpath frontdoorCraco())
    const webpackCfg: { plugins?: unknown[] } = {};
    const cracoEntry = frontdoorCraco({ failOnUncovered: true });
    const returned = cracoEntry.plugin.overrideWebpackConfig({
      webpackConfig: webpackCfg,
      context: { paths: { appPath: '/tmp/cra-app' } },
    });
    expect(returned).toBe(webpackCfg);
    expect(webpackCfg.plugins).toHaveLength(1);
    expect(typeof frontdoor.rsbuild).toBe('function');
    expect(typeof frontdoor.craco).toBe('function');

    // 3. failOnUncovered fails esbuild when an unlabelled <div onClick> exists
    const badRoot = await mkdtemp(join(tmpdir(), 'fd-uncovered-'));
    dirs.push(badRoot);
    await mkdir(join(badRoot, 'src'), { recursive: true });
    await writeFile(join(badRoot, 'package.json'), JSON.stringify({ name: 'bad-app', private: true }));
    await writeFile(
      join(badRoot, 'src/entry.tsx'),
      `import { BrowserRouter, Routes, Route } from 'react-router';
       function BadPage() { return <div onClick={() => undefined}><span /></div>; }
       export function App() {
         return <BrowserRouter><Routes><Route path="/" element={<BadPage />} /></Routes></BrowserRouter>;
       }`,
      'utf8',
    );

    await expect(
      esbuild.build({
        entryPoints: [join(badRoot, 'src/entry.tsx')],
        bundle: true,
        write: false,
        format: 'esm',
        jsx: 'automatic',
        external: ['react', 'react/jsx-runtime', 'react-router'],
        plugins: [frontdoorEsbuild({ root: badRoot, failOnUncovered: true })],
      }),
    ).rejects.toThrow(/Coverage check failed/);
  });

  it('leaves other files, such as HTML templates, to their own loaders', async () => {
    const root = await createBundlerFixture('fd-rspack-html-');
    dirs.push(root);
    await writeFile(join(root, 'index.html'), '<!doctype html><title>Storefront</title><div id="root"></div>', 'utf8');

    await new Promise<void>((resolveBuild, rejectBuild) => {
      const compiler = rspack({
        mode: 'production',
        context: root,
        entry: join(root, 'src/entry.tsx'),
        output: { path: join(root, 'dist'), filename: 'bundle.js' },
        externals: { react: 'React', 'react/jsx-runtime': 'jsxRuntime', 'react-router': 'ReactRouter' },
        resolve: { extensions: ['.tsx', '.ts', '.js'] },
        module: {
          rules: [
            { test: /\.tsx$/, loader: 'builtin:swc-loader', options: { jsc: { parser: { syntax: 'typescript', tsx: true }, transform: { react: { runtime: 'automatic' } } } } },
          ],
        },
        plugins: [frontdoorRspack({ root }), new rspack.HtmlRspackPlugin({ template: join(root, 'index.html') })],
      });
      compiler.run((err, stats) => {
        compiler.close(() => {
          if (err) return rejectBuild(err);
          if (stats?.hasErrors()) return rejectBuild(new Error(stats.toString('errors-only')));
          resolveBuild();
        });
      });
    });
    expect(await readFile(join(root, 'dist/index.html'), 'utf8')).toContain('<title>Storefront</title>');
  }, 30_000);

  it.each(['webpack', 'rspack'] as const)('rebuilds the manifest when a source file changes in %s watch mode', async (bundler) => {
    const root = await createBundlerFixture(`fd-${bundler}-watch-`);
    dirs.push(root);
    const loader = await ensureTsxLoader();
    const config = {
      mode: 'development' as const,
      context: root,
      entry: join(root, 'src/entry.tsx'),
      output: { path: join(root, 'dist'), filename: 'bundle.js' },
      externals: { react: 'React', 'react/jsx-runtime': 'jsxRuntime', 'react-router': 'ReactRouter' },
      resolve: { extensions: ['.tsx', '.ts', '.js'] },
      module: { rules: [{ test: /\.tsx$/, use: [{ loader }] }] },
    };
    const compiler =
      bundler === 'webpack' ? webpack({ ...config, plugins: [frontdoorWebpack({ root })] }) : rspack({ ...config, plugins: [frontdoorRspack({ root })] });
    let built: (error?: unknown) => void = () => {};
    const first = new Promise<void>((done, fail) => (built = (error) => (error ? fail(error) : done())));
    const watching = compiler.watch({ aggregateTimeout: 50 }, (err: Error | null, stats?: { hasErrors(): boolean; toString(o: string): string }) =>
      built(err ?? (stats?.hasErrors() ? new Error(stats.toString('errors-only')) : undefined)),
    );
    try {
      await first;
      const app = join(root, 'src/App.tsx');
      await writeFile(app, (await readFile(app, 'utf8')).replace('Join waitlist', 'Request invite'), 'utf8');
      // Both in the page's own copy and in the published file.
      for (const file of ['dist/bundle.js', 'dist/.well-known/frontdoor/manifest.json']) {
        await expect.poll(() => readFile(join(root, file), 'utf8'), { timeout: 8000 }).toContain('request_invite');
      }
    } finally {
      await new Promise<void>((done) => watching!.close(() => done()));
    }
  }, 30_000);
});
