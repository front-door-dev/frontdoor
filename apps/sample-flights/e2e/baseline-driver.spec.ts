import { expect, test } from '@playwright/test';
import { createScrapingHost, runAgent, type CreateMessage } from '@front-door/bench';

/**
 * The baseline scraping agent (generic read/click/fill tools over the
 * accessibility snapshot) can complete the same booking — so the benchmark
 * compares two agents that both succeed. Scripted model, offline.
 */
const steps: [string, Record<string, string>][] = [
  ['read_page', {}],
  ['select_option', { role: 'combobox', name: 'From', value: 'TLV' }],
  ['select_option', { role: 'combobox', name: 'To', value: 'JFK' }],
  ['fill', { role: 'textbox', name: 'Date', value: '2027-02-01' }],
  ['fill', { role: 'spinbutton', name: 'Passengers', value: '1' }],
  ['click', { role: 'button', name: 'Search flights' }],
  ['select_option', { role: 'combobox', name: 'Max stops', value: '0' }],
  ['click', { role: 'button', name: 'Apply filters' }],
  ['click', { role: 'button', name: 'View details' }],
  ['click', { role: 'button', name: '<standard fare>' }],
  ['click', { role: 'button', name: 'Continue to checkout' }],
  ['fill', { role: 'textbox', name: 'First name', value: 'Ada' }],
  ['fill', { role: 'textbox', name: 'Last name', value: 'Lovelace' }],
  ['fill', { role: 'textbox', name: 'Date of birth', value: '1990-12-10' }],
  ['fill', { role: 'textbox', name: 'Email', value: 'ada@example.com' }],
  ['fill', { role: 'textbox', name: 'Phone', value: '+972501234567' }],
  ['fill', { role: 'textbox', name: 'Name on card', value: 'Ada Lovelace' }],
  ['fill', { role: 'textbox', name: 'Card number', value: '4242424242424242' }],
  ['fill', { role: 'textbox', name: 'Expiry (MM/YY)', value: '12/30' }],
  ['fill', { role: 'textbox', name: 'CVC', value: '123' }],
  ['click', { role: 'button', name: 'Review booking' }],
  ['click', { role: 'button', name: 'Confirm and pay' }],
];

function scriptedModel(sizes: number[]): CreateMessage {
  let i = 0;
  return async (params) => {
    const last = params.messages.at(-1)!.content;
    const obs = Array.isArray(last) && last[0]?.type === 'tool_result' ? String(last[0].content) : '';
    if (obs) sizes.push(obs.length);
    const step = steps[i++];
    const base = { id: `m${i}`, type: 'message', role: 'assistant', model: 'scripted', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    if (!step) return { ...base, content: [{ type: 'text', text: obs.split('\n')[0] }], stop_reason: 'end_turn' } as never;
    const [name, input] = step;
    if (input.name === '<standard fare>') input.name = /button "(Standard[^"]*)"/.exec(obs)![1]!;
    return { ...base, content: [{ type: 'tool_use', id: `t${i}`, name, input }], stop_reason: 'tool_use' } as never;
  };
}

test('baseline scraping agent completes the booking from the accessibility snapshot', async ({ page }) => {
  await page.goto('/');
  const sizes: number[] = [];
  const r = await runAgent({ create: scriptedModel(sizes), host: createScrapingHost(page, 'aria'), task: 'Book', maxTurns: 40 });

  expect(r.toolCalls.filter((c) => c.isError)).toEqual([]);
  expect(r.finalText).toMatch(/\/confirmation\/BK-/);
  await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
  // Every step re-reads the page: this is what the benchmark measures.
  expect(sizes).toHaveLength(steps.length);
  console.log(`baseline aria observations: ${sizes.length} reads, ${sizes.reduce((a, b) => a + b, 0)} chars`);
});

test('html mode returns cleaned page HTML', async ({ page }) => {
  await page.goto('/');
  const host = createScrapingHost(page, 'html');
  const r = await host.call('read_page', {});
  expect(r.content).toMatch(/^URL: http:\/\/localhost:4173\/\n/);
  expect(r.content).toContain("Search flights");
  expect(r.content).not.toMatch(/<script|<style/);
});
