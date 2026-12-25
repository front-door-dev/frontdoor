import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findRoute, LifecycleManager, matchRoute } from '../src/lifecycle';
import { shopManifest } from './fixtures/manifest';
import { fakeModelContext } from './fake-model-context';

const flush = () => new Promise((r) => setTimeout(r, 30));

function dom(html: string) {
  document.body.innerHTML = `<header><button data-fd-id="fd-out001">Sign out</button></header><main>${html}</main>`;
}

describe('matchRoute', () => {
  it('matches path patterns with params, trailing slashes and splats', () => {
    expect(matchRoute('/pay/:orderId', '/pay/A1')).toEqual({ orderId: 'A1' });
    expect(matchRoute('/pay/:orderId', '/pay/A1/')).toEqual({ orderId: 'A1' });
    expect(matchRoute('/pay/:orderId', '/pay')).toBeNull();
    expect(matchRoute('/', '/')).toEqual({});
    expect(matchRoute('/*', '/anything/here')).toEqual({ '*': 'anything/here' });
    expect(matchRoute('/items', '/ITEMS')).toEqual({});
  });
});

describe('findRoute', () => {
  it('prefers the most specific route, whatever the order in the manifest', () => {
    const routes = ['/*', '/issues/:id', '/issues/new', '/:team/members', '/'].map((path) => ({ path }));
    expect(findRoute(routes, '/issues/new')).toMatchObject({ route: { path: '/issues/new' }, params: {} });
    expect(findRoute(routes, '/issues/7')).toMatchObject({ route: { path: '/issues/:id' }, params: { id: '7' } });
    expect(findRoute(routes, '/core/members')?.route.path).toBe('/:team/members');
    expect(findRoute(routes, '/')?.route.path).toBe('/');
    expect(findRoute(routes, '/a/b/c')?.route.path).toBe('/*');
    expect(findRoute([], '/')).toBeUndefined();
  });
});

describe('LifecycleManager', () => {
  let mc: ReturnType<typeof fakeModelContext>;
  let manager: LifecycleManager;
  const execute = vi.fn(async () => 'ok');

  beforeEach(() => {
    history.replaceState(null, '', '/');
    mc = fakeModelContext();
  });
  afterEach(() => {
    manager?.stop();
    document.body.innerHTML = '';
  });

  it('registers only tools whose route is active and whose element is mounted', async () => {
    dom('<form data-fd-id="fd-find01"></form>');
    manager = new LifecycleManager({ manifest: shopManifest, modelContext: mc, execute });
    manager.start();
    expect(mc.names()).toEqual(['find', 'sign_out']);
    expect(manager.available().map((a) => a.name)).toEqual(['find', 'sign_out']);
  });

  it('aborts tools on navigation and registers the new route’s tools', async () => {
    dom('<form data-fd-id="fd-find01"></form>');
    const onChange = vi.fn();
    manager = new LifecycleManager({ manifest: shopManifest, modelContext: mc, execute, onChange });
    manager.start();
    const findSignal = mc.tools.get('find')!.signal!;

    history.pushState(null, '', '/items');
    dom('<ul><li data-fd-key="boots"><button data-fd-id="fd-open01">Open item</button></li></ul>');
    await flush();
    expect(findSignal.aborted).toBe(true);
    expect(mc.names()).toEqual(['open_item', 'sign_out']);
    expect(onChange).toHaveBeenLastCalledWith(['open_item', 'sign_out']);

    history.back();
    await flush();
  });

  it('aborts a tool when its component unmounts on the same route', async () => {
    history.replaceState(null, '', '/pay/42');
    dom('<button data-fd-id="fd-pay001">Pay now</button>');
    manager = new LifecycleManager({ manifest: shopManifest, modelContext: mc, execute });
    manager.start();
    expect(mc.names()).toContain('pay_now');
    document.querySelector('[data-fd-id="fd-pay001"]')!.remove();
    await flush();
    expect(mc.names()).toEqual(['sign_out']);
    expect(mc.log).toEqual(expect.arrayContaining(['+pay_now', '-pay_now']));
  });

  it('does not churn registrations for unrelated DOM mutations', async () => {
    dom('<form data-fd-id="fd-find01"></form><p id="x">a</p>');
    manager = new LifecycleManager({ manifest: shopManifest, modelContext: mc, execute });
    manager.start();
    const before = mc.log.length;
    document.getElementById('x')!.textContent = 'b';
    document.body.append(document.createElement('div'));
    await flush();
    expect(mc.log.length).toBe(before);
  });

  it('re-registers changed tools when the manifest updates (HMR) and cleans up on stop', async () => {
    dom('<form data-fd-id="fd-find01"></form>');
    manager = new LifecycleManager({ manifest: shopManifest, modelContext: mc, execute });
    manager.start();
    const next = { ...shopManifest, actions: shopManifest.actions.map((a) => (a.name === 'find' ? { ...a, description: 'Search the shop.' } : a)) };
    manager.setManifest(next);
    expect(mc.tools.get('find')!.tool.description).toContain('Search the shop.');
    expect(mc.log.filter((l) => l === '-sign_out')).toEqual([]);
    manager.stop();
    expect(mc.names()).toEqual([]);
  });

  it('is a no-op without a WebMCP model context', () => {
    dom('<form data-fd-id="fd-find01"></form>');
    manager = new LifecycleManager({ manifest: shopManifest, modelContext: null, execute });
    manager.start();
    expect(manager.available().map((a) => a.name)).toEqual(['find', 'sign_out']);
  });
});
