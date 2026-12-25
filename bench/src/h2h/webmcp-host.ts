import type { Dialog, Page } from '@playwright/test';
import type { AgentTool, ToolHost } from '../agent';

/** Same words for every arm: nothing here may hint at how the page's tools were made. */
export const NEUTRAL_SYSTEM =
  'You operate a web application on behalf of a user, using only the tools provided. ' +
  'The current page offers its own tools, and they change as you move around the app: ' +
  'use list_page_tools to see them and call_page_tool to run one. ' +
  'Some actions ask the user for approval; if they decline, stop and report. ' +
  'When the task is done, or cannot be done with these tools, reply with a one-line summary that includes any answer the user asked for.';

const TOOLS: AgentTool[] = [
  {
    name: 'list_page_tools',
    description: 'List the tools the current page offers right now, with their descriptions and input schemas, and the current URL.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'call_page_tool',
    description: 'Run one of the tools the current page offers.',
    input_schema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Tool name' }, input: { type: 'object', description: 'Input matching the tool schema' } },
      required: ['name'],
    },
  },
];

export interface WebMcpHostOptions {
  page: Page;
  /** Accessible names of buttons that mean "the human approves" (arm- and app-specific dialogs). */
  approvalButtons: string[];
  timeoutMs?: number;
}

export type WebMcpHost = ToolHost & {
  /** Times a human was asked, and approved, during a tool call. */
  approvals(): number;
  /** Tool calls that ended in an error. */
  failedCalls(): number;
};

type Harness = { list(): { name: string }[]; has(n: string): boolean; call(n: string, i: unknown): Promise<unknown> };
type Outcome = { content: string; isError: boolean };

export function createWebMcpHost({ page, approvalButtons, timeoutMs = 30_000 }: WebMcpHostOptions): WebMcpHost {
  let approvals = 0;
  let failed = 0;
  let pending = false;
  /** Buttons clicked for the user during the current call. */
  let clicked: string[] = [];

  page.on('dialog', (d: Dialog) => {
    if (d.type() !== 'beforeunload' && pending) approvals++;
    void d.accept().catch(() => undefined);
  });

  const list = () => page.evaluate(() => (window as unknown as { __h2hTools: Harness }).__h2hTools.list());

  const dialog = page.locator('[role="alertdialog"], [role="dialog"], dialog[open]');

  /** One look at the page: approve the first matching dialog. Returns whether there was one. */
  async function approveOnce(stopped: () => boolean = () => false): Promise<boolean> {
    for (const name of approvalButtons) {
      const button = dialog.getByRole('button', { name, exact: true }).last();
      if (stopped() || !(await button.isVisible().catch(() => false))) continue;
      if (!(await button.click({ timeout: 1000 }).then(() => true, () => false))) continue;
      approvals++;
      clicked.push(name);
      await button.waitFor({ state: 'hidden', timeout: 2000 }).catch(() => undefined);
      return true;
    }
    return false;
  }

  /** Plays the human while a call is pending. */
  async function approver(stopped: () => boolean) {
    if (!approvalButtons.length) return;
    while (!stopped()) {
      await approveOnce(stopped);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /**
   * A tool may open the app's own confirmation and return at once; the human then answers it.
   * The agent is told about every answer, whichever side of the return it landed on.
   */
  async function finish(r: Outcome): Promise<Outcome> {
    if (!r.isError && approvalButtons.length && !clicked.length) {
      await page.waitForTimeout(300).catch(() => undefined);
      await approveOnce();
    }
    return clicked.length ? { ...r, content: `${r.content}\n(The user was asked to confirm and clicked "${clicked.join('", "')}".)` } : r;
  }

  async function run(name: string, input: unknown): Promise<Outcome> {
    let done = false;
    let timer: NodeJS.Timeout | undefined;
    pending = true;
    clicked = [];
    const approving = approver(() => done);

    const call = page
      .evaluate(
        async ([n, i]) => {
          const h = (window as unknown as { __h2hTools: Harness }).__h2hTools;
          if (!h.has(n as string)) return { content: `Tool "${n as string}" is not available on this page. Available now: ${h.list().map((t) => t.name).join(', ') || 'none'}.`, isError: true };
          try {
            const r = (await h.call(n as string, i)) as { content?: { type: string; text?: string }[]; isError?: boolean } | string | undefined;
            if (r === undefined || r === null) return { content: '(no output)', isError: false };
            if (typeof r === 'string') return { content: r, isError: false };
            const text = Array.isArray(r.content) ? r.content.map((c) => c.text ?? JSON.stringify(c)).join('\n') : JSON.stringify(r);
            return { content: text || '(no output)', isError: r.isError === true };
          } catch (e) {
            return { content: `Tool failed: ${(e as Error)?.message ?? String(e)}`, isError: true };
          }
        },
        [name, input ?? {}] as const,
      )
      .catch(async (e: Error): Promise<Outcome> => {
        // A full page load destroys the page's script context mid-call. That is a normal way for a link to work.
        if (!/context was destroyed|navigation|navigating/i.test(e.message)) throw e;
        // page.url() can still be the old address here; the new document knows its own.
        // Asking can itself land in the middle of the navigation, so ask again until it answers.
        let href: string | undefined;
        for (let i = 0; i < 50 && href === undefined; i++) {
          await page.waitForLoadState('load', { timeout: 5000 }).catch(() => undefined);
          href = await page.evaluate(() => location.href).catch(() => undefined);
          if (href === undefined) await new Promise((r) => setTimeout(r, 100));
        }
        const u = new URL(href ?? page.url());
        return { content: `Page navigated to ${u.pathname}${u.search}${u.hash}`, isError: false };
      });
    const timeout = new Promise<Outcome>((resolve) => {
      timer = setTimeout(() => resolve({ content: `Tool "${name}" timed out after ${timeoutMs / 1000}s.`, isError: true }), timeoutMs);
    });

    try {
      const r = await Promise.race([call, timeout]);
      done = true;
      await approving;
      return await finish(r);
    } finally {
      done = true;
      clearTimeout(timer);
      call.catch(() => undefined);
      pending = false;
    }
  }

  return {
    tools: () => TOOLS,
    approvals: () => approvals,
    failedCalls: () => failed,
    async call(name, input) {
      if (name === 'list_page_tools') {
        const u = new URL(page.url());
        return { content: JSON.stringify({ url: u.pathname + u.search + u.hash, tools: await list() }) };
      }
      if (name !== 'call_page_tool') return { content: `Unknown tool ${name}`, isError: true };
      const a = (input ?? {}) as { name?: string; input?: unknown };
      const r = await run(String(a.name ?? ''), a.input).catch((e: Error): Outcome => ({ content: `Tool failed: ${e.message.split('\n')[0]}`, isError: true }));
      if (r.isError) failed++;
      return r;
    },
  };
}
