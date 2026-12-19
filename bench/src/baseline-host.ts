import type { Page } from '@playwright/test';
import type { AgentTool, ToolHost } from './agent';

/**
 * Baseline for the benchmark: the usual way agents drive sites today.
 * The model reads the page (cleaned HTML or Playwright's accessibility
 * snapshot) and acts with generic role/name-addressed browser tools. Every
 * action returns a fresh page reading, as screen-scraping agents do.
 */
export type Observation = 'html' | 'aria';

const ROLE = {
  role: { type: 'string', description: 'ARIA role, e.g. button, link, textbox, combobox, checkbox, radio' },
  name: { type: 'string', description: 'Accessible name (label or visible text)' },
} as const;

export function scrapingTools(mode: Observation): AgentTool[] {
  return [
    {
      name: 'read_page',
      description: mode === 'html' ? 'Return the current URL and the page HTML.' : 'Return the current URL and the page accessibility snapshot.',
      input_schema: { type: 'object', properties: {} },
    },
    {
      name: 'click',
      description: 'Click the element with this role and accessible name. Returns the page afterwards.',
      input_schema: { type: 'object', properties: { ...ROLE }, required: ['role', 'name'] },
    },
    {
      name: 'fill',
      description: 'Type a value into the field with this role and accessible name. Returns the page afterwards.',
      input_schema: { type: 'object', properties: { ...ROLE, value: { type: 'string' } }, required: ['role', 'name', 'value'] },
    },
    {
      name: 'select_option',
      description: 'Choose an option (by label or value) in the select with this role and name. Returns the page afterwards.',
      input_schema: { type: 'object', properties: { ...ROLE, value: { type: 'string' } }, required: ['role', 'name', 'value'] },
    },
  ];
}

/** Strip what no agent reads: scripts, styles, svg, comments, runs of whitespace. */
export function cleanHtml(html: string): string {
  return html
    .replace(/<(script|style|svg|noscript)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

type Args = { role: string; name: string; value?: string };

export function createScrapingHost(page: Page, mode: Observation = 'html'): ToolHost {
  const read = async () => {
    await page.waitForLoadState('networkidle').catch(() => undefined);
    // Read a settled page: no DOM mutations for 150ms (max 3s).
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          let timer = setTimeout(done, 150);
          const cap = setTimeout(done, 3000);
          const mo = new MutationObserver(() => {
            clearTimeout(timer);
            timer = setTimeout(done, 150);
          });
          mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
          function done() {
            mo.disconnect();
            clearTimeout(timer);
            clearTimeout(cap);
            resolve();
          }
        }),
    );
    const body = mode === 'html' ? cleanHtml(await page.locator('body').innerHTML()) : await page.locator('body').ariaSnapshot();
    return `URL: ${page.url()}\n${body}`;
  };
  // Exact accessible name first; fall back to a substring match, as a lenient agent tool would.
  const target = async (a: Args) => {
    const role = a.role as Parameters<Page['getByRole']>[0];
    const exact = page.getByRole(role, { name: a.name, exact: true });
    return ((await exact.count()) ? exact : page.getByRole(role, { name: a.name })).first();
  };

  return {
    tools: () => scrapingTools(mode),
    async call(name, input) {
      const a = (input ?? {}) as Args;
      try {
        if (name === 'click') await (await target(a)).click({ timeout: 3000 });
        else if (name === 'fill') await (await target(a)).fill(a.value ?? '', { timeout: 3000 });
        else if (name === 'select_option') await (await target(a)).selectOption(a.value ?? '', { timeout: 3000 });
        else if (name !== 'read_page') return { content: `Unknown tool ${name}`, isError: true };
      } catch (e) {
        return { content: `${(e as Error).message.split('\n')[0]}\n${await read()}`, isError: true };
      }
      return { content: await read() };
    },
  };
}
