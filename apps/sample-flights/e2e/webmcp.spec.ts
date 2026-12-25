import { expect, test, type Page } from '@playwright/test';

/**
 * The WebMCP path (document.modelContext.registerTool), not the bridge.
 * Uses the browser's native implementation when present; otherwise installs a
 * spec-shaped registry before the app loads (registerTool + AbortSignal,
 * execute(input, client) with client.requestUserInteraction).
 */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    type Tool = { name: string; description: string; inputSchema: unknown; annotations?: unknown; execute: (input: unknown, client: unknown) => Promise<unknown> };
    const w = window as unknown as { __webmcp: { native: boolean; tools: Map<string, Tool>; log: string[] } };
    const native = !!(document as unknown as { modelContext?: unknown }).modelContext || !!(navigator as unknown as { modelContext?: unknown }).modelContext;
    w.__webmcp = { native, tools: new Map(), log: [] };
    if (native) return;
    const registry = {
      registerTool(tool: Tool, options?: { signal?: AbortSignal }) {
        if (w.__webmcp.tools.has(tool.name)) throw new DOMException(`Duplicate tool ${tool.name}`, 'InvalidStateError');
        w.__webmcp.tools.set(tool.name, tool);
        w.__webmcp.log.push(`+${tool.name}`);
        options?.signal?.addEventListener('abort', () => {
          w.__webmcp.tools.delete(tool.name);
          w.__webmcp.log.push(`-${tool.name}`);
        });
      },
    };
    Object.defineProperty(document, 'modelContext', { value: registry, configurable: true });
  });
});

const names = (page: Page) => page.evaluate(() => [...(window as unknown as { __webmcp: { tools: Map<string, unknown> } }).__webmcp.tools.keys()].sort());
/** Invoke a tool the way an in-browser agent would; the client can request user interaction. */
const invoke = (page: Page, name: string, input: Record<string, unknown> = {}) =>
  page.evaluate(
    async ([n, i]) => {
      const tool = (window as unknown as { __webmcp: { tools: Map<string, { execute(i: unknown, c: unknown): Promise<{ content: { text: string }[]; isError?: boolean }> }> } }).__webmcp.tools.get(n as string);
      if (!tool) throw new Error(`tool ${n} not registered`);
      const client = { requestUserInteraction: async (cb: () => Promise<unknown>) => cb() };
      const r = await tool.execute(i, client);
      return { text: r.content[0]!.text, isError: !!r.isError };
    },
    [name, input] as const,
  );

test('tools register per route and unregister via AbortSignal on navigation', async ({ page }) => {
  await page.goto('/');
  await expect.poll(() => names(page)).toEqual(['frontdoor_read', 'frontdoor_state', 'go_to_sky_book', 'search_flights']);
  const meta = await page.evaluate(() => {
    const t = (window as unknown as { __webmcp: { tools: Map<string, { description: string; inputSchema: { properties?: Record<string, { default?: unknown }>; required?: string[] }; annotations?: { readOnlyHint?: boolean } }> } }).__webmcp.tools;
    return { search: t.get('search_flights')!, state: t.get('frontdoor_state')!, read: t.get('frontdoor_read')! };
  });
  expect(meta.search.inputSchema.required).toEqual(expect.arrayContaining(['from', 'to', 'date']));
  expect(meta.search.inputSchema.properties?.passengers).toMatchObject({ default: 1 });
  expect(meta.state.annotations?.readOnlyHint).toBe(true);
  expect(meta.read.annotations?.readOnlyHint).toBe(true);

  const r = await invoke(page, 'search_flights', { from: 'TLV', to: 'CDG', date: '2027-04-01', passengers: 1 });
  expect(r.isError).toBe(false);
  await expect(page).toHaveURL(/\/results\?/);
  await expect.poll(() => names(page)).toEqual(['apply_filters', 'clear_filters', 'frontdoor_read', 'frontdoor_state', 'go_to_sky_book', 'view_details']);
  const log = await page.evaluate(() => (window as unknown as { __webmcp: { log: string[] } }).__webmcp.log);
  expect(log).toContain('-search_flights');
});

test('confirm-gated tool pauses via client.requestUserInteraction until the human allows', async ({ page }) => {
  await page.goto('/');
  await expect.poll(() => names(page)).toContain('search_flights');
  await invoke(page, 'search_flights', { from: 'TLV', to: 'ATH', date: '2027-05-01', passengers: 1 });
  const state = JSON.parse((await invoke(page, 'frontdoor_state')).text);
  await invoke(page, 'view_details', { key: state.data.items.view_details[0].key });
  await invoke(page, 'set_fare', { key: 'flex' });
  await invoke(page, 'continue_to_checkout');
  await invoke(page, 'review_booking', {
    firstName: 'Ada', lastName: 'Lovelace', dateOfBirth: '1990-12-10', email: 'ada@example.com', phone: '+972501234567',
    cardholder: 'Ada Lovelace', cardNumber: '4242424242424242', expiry: '12/30', cvc: '123',
  });
  const paying = invoke(page, 'confirm_and_pay');
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Pay for this booking?');
  await expect(dialog).toContainText('confirm_and_pay');
  await dialog.getByRole('button', { name: 'Allow' }).click();
  const r = await paying;
  expect(r.isError).toBe(false);
  await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
  expect(JSON.parse(r.text).diff.length).toBeGreaterThan(0);
});

test('confirm dialog fits within a 320px narrow mobile viewport with both buttons visible', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/');
  await expect.poll(() => names(page)).toContain('search_flights');
  await invoke(page, 'search_flights', { from: 'TLV', to: 'CDG', date: '2027-04-01', passengers: 1 });
  const state = JSON.parse((await invoke(page, 'frontdoor_state')).text);
  await invoke(page, 'view_details', { key: state.data.items.view_details[0].key });
  await invoke(page, 'set_fare', { key: 'standard' });
  await invoke(page, 'continue_to_checkout');
  await invoke(page, 'review_booking', {
    firstName: 'Ada', lastName: 'Lovelace', dateOfBirth: '1990-12-10', email: 'ada@example.com', phone: '+972501234567',
    cardholder: 'Ada Lovelace', cardNumber: '4242424242424242', expiry: '12/30', cvc: '123',
  });
  const paying = invoke(page, 'confirm_and_pay');
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  const denyBox = await dialog.getByRole('button', { name: 'Deny' }).boundingBox();
  const allowBox = await dialog.getByRole('button', { name: 'Allow' }).boundingBox();
  expect(denyBox).not.toBeNull();
  expect(allowBox).not.toBeNull();
  expect(denyBox!.x).toBeGreaterThanOrEqual(0);
  expect(denyBox!.x + denyBox!.width).toBeLessThanOrEqual(320);
  expect(allowBox!.x).toBeGreaterThanOrEqual(0);
  expect(allowBox!.x + allowBox!.width).toBeLessThanOrEqual(320);
  await dialog.getByRole('button', { name: 'Allow' }).click();
  await paying;
});
