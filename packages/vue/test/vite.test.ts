import { cp, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import vue from '@vitejs/plugin-vue';
import { build, createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { frontdoor } from '../src/vite';

const here = import.meta.dirname;
let root: string;
let server: ViteDevServer | undefined;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'fd-vue-app-'));
  await cp(join(here, 'fixtures/app'), root, { recursive: true });
  await symlink(resolve(here, '../node_modules'), join(root, 'node_modules'), 'junction');
  const main = join(root, 'src/main.ts');
  await writeFile(main, (await readFile(main, 'utf8')).replace('../../../../src', resolve(here, '../src').replaceAll('\\', '/')));
});
afterAll(async () => {
  await server?.close();
  await rm(join(root, 'node_modules'), { force: true }).catch(() => undefined);
  await rm(root, { recursive: true, force: true });
});

test('a build tags templates and publishes the manifest', async () => {
  await build({ root, configFile: false, logLevel: 'silent', plugins: [vue(), frontdoor({ failOnUncovered: true })] });
  const manifest = JSON.parse(await readFile(join(root, 'dist/.well-known/frontdoor/manifest.json'), 'utf8')) as { app: { framework: string }; actions: { name: string; bindingId: string }[] };
  expect(manifest.app.framework).toBe('vue');
  expect(manifest.actions.map((a) => a.name).sort()).toEqual(['clear_list', 'remove_item']);
  const assets = await readdir(join(root, 'dist/assets'));
  const js = (await Promise.all(assets.map((f) => readFile(join(root, 'dist/assets', f), 'utf8')))).join('');
  for (const a of manifest.actions) expect(js).toContain(a.bindingId);
});

test('in dev, tags survive an edit, also in files that were not edited', async () => {
  server = await createServer({ root, configFile: false, logLevel: 'silent', plugins: [vue(), frontdoor()], server: { port: 0, ws: false } });
  await server.listen();
  const load = async (url: string) => (await server!.transformRequest(url))?.code ?? '';
  const template = async () => {
    const main = await load('/src/Home.vue');
    const sub = /\/src\/Home\.vue\?vue&type=template[^"']*/.exec(main)?.[0];
    return main + (sub ? await load(sub) : '');
  };
  const id = /"?data-fd-id"?: "(fd-\w+)"/;
  const before = id.exec(await template())?.[1];
  expect(before).toBeDefined();
  expect(await load('/src/Item.vue')).toMatch(id);

  const file = join(root, 'src/Home.vue');
  const next = (await readFile(file, 'utf8')).replace('<main>', '<main>\n    <h1>Groceries</h1>');
  await writeFile(file, next);
  await expect.poll(async () => (await template()).includes('Groceries'), { timeout: 15_000 }).toBe(true);
  expect(id.exec(await template())?.[1]).toBe(before);
});
