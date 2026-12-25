import type { Page } from '@playwright/test';
import type { FrontdoorManifest } from '@front-door/core';
import type { ToolHost } from './agent';
import { toolsFromManifest } from './frontdoor-tools';

export interface ApprovalRequest {
  name: string;
  input: unknown;
  message: string;
}

export interface PlaywrightHostOptions {
  page: Page;
  manifest: FrontdoorManifest;
  /** Stands in for the human at the confirm dialog. Default: deny. */
  approve?: (req: ApprovalRequest) => boolean | Promise<boolean>;
}

type Bridge = {
  callTool(n: string, a: unknown): Promise<{ content: string; isError?: true; diff: unknown[] }>;
  getState(): Promise<{ tools: string[] }>;
  read(opts?: unknown): Promise<string>;
};

/** Executes tools through the page's headless bridge (`window.__frontdoor`). */
export function createPlaywrightHost({ page, manifest, approve = () => false }: PlaywrightHostOptions): ToolHost {
  const tools = toolsFromManifest(manifest);
  const confirmed = new Set(manifest.actions.filter((a) => a.guardrails.confirm).map((a) => a.name));
  const state = () => page.evaluate(() => (window as unknown as { __frontdoor: Bridge }).__frontdoor.getState());

  return {
    tools: () => tools,
    async call(name, input) {
      if (name === 'frontdoor_state') return { content: JSON.stringify(await state()) };
      if (name === 'frontdoor_read') {
        const text = await page.evaluate((opts) => (window as unknown as { __frontdoor: Bridge }).__frontdoor.read(opts ?? {}), input);
        return { content: text };
      }
      const live = (await state()).tools;
      if (!live.includes(name)) {
        return { content: `Tool "${name}" is not available on this page. Available now: ${live.join(', ')}.`, isError: true };
      }
      const pending = page.evaluate(
        ([n, a]) => (window as unknown as { __frontdoor: Bridge }).__frontdoor.callTool(n as string, a ?? {}),
        [name, input] as const,
      );
      if (confirmed.has(name)) {
        const dialog = page.getByRole('alertdialog');
        await dialog.waitFor();
        const message = (await dialog.textContent()) ?? '';
        const ok = await approve({ name, input, message });
        await dialog.getByRole('button', { name: ok ? 'Allow' : 'Deny' }).click();
      }
      const r = await pending;
      const diff = r.diff.length ? `\nChanged: ${JSON.stringify(r.diff)}` : '';
      return { content: r.content + diff, isError: !!r.isError };
    },
  };
}
