import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { flattenPages } from '../src/module';

const pkg = resolve(import.meta.dirname, '..');
const nuxi = join(pkg, 'node_modules/nuxt/bin/nuxt.mjs');
const env = { ...process.env, NUXT_TELEMETRY_DISABLED: '1', NODE_ENV: '' };
let root: string;
let server: ChildProcess | undefined;
let dev: ChildProcess | undefined;

// Runs the built module, like an app would (`turbo run test` builds first).
beforeAll(async () => {
  root = await mkdtemp(join(pkg, '.fixture-'));
  await cp(join(pkg, 'test/fixtures/app'), root, { recursive: true });
});
afterAll(async () => {
  server?.kill();
  dev?.kill();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const freePort = () =>
  new Promise<number>((done) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address() as { port: number };
      s.close(() => done(port));
    });
  });

test('nested pages keep the pages around them', () => {
  const pages = flattenPages(
    [
      { path: '/', file: '/p/index.vue', name: 'index' },
      { path: '/users', file: '/p/users.vue', children: [{ path: '', file: '/p/users/index.vue', name: 'users' }, { path: ':id()', file: '/p/users/[id].vue', name: 'users-id' }] },
    ],
    () => ['/app.vue'],
  );
  expect(pages.map((p) => [p.path, p.files])).toEqual([
    ['/', ['/app.vue', '/p/index.vue']],
    ['/users', ['/app.vue', '/p/users.vue', '/p/users/index.vue']],
    ['/users/:id()', ['/app.vue', '/p/users.vue', '/p/users/[id].vue']],
  ]);
});

test('a page with an optional parameter has two addresses', () => {
  const pages = flattenPages([{ path: '/shop/:category?', file: '/p/shop/[[category]].vue', name: 'shop-category' }], () => []);
  expect(pages.map((p) => [p.path, p.name])).toEqual([
    ['/shop', undefined],
    ['/shop/:category?', 'shop-category'],
  ]);
});

test('a build tags server and client alike and publishes the manifest', async () => {
  await promisify(execFile)(process.execPath, [nuxi, 'build', root], { env, maxBuffer: 1 << 26 });
  const manifest = JSON.parse(await readFile(join(root, '.output/public/.well-known/frontdoor/manifest.json'), 'utf8')) as {
    app: { framework: string };
    routes: { path: string; title?: string }[];
    actions: { name: string; bindingId: string; route?: string }[];
  };
  expect(manifest.app.framework).toBe('nuxt');
  expect(manifest.routes.map((r) => r.path).sort()).toEqual(['/', '/orders/:id']);
  expect(manifest.routes.find((r) => r.path === '/orders/:id')?.title).toBe('Order');
  expect(manifest.actions.map((a) => a.name).sort()).toEqual(['add_to_cart', 'drop_line', 'go_to_first_order', 'go_to_home']);

  const dir = join(root, '.output/public/_nuxt');
  const js = (await Promise.all((await readdir(dir)).filter((f) => f.endsWith('.js')).map((f) => readFile(join(dir, f), 'utf8')))).join('');
  const id = manifest.actions.find((a) => a.name === 'add_to_cart')!.bindingId;
  expect(js).toContain(id);

  const port = await freePort();
  server = spawn(process.execPath, [join(root, '.output/server/index.mjs')], { env: { ...env, PORT: String(port), HOST: '127.0.0.1' }, stdio: 'ignore' });
  const get = (path: string) => fetch(`http://127.0.0.1:${port}${path}`).then(async (r) => (r.ok ? r.text() : `HTTP ${r.status}`), () => '');
  await expect.poll(() => get('/'), { timeout: 20_000 }).toContain(`data-fd-id="${id}"`);
  expect(await get('/orders/1')).toContain('data-fd-key="a"');
  expect(await get('/.well-known/frontdoor/manifest.json')).toContain('"add_to_cart"');
}, 180_000);

test('in dev, pages are tagged and the manifest follows edits', async () => {
  const port = await freePort();
  dev = spawn(process.execPath, [nuxi, 'dev', root, '--no-fork', '--port', String(port), '--host', '127.0.0.1'], { env: { ...env, CI: '1' }, stdio: 'ignore' });
  const get = (path: string) => fetch(`http://127.0.0.1:${port}${path}`, { headers: { accept: path === '/' ? 'text/html' : 'application/json' } }).then((r) => r.text(), () => '');
  await expect.poll(() => get('/'), { timeout: 60_000, interval: 500 }).toMatch(/data-fd-id="fd-\w+"/);
  expect(await get('/.well-known/frontdoor/manifest.json')).toContain('"add_to_cart"');
  const page = join(root, 'app/pages/index.vue');
  await writeFile(page, (await readFile(page, 'utf8')).replace('Add to cart', 'Buy now'));
  await expect.poll(() => get('/.well-known/frontdoor/manifest.json'), { timeout: 20_000, interval: 300 }).toContain('"buy_now"');
}, 120_000);
