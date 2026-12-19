import { expect, test } from '@playwright/test';
import { createPlaywrightHost, runAgent, type CreateMessage } from '@front-door/bench';
import type { FrontdoorManifest } from '@front-door/core';

/**
 * The real agent driver (Messages-API tool loop + Playwright host) against the
 * built SkyBook, with a scripted model standing in for Claude so the test is
 * offline and deterministic. The live-Claude run is `pnpm --filter @front-door/bench agent`.
 */
const traveler = {
  firstName: 'Ada', lastName: 'Lovelace', dateOfBirth: '1990-12-10', email: 'ada@example.com', phone: '+972501234567',
  cardholder: 'Ada Lovelace', cardNumber: '4242424242424242', expiry: '12/30', cvc: '123',
};

function scriptedModel(): CreateMessage {
  let step = 0;
  const reply = (content: unknown[], stop: string) =>
    ({ id: `m${step}`, type: 'message', role: 'assistant', model: 'scripted', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }) as never;
  const call = (name: string, input: object = {}) => reply([{ type: 'tool_use', id: `t${step}`, name, input }], 'tool_use');
  return async (params) => {
    step++;
    const last = params.messages.at(-1)!.content;
    const lastResult = Array.isArray(last) && last[0]?.type === 'tool_result' ? String(last[0].content) : '';
    switch (step) {
      case 1: return call('apply_filters', { sort: 'price' }); // wrong page: host reports what is available
      case 2: expect(lastResult).toMatch(/not available.*search_flights/); return call('search_flights', { from: 'TLV', to: 'JFK', date: '2027-02-01', passengers: 1 });
      case 3: return call('apply_filters', { sort: 'price', maxStops: '0', maxPrice: '', airlines: [] });
      case 4: return call('frontdoor_state');
      case 5: return call('view_details', { key: JSON.parse(lastResult).data.items.view_details[0].key });
      case 6: return call('set_fare', { key: 'standard' });
      case 7: return call('continue_to_checkout');
      case 8: return call('review_booking', traveler);
      case 9: return call('confirm_and_pay');
      default: return reply([{ type: 'text', text: `Done: ${lastResult.slice(0, 80)}` }], 'end_turn');
    }
  };
}

test('agent driver books through generated tools, human approves payment', async ({ page, request }) => {
  const manifest = (await (await request.get('/.well-known/frontdoor/manifest.json')).json()) as FrontdoorManifest;
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as { __frontdoor?: unknown }).__frontdoor);
  const approvals: string[] = [];
  const host = createPlaywrightHost({ page, manifest, approve: ({ name, message }) => (approvals.push(`${name}: ${message}`), true) });

  const r = await runAgent({ create: scriptedModel(), host, task: 'Book the cheapest nonstop TLV→JFK on 2027-02-01' });

  expect(r.stopReason).toBe('end_turn');
  expect(r.toolCalls.map((c) => [c.name, c.isError])).toEqual([
    ['apply_filters', true], ['search_flights', false], ['apply_filters', false], ['frontdoor_state', false],
    ['view_details', false], ['set_fare', false], ['continue_to_checkout', false], ['review_booking', false], ['confirm_and_pay', false],
  ]);
  expect(approvals).toEqual([expect.stringContaining('Pay for this booking?')]);
  expect(r.finalText).toContain('/confirmation/BK-');
  await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
});
