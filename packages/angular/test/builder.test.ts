import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createApp, NG, NG_ENV } from './project';

const run = promisify(execFile);
let app: string;
let remove: () => Promise<void>;

beforeAll(async () => {
  ({ app, remove } = await createApp());
});
afterAll(() => remove());

test('ng build tags external and inline templates and publishes the manifest', async () => {
  const { stdout, stderr } = await run(process.execPath, [NG, 'build'], { cwd: app, env: NG_ENV });
  expect(`${stdout}${stderr}`).toMatch(/\[frontdoor\] 4 tools, 2 routes/);

  const dist = join(app, 'dist');
  const manifest = JSON.parse(await readFile(join(dist, '.well-known/frontdoor/manifest.json'), 'utf8')) as { actions: { name: string; bindingId: string }[] };
  expect(manifest.actions.map((a) => a.name).sort()).toEqual(['go_to_contact', 'go_to_vans', 'request_a_call', 'reserve']);
  await readFile(join(dist, '.well-known/ai-catalog.json'), 'utf8');
  expect(JSON.parse(await readFile(join(dist, 'frontdoor-coverage.json'), 'utf8'))).toMatchObject({ covered: 4, uncovered: [] });

  const js = (await Promise.all((await readdir(dist)).filter((f) => f.endsWith('.js')).map((f) => readFile(join(dist, f), 'utf8')))).join('\n');
  // Once in the bundled manifest, once in the compiled template.
  for (const a of manifest.actions) expect(js.split(a.bindingId).length - 1, a.name).toBeGreaterThanOrEqual(2);
  expect(js).toContain('data-fd-key');
  expect(js).toContain('data-fd-field');
  // Nothing on disk is rewritten.
  expect(await readFile(join(app, 'src/app/vans-page.html'), 'utf8')).not.toContain('data-fd-');
});
