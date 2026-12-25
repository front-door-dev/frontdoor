import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec, repoRoot } from './prepare';

/** What a React + Vite user installs, dependencies first. */
const PACKAGES = ['core', 'compiler', 'vite', 'react'];

/**
 * A tiny npm registry for our unpublished packages, so the quickstart works
 * word for word. Every other package still comes from the public registry.
 */
export async function startRegistry(): Promise<{ npmrc: string; close(): Promise<void> }> {
  const out = mkdtempSync(join(tmpdir(), 'h2h-pack-'));
  const packs = await Promise.all(
    PACKAGES.map(async (name) => {
      const dest = join(out, name);
      const cwd = join(repoRoot, 'packages', name);
      // pnpm pack rewrites workspace: ranges to real versions.
      const r = await exec(['pnpm', 'pack', '--pack-destination', dest], cwd);
      if (r.code !== 0) throw new Error(`pnpm pack failed for ${name}: ${r.out.slice(-800)}`);
      const tarball = readFileSync(join(dest, readdirSync(dest).find((f) => f.endsWith('.tgz'))!));
      const manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) as { name: string; version: string; dependencies?: Record<string, string> };
      const dependencies = Object.fromEntries(Object.entries(manifest.dependencies ?? {}).map(([k, v]) => [k, v.startsWith('workspace:') ? `^${manifest.version}` : v]));
      return { ...manifest, dependencies, devDependencies: undefined, tarball };
    }),
  );
  let base = '';
  const server = createServer((req, res) => {
    const path = decodeURIComponent(req.url ?? '');
    const pack = packs.find((p) => path === `/${p.name}` || path === `/${p.name}/-/pack.tgz`);
    if (!pack) return void res.writeHead(404).end('{}');
    if (path.endsWith('.tgz')) return void res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(pack.tarball);
    const { tarball, ...manifest } = pack;
    const dist = { tarball: `${base}/${pack.name}/-/pack.tgz`, shasum: createHash('sha1').update(tarball).digest('hex'), integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}` };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ name: pack.name, 'dist-tags': { latest: pack.version }, versions: { [pack.version]: { ...manifest, dist } } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    npmrc: `@front-door:registry=${base}/\n`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      rmSync(out, { recursive: true, force: true });
    },
  };
}
