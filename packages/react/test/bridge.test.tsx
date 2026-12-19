import { afterEach, describe, expect, it } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { useState } from 'react';
import type { BridgeResponse } from '@front-door/core';
import { FrontdoorProvider, type FrontdoorWindowApi } from '../src/index';
import { shopManifest } from './fixtures/manifest';

declare global {
  interface Window {
    __frontdoor?: FrontdoorWindowApi;
  }
}

function App() {
  const [out, setOut] = useState(false);
  return out ? <h1>Goodbye</h1> : <button data-fd-id="fd-out001" onClick={() => setOut(true)}>Sign out</button>;
}

const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

describe('window.__frontdoor headless bridge', () => {
  afterEach(() => {
    g.IS_REACT_ACT_ENVIRONMENT = true;
  });

  it('works without WebMCP: list, state, call with diff, errors', async () => {
    history.replaceState(null, '', '/');
    render(
      <FrontdoorProvider manifest={shopManifest} modelContext={null}>
        <App />
      </FrontdoorProvider>,
    );
    await waitFor(() => expect(window.__frontdoor).toBeDefined());
    const fd = window.__frontdoor!;
    expect(fd.version).toBe(1);
    expect(fd.manifest()?.app.name).toBe('Shop');

    const list = await fd.handle({ v: 1, id: 1, method: 'tools/list' });
    expect(list).toMatchObject({ id: 1, result: { tools: [{ name: 'sign_out' }] } });
    expect(await fd.getState()).toMatchObject({ route: { path: '/' }, tools: ['sign_out'] });

    g.IS_REACT_ACT_ENVIRONMENT = false;
    const call = await fd.callTool('sign_out', {});
    expect(call.isError).toBeUndefined();
    expect(JSON.parse(call.content)).toMatchObject({ ok: true });
    expect(call.diff.length).toBeGreaterThan(0);
    expect(JSON.stringify(call.diff)).toContain('Goodbye');

    const missing = (await fd.handle(JSON.stringify({ v: 1, id: 2, method: 'tools/call', params: { name: 'pay_now', arguments: {} } }))) as BridgeResponse;
    expect(missing).toMatchObject({ id: 2, error: { code: -32602 } });
    const garbage = (await fd.handle('{nope')) as BridgeResponse;
    expect(garbage).toMatchObject({ error: { code: -32700 } });
  });

  it('answers postMessage requests and is removed on unmount', async () => {
    history.replaceState(null, '', '/');
    const { unmount } = render(
      <FrontdoorProvider manifest={shopManifest} modelContext={null}>
        <App />
      </FrontdoorProvider>,
    );
    await waitFor(() => expect(window.__frontdoor).toBeDefined());
    const reply = new Promise<BridgeResponse>((resolve) => {
      const on = (e: MessageEvent) => {
        if (e.data?.__frontdoor_response) {
          window.removeEventListener('message', on);
          resolve(e.data.__frontdoor_response);
        }
      };
      window.addEventListener('message', on);
    });
    window.postMessage({ __frontdoor: { v: 1, id: 'm1', method: 'tools/list' } }, '*');
    expect(await reply).toMatchObject({ id: 'm1', result: { tools: [{ name: 'sign_out' }] } });
    unmount();
    expect(window.__frontdoor).toBeUndefined();
  });

  it('can be disabled', async () => {
    render(
      <FrontdoorProvider manifest={shopManifest} modelContext={null} bridge={false}>
        <App />
      </FrontdoorProvider>,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(window.__frontdoor).toBeUndefined();
  });
});
