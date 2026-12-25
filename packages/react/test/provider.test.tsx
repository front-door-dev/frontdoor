import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import type { FrontdoorManifest } from '@front-door/core';
import { FrontdoorProvider, useFrontdoor } from '../src/index';
import { shopManifest } from './fixtures/manifest';

function Status() {
  const fd = useFrontdoor();
  return (
    <p>
      {fd.status}:{fd.manifest?.actions.length ?? 0}:{fd.error?.message ?? ''}
    </p>
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('<FrontdoorProvider />', () => {
  it('provides a manifest passed as a prop (virtual:frontdoor/manifest)', () => {
    render(
      <FrontdoorProvider manifest={shopManifest} register={false}>
        <Status />
      </FrontdoorProvider>,
    );
    expect(screen.getByText('ready:4:')).toBeInTheDocument();
  });

  it('fetches /.well-known/frontdoor/manifest.json when no manifest is given', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(shopManifest), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    render(
      <FrontdoorProvider register={false}>
        <Status />
      </FrontdoorProvider>,
    );
    expect(screen.getByText('loading:0:')).toBeInTheDocument();
    expect(await screen.findByText('ready:4:')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/.well-known/frontdoor/manifest.json', expect.anything());
  });

  it('reports invalid or unreachable manifests as errors without breaking the app', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"nope":1}')));
    const onError = vi.fn();
    render(
      <FrontdoorProvider register={false} onError={onError}>
        <Status />
        <span>app still renders</span>
      </FrontdoorProvider>,
    );
    expect(await screen.findByText(/^error:0:Invalid Frontdoor manifest/)).toBeInTheDocument();
    expect(screen.getByText('app still renders')).toBeInTheDocument();
    await vi.waitFor(() => expect(onError).toHaveBeenCalled());
  });

  it('applies live manifest updates from subscribe (HMR)', async () => {
    let push: (m: FrontdoorManifest) => void = () => {};
    const unsubscribe = vi.fn();
    const subscribe = (cb: (m: FrontdoorManifest) => void) => {
      push = cb;
      return unsubscribe;
    };
    const { unmount } = render(
      <FrontdoorProvider manifest={shopManifest} subscribe={subscribe} register={false}>
        <Status />
      </FrontdoorProvider>,
    );
    act(() => push({ ...shopManifest, actions: shopManifest.actions.slice(0, 1) }));
    await waitFor(() => expect(screen.getByText('ready:1:')).toBeInTheDocument());
    unmount();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('useFrontdoor outside a provider returns an inert context', () => {
    render(<Status />);
    expect(screen.getByText('disabled:0:')).toBeInTheDocument();
  });
});

describe('<FrontdoorProvider /> tool lifecycle', () => {
  it('registers tools for mounted elements and exposes them via useFrontdoor().tools', async () => {
    const { fakeModelContext } = await import('./fake-model-context');
    const mc = fakeModelContext();
    history.replaceState(null, '', '/pay/7');
    function Tools() {
      return <output>{useFrontdoor().tools.join(',')}</output>;
    }
    function App({ paid }: { paid: boolean }) {
      return (
        <FrontdoorProvider manifest={shopManifest} modelContext={mc}>
          <button data-fd-id="fd-out001">Sign out</button>
          {!paid && <button data-fd-id="fd-pay001">Pay now</button>}
          <Tools />
        </FrontdoorProvider>
      );
    }
    const { rerender, unmount } = render(<App paid={false} />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('pay_now,sign_out'));
    expect(mc.names()).toEqual(['frontdoor_read', 'frontdoor_state', 'pay_now', 'sign_out']);
    rerender(<App paid />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/^sign_out$/));
    unmount();
    expect(mc.names()).toEqual([]);
  });
});

describe('<FrontdoorProvider /> end to end', () => {
  it('an agent tool call clicks the real button through WebMCP', async () => {
    const { fakeModelContext } = await import('./fake-model-context');
    const { useState } = await import('react');
    const mc = fakeModelContext();
    history.replaceState(null, '', '/');
    function Shell() {
      const [out, setOut] = useState(false);
      return out ? <p>signed out</p> : <button data-fd-id="fd-out001" onClick={() => setOut(true)}>Sign out</button>;
    }
    render(
      <FrontdoorProvider manifest={shopManifest} modelContext={mc}>
        <Shell />
      </FrontdoorProvider>,
    );
    await waitFor(() => expect(mc.names()).toEqual(['frontdoor_read', 'frontdoor_state', 'sign_out']));
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    g.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      const res = (await mc.call('sign_out')) as { content: { text: string }[]; isError?: boolean };
      expect(res.isError).toBeFalsy();
      expect(JSON.parse(res.content[0]!.text)).toMatchObject({ ok: true, action: 'sign_out', url: '/' });
    } finally {
      g.IS_REACT_ACT_ENVIRONMENT = true;
    }
    expect(screen.getByText('signed out')).toBeInTheDocument();
    await waitFor(() => expect(mc.names()).toEqual(['frontdoor_read', 'frontdoor_state']));
  });
});
