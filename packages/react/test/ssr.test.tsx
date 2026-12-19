// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { FrontdoorProvider, useFrontdoor } from '../src/index';
import { shopManifest } from './fixtures/manifest';

function Status() {
  const fd = useFrontdoor();
  return (
    <p>
      {fd.status}/{fd.tools.length}
    </p>
  );
}

describe('server rendering', () => {
  it('renders on the server without touching DOM globals', () => {
    expect(typeof document).toBe('undefined');
    const html = renderToString(
      <FrontdoorProvider manifest={shopManifest}>
        <Status />
      </FrontdoorProvider>,
    );
    expect(html.replace(/<!-- -->/g, '')).toContain('<p>ready/0</p>');
  });
});
