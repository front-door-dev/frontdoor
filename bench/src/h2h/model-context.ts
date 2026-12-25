import type { Page } from '@playwright/test';

/**
 * A spec-shaped `document.modelContext`, installed before any page script runs.
 * Every arm of the head-to-head registers its tools here, so all of them are
 * discovered and called the same way. It deliberately replaces a native
 * implementation, so runs don't depend on the browser build.
 */
export async function installModelContext(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Tool = { name: string; description?: string; inputSchema?: unknown; annotations?: unknown; execute: (input: unknown, client: unknown) => unknown };
    const tools = new Map<string, Tool>();
    const context = new EventTarget();
    const changed = () => context.dispatchEvent(new Event('toolchange'));
    const client = { requestUserInteraction: async (cb: () => unknown) => cb() };
    const describe = (t: Tool) => ({ name: t.name, description: t.description ?? '', inputSchema: t.inputSchema ?? { type: 'object', properties: {} } });

    const api = {
      registerTool(tool: Tool, options?: { signal?: AbortSignal }) {
        if (!tool?.name || typeof tool.execute !== 'function') throw new TypeError('A tool needs a name and an execute function');
        if (tools.has(tool.name)) throw new DOMException(`Duplicate tool ${tool.name}`, 'InvalidStateError');
        if (options?.signal?.aborted) return;
        tools.set(tool.name, tool);
        options?.signal?.addEventListener('abort', () => {
          // Only drop this registration, not a later one that reused the name.
          if (tools.get(tool.name) === tool) {
            tools.delete(tool.name);
            changed();
          }
        });
        changed();
      },
      async getTools() {
        return [...tools.values()].map((t) => ({ ...describe(t), annotations: t.annotations }));
      },
      async executeTool(tool: { name: string } | string, input: unknown) {
        const name = typeof tool === 'string' ? tool : tool.name;
        const found = tools.get(name);
        if (!found) throw new DOMException(`Tool ${name} is not registered`, 'NotFoundError');
        return found.execute(typeof input === 'string' ? JSON.parse(input) : (input ?? {}), client);
      },
    };
    Object.defineProperties(context, Object.getOwnPropertyDescriptors(api));
    Object.defineProperty(document, 'modelContext', { value: context, configurable: true });
    // Harness-side view. Non-enumerable, so apps are unlikely to notice it.
    Object.defineProperty(window, '__h2hTools', {
      value: { list: () => [...tools.values()].map(describe), has: (n: string) => tools.has(n), call: api.executeTool },
    });
  });
}
