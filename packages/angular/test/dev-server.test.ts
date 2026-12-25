import { spawn, type ChildProcess } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createApp, NG, NG_ENV } from './project';

let app: string;
let remove: () => Promise<void>;
let server: ChildProcess;
let origin: string;
let output = '';

const freePort = () =>
  new Promise<number>((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => done(port));
    });
  });
const get = async (path: string) => (await fetch(origin + path)).text();

beforeAll(async () => {
  ({ app, remove } = await createApp());
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [NG, 'serve', '--host', '127.0.0.1', '--port', String(port)], { cwd: app, env: NG_ENV });
  server.stdout!.on('data', (d) => (output += String(d)));
  server.stderr!.on('data', (d) => (output += String(d)));
});

afterAll(async () => {
  if (server.exitCode === null) {
    const closed = new Promise((done) => server.once('exit', done));
    server.kill();
    await closed;
  }
  await remove();
});

test('ng serve publishes the manifest and follows edits', async () => {
  // Stop waiting as soon as the server has given up.
  await vi.waitFor(() => expect(output).toMatch(/Local:|error/i), { timeout: 60_000, interval: 100 });
  expect(output).toContain('Local:');
  await vi.waitFor(async () => expect(await get('/.well-known/frontdoor/manifest.json'), output).toContain('"reserve"'), { timeout: 60_000, interval: 250 });
  await vi.waitFor(async () => expect(await get('/main.js'), output).toContain('data-fd-key'), { timeout: 30_000, interval: 250 });

  const template = join(app, 'src/app/vans-page.html');
  await writeFile(template, (await readFile(template, 'utf8')).replace('>Reserve<', '>Book this van<'));
  await vi.waitFor(
    async () => {
      const manifest = JSON.parse(await get('/.well-known/frontdoor/manifest.json')) as { actions: { name: string; bindingId: string }[] };
      const action = manifest.actions.find((a) => a.name === 'book_this_van');
      expect(action, output).toBeDefined();
      expect((await get('/main.js')).split(action!.bindingId).length - 1).toBeGreaterThanOrEqual(2);
    },
    { timeout: 30_000, interval: 250 },
  );
});
