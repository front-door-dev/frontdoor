import { describe, expect, it } from 'vitest';
import { buildFixture, chunkCode, asset, MINI } from './helpers';

const posix = (p: string) => p.replace(/\\/g, '/');

describe('no local paths in shipped files', () => {
  it('keeps the project path out of the manifest, the catalog and the bundle', async () => {
    const out = await buildFixture();
    const root = posix(MINI);
    const manifest = asset(out, '.well-known/frontdoor/manifest.json');
    const shipped = [JSON.stringify(manifest), JSON.stringify(asset(out, '.well-known/ai-catalog.json')), chunkCode(out)];
    for (const text of shipped) {
      expect(posix(text)).not.toContain(root);
      expect(text).not.toMatch(/(^|["'`\s])[A-Za-z]:[\\/]|["'`]\/(Users|home)\//);
    }
    // Source locations stay, relative to the project root.
    const files = [...manifest.routes, ...manifest.actions].flatMap((n: { source?: { file: string } }) => (n.source ? [n.source.file] : []));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(f).toMatch(/^src\//);
  });
});
