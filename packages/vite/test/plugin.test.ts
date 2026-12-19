import { describe, expect, it } from 'vitest';
import { frontdoor, MANIFEST_MODULE_ID, collectSourceFiles } from '../src/index';
import { buildFixture, chunkCode, MINI } from './helpers';

describe('frontdoor() plugin', () => {
  it('runs before other transforms (pre-minification)', () => {
    const p = frontdoor();
    expect(p.name).toBe('frontdoor');
    expect(p.enforce).toBe('pre');
  });

  it('exposes the virtual manifest module id', () => {
    expect(MANIFEST_MODULE_ID).toBe('virtual:frontdoor/manifest');
  });

  it('collects app source files, skipping node_modules, tests and declarations', async () => {
    const files = await collectSourceFiles(MINI, {});
    const rel = files.map((f) => f.replace(MINI.replaceAll('\\', '/') + '/', ''));
    expect(rel).toContain('src/routes.tsx');
    expect(rel).toContain('src/pages/HomePage.tsx');
    expect(rel.every((f) => f.startsWith('src/'))).toBe(true);
    expect(rel.some((f) => f.includes('node_modules'))).toBe(false);
  });

  it('serves the manifest through the virtual module in a real vite build', async () => {
    const code = chunkCode(await buildFixture());
    expect(code).toMatch(/"?irVersion"?:\s*"0\.1"/);
    expect(code).toContain('Mini Shop');
    expect(code).toContain('/pay/:orderId');
    expect(code).toContain('find_products');
    expect(code).toContain('Charge the card?');
  });
});
