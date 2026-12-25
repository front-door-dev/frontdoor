import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { applyDiff, type DiffOp, type JsonValue } from '@front-door/core';
import { StateTracker } from '../src/state';
import { FrontdoorProvider } from '../src/index';
import { shopManifest } from './fixtures/manifest';
import { fakeModelContext } from './fake-model-context';

const ITEMS = `
  <h1>Items</h1><h2>Footwear</h2>
  <p role="status">2 items</p>
  <ul>
    <li data-fd-key="boots"><span>Boots   $80</span><button data-fd-id="fd-open01" aria-pressed="true">Open item</button></li>
    <li data-fd-key="hat"><span>Hat $20</span><button data-fd-id="fd-open01">Open item</button></li>
  </ul>
  <output data-frontdoor-state="cart">1 item</output>
  <div data-frontdoor-ignore><p role="alert">secret banner</p></div>
  <button data-fd-id="fd-out001" disabled>Sign out</button>`;

describe('StateTracker', () => {
  beforeEach(() => {
    history.replaceState(null, '', '/items?sort=price');
    document.title = 'Shop';
    document.body.innerHTML = ITEMS;
  });
  afterEach(() => (document.body.innerHTML = ''));

  it('captures a compact, agent-oriented snapshot of the page', () => {
    const t = new StateTracker({ manifest: () => shopManifest });
    expect(t.snapshot()).toEqual({
      route: { path: '/items', params: {}, query: { sort: 'price' } },
      tools: ['open_item', 'sign_out'],
      data: {
        title: 'Shop',
        routeId: 'route:/items',
        headings: ['Items', 'Footwear'],
        messages: ['2 items'],
        items: {
          open_item: [
            { key: 'boots', text: 'Boots $80', pressed: true },
            { key: 'hat', text: 'Hat $20' },
          ],
        },
        disabled: ['sign_out'],
        state: { cart: '1 item' },
      },
    });
  });

  it('returns only what changed since the last read, as compact ops', () => {
    const t = new StateTracker({ manifest: () => shopManifest });
    t.current();
    document.querySelector('[role="status"]')!.textContent = '1 item';
    document.querySelector('li[data-fd-key="hat"]')!.remove();
    const ops = t.diff();
    expect(ops).toEqual([
      ['-', '/data/items/open_item/1'],
      ['~', '/data/messages', ['1 item']], // whole small array is cheaper than an indexed op
    ]);
    expect(t.diff()).toEqual([]);
  });

  it('caps long lists and reports how many more there are', () => {
    const rows = Array.from({ length: 30 }, (_, i) => `<li data-fd-key="k${i}">Item ${i}<button data-fd-id="fd-open01">Open item</button></li>`).join('');
    document.body.innerHTML = `<ul>${rows}</ul>`;
    const data = new StateTracker({ manifest: () => shopManifest }).snapshot().data;
    expect((data.items as Record<string, unknown[]>).open_item).toHaveLength(20);
    expect(data.more).toEqual({ open_item: 10 });
    const all = new StateTracker({ manifest: () => shopManifest, maxItems: 50 }).snapshot().data;
    expect((all.items as Record<string, unknown[]>).open_item).toHaveLength(30);
    expect(all.more).toBeUndefined();
  });

  it('keeps the row text when the bound element is the row itself', () => {
    document.body.innerHTML = `<ul><li data-fd-key="a"><button data-fd-id="fd-open01">Red boots</button></li></ul>`;
    const data = new StateTracker({ manifest: () => shopManifest }).snapshot().data;
    expect(data.items).toEqual({ open_item: [{ key: 'a', text: 'Red boots' }] });
  });

  it('is far smaller than the raw HTML', () => {
    const t = new StateTracker({ manifest: () => shopManifest });
    expect(JSON.stringify(t.current()).length).toBeLessThan(document.documentElement.outerHTML.length);
  });

  it('captures surrounding card/row content (title, price, rating, swatch titles) and deduplicates shared rows', () => {
    const manifest = {
      ...shopManifest,
      routes: [{ id: 'route:/shop', path: '/shop', params: [] }],
      actions: [
        {
          id: 'action:go_to_product',
          name: 'go_to_product',
          description: 'Open product',
          kind: 'navigate' as const,
          bindingId: 'fd-prod-link',
          inputSchema: { type: 'object' as const, properties: { key: { type: 'string' as const } } },
          guardrails: { confirm: false },
          target: '/p/:slug',
        },
        {
          id: 'action:cancel_trip',
          name: 'cancel_trip',
          description: 'Cancel item',
          kind: 'click' as const,
          bindingId: 'fd-prod-cancel',
          inputSchema: { type: 'object' as const, properties: { key: { type: 'string' as const } } },
          guardrails: { confirm: true },
        },
      ],
    };
    history.replaceState(null, '', '/shop');
    document.body.innerHTML = `
      <div class="grid">
        <article>
          <a href="/p/glide" data-fd-id="fd-prod-link" data-fd-key="glide"><img alt="" /></a>
          <div>
            <span>Tidewear</span>
            <a href="/p/glide" data-fd-id="fd-prod-link" data-fd-key="glide">Glide Court Sneaker</a>
            <span>4.5 (24)</span>
            <p>$42</p>
            <div><span title="Black"></span><span title="White"></span></div>
            <button data-fd-id="fd-prod-cancel" data-fd-key="glide">Cancel</button>
          </div>
        </article>
      </div>
    `;
    const snap = new StateTracker({ manifest: () => manifest }).snapshot();
    const prodItems = (snap.data.items as Record<string, { key: string; text?: string }[]>).go_to_product!;
    expect(prodItems).toHaveLength(1);
    expect(prodItems[0]!.key).toBe('glide');
    expect(prodItems[0]!.text).toContain('Glide Court Sneaker');
    expect(prodItems[0]!.text).toContain('$42');
    expect(prodItems[0]!.text).toContain('4.5');
    expect(prodItems[0]!.text).toContain('Black');
    // Second tool on the exact same row omits duplicate row text while keeping the key
    const cancelItems = (snap.data.items as Record<string, { key: string; text?: string }[]>).cancel_trip!;
    expect(cancelItems).toEqual([{ key: 'glide' }]);
  });

  it('reads wrapping label text for checkbox items and ignores bare numeric aria-live stepper counters', () => {
    const manifest = {
      ...shopManifest,
      actions: [
        {
          id: 'action:toggle_material',
          name: 'toggle_material',
          description: 'Filter material',
          kind: 'input' as const,
          bindingId: 'fd-mat',
          inputSchema: { type: 'object' as const, properties: { key: { type: 'string' as const }, checked: { type: 'boolean' as const } } },
          guardrails: { confirm: false },
        },
      ],
    };
    document.body.innerHTML = `
      <label><input type="checkbox" data-fd-id="fd-mat" data-fd-key="Leather" checked /><span>Leather</span></label>
      <label><input type="checkbox" data-fd-id="fd-mat" data-fd-key="Canvas" /><span>Canvas</span></label>
      <div><button>-</button><span aria-live="polite">1</span><button>+</button></div>
      <div role="status">Showing 12 results</div>
    `;
    const snap = new StateTracker({ manifest: () => manifest }).snapshot();
    expect(snap.data.items).toEqual({
      toggle_material: [
        { key: 'Leather', text: 'Leather', pressed: true },
        { key: 'Canvas', text: 'Canvas' },
      ],
    });
    expect(snap.data.messages).toEqual(['Showing 12 results']);
  });
});

describe('provider integration', () => {
  it('adds a state diff to every action result and exposes a frontdoor_state tool', async () => {
    history.replaceState(null, '', '/');
    document.title = '';
    const mc = fakeModelContext();
    function App() {
      const [out, setOut] = useState(false);
      return out ? <h1>Goodbye</h1> : <button data-fd-id="fd-out001" onClick={() => setOut(true)}>Sign out</button>;
    }
    render(
      <FrontdoorProvider manifest={shopManifest} modelContext={mc}>
        <App />
      </FrontdoorProvider>,
    );
    await waitFor(() => expect(mc.names()).toEqual(['frontdoor_read', 'frontdoor_state', 'sign_out']));
    const state = JSON.parse(((await mc.call('frontdoor_state')) as { content: { text: string }[] }).content[0]!.text);
    expect(state).toMatchObject({ route: { path: '/' }, tools: ['sign_out'] });
    expect(mc.tools.get('frontdoor_state')!.tool.annotations).toMatchObject({ readOnlyHint: true });

    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    g.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      const res = JSON.parse(((await mc.call('sign_out')) as { content: { text: string }[] }).content[0]!.text);
      expect(res.ok).toBe(true);
      const ops: DiffOp[] = (res.diff as [string, string, JsonValue?][]).map(([o, path, value]) =>
        o === '-' ? { op: 'remove', path } : { op: o === '+' ? 'add' : 'replace', path, value: value as JsonValue },
      );
      const after = applyDiff(state, { ops }) as { tools: string[]; data: { headings?: string[] } };
      expect(after.tools).toEqual([]);
      expect(after.data.headings).toEqual(['Goodbye']);
    } finally {
      g.IS_REACT_ACT_ENVIRONMENT = true;
    }
  });
});
