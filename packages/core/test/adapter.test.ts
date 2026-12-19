import { describe, expect, it } from 'vitest';
import { compileWithAdapter, type FrameworkAdapter } from '../src/index';

/**
 * A toy adapter for plain HTML forms. It exists to prove the adapter contract
 * is not React-shaped: anything that can turn source files into IR fragments fits.
 */
const htmlFormsAdapter: FrameworkAdapter = {
  name: 'html-forms',
  framework: 'html',
  test: (file) => file.endsWith('.html'),
  extract({ file, code }) {
    const route = '/' + file.replace(/\.html$/, '').replace(/^index$/, '');
    const routeId = `route:${route}`;
    const actions = [...code.matchAll(/<form[^>]*toolname="([^"]+)"[^>]*tooldescription="([^"]+)"/g)].map((m) => ({
      id: `action:${m[1]}`,
      name: m[1]!,
      description: m[2]!,
      kind: 'submit' as const,
      routeId,
      bindingId: m[1]!,
      inputSchema: { type: 'object' as const, properties: {} },
      guardrails: { confirm: false },
    }));
    return { routes: [{ id: routeId, path: route, params: [] }], actions };
  },
};

describe('compileWithAdapter', () => {
  it('builds a valid manifest from a non-React adapter', async () => {
    const { manifest, diagnostics } = await compileWithAdapter(htmlFormsAdapter, {
      app: { name: 'Shop' },
      files: [
        { file: 'index.html', code: '<form toolname="search" tooldescription="Search products"></form>' },
        { file: 'cart.html', code: '<form toolname="checkout" tooldescription="Pay"></form>' },
        { file: 'style.css', code: 'form{}' },
      ],
    });
    expect(diagnostics).toEqual([]);
    expect(manifest.app).toEqual({ name: 'Shop', framework: 'html' });
    expect(manifest.routes.map((r) => r.path)).toEqual(['/', '/cart']);
    expect(manifest.actions.map((a) => a.name)).toEqual(['search', 'checkout']);
  });

  it('skips files the adapter does not claim', async () => {
    const seen: string[] = [];
    await compileWithAdapter(
      { ...htmlFormsAdapter, extract: (f) => (seen.push(f.file), {}) },
      { app: { name: 'x' }, files: [{ file: 'a.css', code: '' }, { file: 'b.html', code: '' }] },
    );
    expect(seen).toEqual(['b.html']);
  });

  it('merges duplicate routes across files and reports validation errors as diagnostics', async () => {
    const adapter: FrameworkAdapter = {
      ...htmlFormsAdapter,
      extract: ({ file }) => ({
        routes: [{ id: 'route:/', path: '/', params: [] }],
        actions: [{ id: `action:${file}`, name: 'bad name', description: 'd', kind: 'click', bindingId: 'b', inputSchema: { type: 'object' }, guardrails: { confirm: false } }],
      }),
    };
    const { manifest, diagnostics } = await compileWithAdapter(adapter, {
      app: { name: 'x' },
      files: [{ file: 'a.html', code: '' }, { file: 'b.html', code: '' }],
    });
    expect(manifest.routes).toHaveLength(1);
    expect(diagnostics.filter((d) => d.level === 'error').map((d) => d.message)).toContain('actions[0].name: invalid tool name');
  });

  it('collects adapter warnings with source locations', async () => {
    const { diagnostics } = await compileWithAdapter(
      { ...htmlFormsAdapter, extract: (_f, ctx) => (ctx.warn('unsupported form', { file: 'a.html', line: 3, column: 1 }), {}) },
      { app: { name: 'x' }, files: [{ file: 'a.html', code: '' }] },
    );
    expect(diagnostics).toEqual([{ level: 'warning', message: 'unsupported form', source: { file: 'a.html', line: 3, column: 1 } }]);
  });

  it('carries representative queries through', async () => {
    const { manifest } = await compileWithAdapter(htmlFormsAdapter, { app: { name: 'x' }, files: [], representativeQueries: ['find a flight'] });
    expect(manifest.representativeQueries).toEqual(['find a flight']);
  });
});
