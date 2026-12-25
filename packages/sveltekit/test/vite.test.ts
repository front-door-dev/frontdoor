import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, test } from 'vitest';

const run = promisify(execFile);
const here = import.meta.dirname;
const modules = resolve(here, '../node_modules');
let root: string;
/** SvelteKit works in the current folder, so it gets a process of its own. */
const node = (...args: string[]) => run(process.execPath, args, { cwd: root, maxBuffer: 1e8, env: { ...process.env, NODE_ENV: '', VITEST: '' } });

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'fd-sveltekit-app-'));
  await cp(join(here, 'fixtures/app'), root, { recursive: true });
  await mkdir(join(root, 'node_modules/@front-door'), { recursive: true });
  for (const name of ['svelte', 'vite', '@sveltejs']) await symlink(join(modules, name), join(root, 'node_modules', name), 'junction');
  await symlink(resolve(here, '..'), join(root, 'node_modules/@front-door/sveltekit'), 'junction');
});
afterAll(async () => {
  for (const name of ['svelte', 'vite', '@sveltejs', '@front-door/sveltekit']) await rm(join(root, 'node_modules', name), { force: true, recursive: false }).catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
});

const ids = (html: string) => [...html.matchAll(/<button data-fd-id="(fd-\w+)"/g)].map((m) => m[1]);

test('a build tags the server and the client alike, and publishes the manifest', async () => {
  await node(join(modules, 'vite/bin/vite.js'), 'build');
  const manifest = JSON.parse(await readFile(join(root, 'build/.well-known/frontdoor/manifest.json'), 'utf8')) as { app: { framework: string }; routes: { path: string }[]; actions: { name: string; kind: string; bindingId: string }[] };
  expect(manifest.app.framework).toBe('sveltekit');
  expect(manifest.routes.map((r) => r.path)).toEqual(['/', '/items']);
  expect(manifest.actions.map((a) => a.name).sort()).toEqual(['clear_list', 'go_to_all_items', 'remove_item']);
  const html = await readFile(join(root, 'build/index.html'), 'utf8');
  const client = join(root, 'build/_app/immutable');
  const js = (await Promise.all((await readdir(client, { recursive: true })).filter((f) => f.endsWith('.js')).map((f) => readFile(join(client, f), 'utf8')))).join('');
  for (const a of manifest.actions) {
    expect(html).toContain(a.bindingId);
    expect(js).toContain(a.bindingId);
  }
  expect(html).toContain('data-fd-key="milk"');
});

test('in dev, tags survive an edit', async () => {
  const { stdout } = await node('dev.mjs');
  const r = JSON.parse(stdout.trim().split('\n').at(-1)!) as { before: string; after: string; client: string; manifest: { actions: unknown[] } };
  expect(ids(r.before)).toHaveLength(2);
  expect(r.after).toContain('Groceries');
  expect(ids(r.after)).toEqual(ids(r.before));
  expect(r.client).toContain('Groceries');
  expect(r.client).toContain(ids(r.before)[1]);
  expect(r.manifest.actions).toHaveLength(3);
});
