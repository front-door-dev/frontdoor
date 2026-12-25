import { expect, test } from '@playwright/test';
import { createWebMcpHost, installModelContext, runAgent, scriptedFrontdoor, TASKS, type ToolHost } from '@front-door/bench';

/**
 * Parity check for the head-to-head benchmark: its neutral host, which knows
 * nothing about Frontdoor, must be able to finish the same booking as the
 * dedicated host. Otherwise the comparison would handicap Frontdoor.
 */
test('neutral WebMCP host books a flight with one approval', async ({ page }) => {
  await installModelContext(page);
  await page.goto('/');
  await page.waitForFunction(() => (window as unknown as { __h2hTools: { has(n: string): boolean } }).__h2hTools.has('search_flights'));
  const neutral = createWebMcpHost({ page, approvalButtons: ['Allow'] });
  // The scripted model calls page tools by name, so route those calls through call_page_tool.
  const host: ToolHost = { tools: neutral.tools, call: (name, input) => neutral.call('call_page_tool', { name, input }) };

  const r = await runAgent({ create: scriptedFrontdoor(TASKS[0]!), host, task: TASKS[0]!.prompt });

  expect(r.stopReason).toBe('end_turn');
  expect(r.toolCalls.filter((c) => c.isError)).toEqual([]);
  await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
  expect(neutral.approvals()).toBe(1);
});
