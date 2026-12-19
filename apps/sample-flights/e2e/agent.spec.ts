import { expect, test, type Page } from '@playwright/test';

/**
 * An agent books a flight using only the tools Frontdoor generated from the
 * unmodified SkyBook source, through the headless bridge (window.__frontdoor).
 * The only human step is approving the payment in the confirmation dialog.
 */

type Tool = { name: string; description: string; inputSchema: { properties?: Record<string, unknown>; required?: string[] }; confirm?: true };
type CallResult = { content: string; isError?: true; diff: unknown[] };
type State = { route: { path: string }; tools: string[]; data: Record<string, unknown> & { items?: Record<string, { key: string; text: string; pressed?: boolean }[]> } };

const tools = (page: Page) => page.evaluate(() => (window as unknown as { __frontdoor: { listTools(): Promise<Tool[]> } }).__frontdoor.listTools());
const state = (page: Page) => page.evaluate(() => (window as unknown as { __frontdoor: { getState(): Promise<State> } }).__frontdoor.getState());
const call = (page: Page, name: string, args: Record<string, unknown> = {}) =>
  page.evaluate(([n, a]) => (window as unknown as { __frontdoor: { callTool(n: string, a: unknown): Promise<CallResult> } }).__frontdoor.callTool(n as string, a), [name, args] as const);

async function ready(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as { __frontdoor?: unknown }).__frontdoor);
}

test('the build publishes an agent catalog and manifest', async ({ request }) => {
  const catalog = await (await request.get('/.well-known/ai-catalog.json')).json();
  expect(catalog.host.displayName).toBe('SkyBook');
  const manifest = await (await request.get('/.well-known/frontdoor/manifest.json')).json();
  expect(manifest.actions.map((a: { name: string }) => a.name)).toEqual(
    expect.arrayContaining(['search_flights', 'apply_filters', 'view_details', 'set_fare', 'continue_to_checkout', 'review_booking', 'confirm_and_pay']),
  );
  expect(manifest.actions.find((a: { name: string }) => a.name === 'confirm_and_pay').guardrails).toMatchObject({ confirm: true });
});

test('agent: search → filter → fare → Zod-validated form → confirm-gated checkout', async ({ page }) => {
  await ready(page);

  // 1. search (route "/": the search form, plus the header link home)
  expect((await tools(page)).map((t) => t.name).sort()).toEqual(['go_to_sky_book', 'search_flights']);
  let r = await call(page, 'search_flights', { from: 'TLV', to: 'JFK', date: '2027-02-01', passengers: 2 });
  expect(r.isError).toBeUndefined();
  expect(JSON.parse(r.content)).toMatchObject({ ok: true, url: expect.stringContaining('/results?') });

  // 2. filter to nonstop, cheapest first
  const filterTool = (await tools(page)).find((t) => t.name === 'apply_filters')!;
  expect(filterTool.inputSchema.properties).toHaveProperty('maxStops');
  r = await call(page, 'apply_filters', { sort: 'price', maxStops: '0', maxPrice: '', airlines: [] });
  expect(r.isError).toBeUndefined();
  let s = await state(page);
  const flights = s.data.items!.view_details!;
  expect(flights.length).toBeGreaterThan(0);
  for (const f of flights) expect(f.text).toContain('Nonstop');

  // 3. open the first flight and pick the Standard fare
  r = await call(page, 'view_details', { key: flights[0]!.key });
  expect(r.isError).toBeUndefined();
  s = await state(page);
  expect(s.data.disabled).toContain('continue_to_checkout');
  expect(s.data.items!.set_fare!.map((f) => f.key)).toEqual(['basic', 'standard', 'flex']);
  await call(page, 'set_fare', { key: 'standard' });
  r = await call(page, 'continue_to_checkout');
  expect(JSON.parse(r.content).url).toMatch(/\/checkout\/TLV-JFK-20270201-\d+\?fare=standard&passengers=2/);

  // 4. the Zod schema rejects a bad card — the agent sees the app's own error
  const traveler = {
    firstName: 'Ada',
    lastName: 'Lovelace',
    dateOfBirth: '1990-12-10',
    email: 'ada@example.com',
    phone: '+972501234567',
    cardholder: 'Ada Lovelace',
    expiry: '12/30',
    cvc: '123',
  };
  r = await call(page, 'review_booking', { ...traveler, cardNumber: '4242424242424241' });
  expect(JSON.parse(r.content)).toMatchObject({ ok: false, errors: [expect.objectContaining({ field: 'cardNumber', message: expect.stringContaining('Card number is invalid') })] });
  r = await call(page, 'review_booking', { ...traveler, cardNumber: '4242424242424242' });
  expect(JSON.parse(r.content)).toMatchObject({ ok: true });
  expect((await tools(page)).find((t) => t.name === 'confirm_and_pay')).toMatchObject({ confirm: true });

  // 5. confirm-gated: the human must approve in the dialog
  const paying = call(page, 'confirm_and_pay');
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('confirm_and_pay');
  await dialog.getByRole('button', { name: 'Allow' }).click();
  r = await paying;
  expect(r.isError).toBeUndefined();
  expect(JSON.parse(r.content).url).toMatch(/^\/confirmation\/BK-[A-Z0-9]{6}$/);
  s = await state(page);
  expect(s.data.headings).toContain('Booking confirmed');
});

test('agent: a denied payment is reported and nothing is booked', async ({ page }) => {
  await ready(page);
  await call(page, 'search_flights', { from: 'TLV', to: 'LHR', date: '2027-03-01', passengers: 1 });
  const s = await state(page);
  await call(page, 'view_details', { key: s.data.items!.view_details![0]!.key });
  await call(page, 'set_fare', { key: 'basic' });
  await call(page, 'continue_to_checkout');
  await call(page, 'review_booking', {
    firstName: 'Ada', lastName: 'Lovelace', dateOfBirth: '1990-12-10', email: 'ada@example.com', phone: '+972501234567',
    cardholder: 'Ada Lovelace', cardNumber: '4242424242424242', expiry: '12/30', cvc: '123',
  });
  const paying = call(page, 'confirm_and_pay');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Deny' }).click();
  const r = await paying;
  expect(r.isError).toBe(true);
  expect(r.content).toMatch(/user declined/i);
  await expect(page).toHaveURL(/\/checkout\//);
});
