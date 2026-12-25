import { describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { FrontdoorProvider } from '../src/index';
import { shopManifest } from './fixtures/manifest';
import { fakeModelContext } from './fake-model-context';

describe('robustness', () => {
  it('StrictMode double-mount neither duplicates nor leaks registrations', async () => {
    history.replaceState(null, '', '/');
    const mc = fakeModelContext();
    const onError = vi.fn();
    const { unmount } = render(
      <StrictMode>
        <FrontdoorProvider manifest={shopManifest} modelContext={mc} onError={onError}>
          <button data-fd-id="fd-out001">Sign out</button>
        </FrontdoorProvider>
      </StrictMode>,
    );
    await waitFor(() => expect(mc.names()).toEqual(['frontdoor_read', 'frontdoor_state', 'sign_out']));
    expect(onError).not.toHaveBeenCalled();
    unmount();
    expect(mc.names()).toEqual([]);
    expect(window.__frontdoor).toBeUndefined();
  });

  it('never throws into the app when the model context misbehaves', async () => {
    history.replaceState(null, '', '/');
    const onError = vi.fn();
    const broken = {
      registerTool() {
        throw new Error('browser said no');
      },
    };
    const { getByText } = render(
      <FrontdoorProvider manifest={shopManifest} modelContext={broken} onError={onError}>
        <button data-fd-id="fd-out001">Sign out</button>
      </FrontdoorProvider>,
    );
    expect(getByText('Sign out')).toBeInTheDocument();
    await waitFor(() => expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('browser said no') })));
  });
});
