import { afterEach, describe, expect, it } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { FrontdoorProvider, readPage } from '../src/index';
import { shopManifest } from './fixtures/manifest';
import { fakeModelContext } from './fake-model-context';

describe('readPage & frontdoor_read', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('extracts compact main content while omitting navigation, chrome, ignored blocks, and sensitive inputs', () => {
    document.body.innerHTML = `
      <header><a href="/">Tidewear</a><nav><a href="/shop">Shop</a><a href="/bag">Bag (2)</a></nav></header>
      <main>
        <h1>Commuter Backpack 22L</h1>
        <p>$78</p>
        <h2>Description</h2>
        <p>Built from waxed recycled canvas. Water-resistant finish for light rain, not waterproof for submersion.</p>
        <h3>Size chart</h3>
        <table>
          <tr><th>Size</th><th>Capacity</th></tr>
          <tr><td>One size</td><td>22L</td></tr>
        </table>
        <dl>
          <dt>Material</dt><dd>Recycled canvas</dd>
          <dt>Laptop sleeve</dt><dd>16-inch</dd>
        </dl>
        <ul>
          <li>Padded shoulder straps</li>
          <li>Hidden passport pocket</li>
        </ul>
        <div data-frontdoor-ignore><p>Internal debug note</p></div>
        <input type="password" name="secretToken" value="top-secret-123" />
      </main>
      <footer>Copyright Tidewear</footer>
    `;

    const full = readPage(document);
    expect(full).toContain('# Commuter Backpack 22L');
    expect(full).toContain('## Description');
    expect(full).toContain('Water-resistant finish for light rain, not waterproof');
    expect(full).toContain('Size | Capacity');
    expect(full).toContain('One size | 22L');
    expect(full).toContain('Material: Recycled canvas');
    expect(full).toContain('- Padded shoulder straps');
    expect(full).not.toContain('Bag (2)');
    expect(full).not.toContain('Copyright Tidewear');
    expect(full).not.toContain('Internal debug note');
    expect(full).not.toContain('top-secret-123');
  });

  it('filters to a requested section heading and reports available headings on miss', () => {
    document.body.innerHTML = `
      <main>
        <h1>Fare rules</h1>
        <h2>Basic fare</h2>
        <p>Changes are not permitted after booking. Non-refundable.</p>
        <h2>Flex fare</h2>
        <p>Free changes and full refund up to 2 hours before departure.</p>
      </main>
    `;

    const basic = readPage(document, { section: 'Basic' });
    expect(basic).toContain('## Basic fare');
    expect(basic).toContain('Changes are not permitted');
    expect(basic).not.toContain('Flex fare');

    const miss = readPage(document, { section: 'Baggage' });
    expect(miss).toContain('No section matching "Baggage"');
    expect(miss).toContain('Basic fare');
    expect(miss).toContain('Flex fare');
  });

  it('includes open modal dialogs and respects maxChars cap', () => {
    document.body.innerHTML = `
      <main><h1>Results</h1><p>${'Flight details '.repeat(50)}</p></main>
      <div role="dialog" aria-label="Choose a fare">
        <h3>Flex</h3>
        <p>Full refund to original payment method.</p>
      </div>
    `;
    const text = readPage(document);
    expect(text).toContain('## Choose a fare');
    expect(text).toContain('Full refund to original payment method.');

    const capped = readPage(document, { maxChars: 220 });
    expect(capped.length).toBeLessThanOrEqual(220);
    expect(capped.endsWith('…')).toBe(true);
  });

  it('registers frontdoor_read on WebMCP and exposes window.__frontdoor.read', async () => {
    history.replaceState(null, '', '/');
    const mc = fakeModelContext();
    render(
      <FrontdoorProvider manifest={shopManifest} modelContext={mc}>
        <main>
          <h1>Harbor Leather Loafer</h1>
          <h2>Material</h2>
          <p>Full-grain Italian leather upper.</p>
        </main>
      </FrontdoorProvider>,
    );

    await waitFor(() => expect(mc.names()).toContain('frontdoor_read'));
    expect(mc.tools.get('frontdoor_read')!.tool.annotations).toMatchObject({ readOnlyHint: true });

    const mcpRes = (await mc.call('frontdoor_read', { section: 'Material' })) as { content: { text: string }[] };
    expect(mcpRes.content[0]!.text).toContain('Full-grain Italian leather upper.');

    const bridgeDirect = await window.__frontdoor!.read({ section: 'Material' });
    expect(bridgeDirect).toContain('Full-grain Italian leather upper.');

    const bridgeTool = await window.__frontdoor!.callTool('frontdoor_read', { section: 'Material' });
    expect(bridgeTool.content).toContain('Full-grain Italian leather upper.');
  });
});
