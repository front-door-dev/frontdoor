import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { validateAiCatalog, validateManifest, type FrontdoorManifest } from '@front-door/core';
import { frontdoor } from '../src/index';
import { asset, buildFixture, chunkCode, MINI } from './helpers';

describe('build output', () => {
  it('emits /.well-known/ai-catalog.json and the manifest as assets', async () => {
    const out = await buildFixture({ origin: 'https://shop.example', representativeQueries: ['find boots under $100'] }, 'index.html');
    const catalog = asset(out, '.well-known/ai-catalog.json');
    expect(validateAiCatalog(catalog).errors).toEqual([]);
    expect(catalog.host.displayName).toBe('Mini Shop');
    expect(JSON.stringify(catalog)).toContain('https://shop.example/.well-known/frontdoor/manifest.json');
    expect(JSON.stringify(catalog)).toContain('find boots under $100');

    const manifest = asset(out, '.well-known/frontdoor/manifest.json') as FrontdoorManifest;
    expect(validateManifest(manifest).errors).toEqual([]);
    expect(manifest.actions.map((a) => a.name)).toContain('pay_now');
  });

  it('injects data-fd-id / data-fd-key into the shipped bundle (survives minification)', async () => {
    const out = await buildFixture({}, 'index.html');
    const code = chunkCode(out);
    const manifest = asset(out, '.well-known/frontdoor/manifest.json') as FrontdoorManifest;
    for (const a of manifest.actions) expect(code).toContain(a.bindingId);
    expect(code).toContain('data-fd-key');
    expect(code).not.toContain('data-frontdoor-ignore-me');
  });
});

describe('transform', () => {
  it('inserts attributes after the tag name with a high-res source map, and leaves other files alone', async () => {
    const p = frontdoor({ app: { name: 'Mini' } });
    const ctx = { warn() {}, error(m: string) { throw new Error(m); } };
    (p.configResolved as (c: { root: string }) => void).call(ctx, { root: MINI });
    await (p.buildStart as () => Promise<void>).call(ctx);
    const { readFile } = await import('node:fs/promises');
    const id = `${MINI.replaceAll('\\', '/')}/src/pages/PayPage.tsx`;
    const code = await readFile(id, 'utf8');
    const r = (await (p.transform as (c: string, id: string) => Promise<{ code: string; map: { mappings: string } } | null>).call(ctx, code, id))!;
    expect(r.code).toMatch(/<button data-fd-id="fd-[0-9a-z]+" type="button" data-frontdoor-confirm/);
    expect(r.map.mappings.length).toBeGreaterThan(0);
    const untouched = await (p.transform as (c: string, id: string) => Promise<unknown>).call(ctx, 'export const x = 1;', `${MINI}/src/data.ts`);
    expect(untouched).toBeNull();
  });
});

describe('dev server', () => {
  let server: ViteDevServer;
  let base: string;
  beforeAll(async () => {
    server = await createServer({ root: MINI, configFile: false, logLevel: 'silent', server: { port: 0, host: '127.0.0.1' }, plugins: [frontdoor({ app: { name: 'Mini Shop' } })] });
    await server.listen();
    const addr = server.httpServer!.address() as { port: number };
    base = `http://127.0.0.1:${addr.port}`;
  });
  afterAll(() => server.close());

  it('serves the catalog and manifest with JSON content type and CORS', async () => {
    const res = await fetch(`${base}/.well-known/ai-catalog.json`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(validateAiCatalog(await res.json()).errors).toEqual([]);
    const m = (await (await fetch(`${base}/.well-known/frontdoor/manifest.json`)).json()) as FrontdoorManifest;
    expect(m.routes.length).toBe(4);
  });
});
