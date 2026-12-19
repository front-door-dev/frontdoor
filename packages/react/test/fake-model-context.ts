import type { ModelContextLike, WebMcpTool } from '@front-door/core';

/** In-memory WebMCP `document.modelContext` honoring AbortSignal unregistration. */
export function fakeModelContext() {
  const tools = new Map<string, { tool: WebMcpTool; signal?: AbortSignal }>();
  const log: string[] = [];
  const mc: ModelContextLike & { tools: typeof tools; log: string[]; names(): string[]; call(name: string, input?: Record<string, unknown>): Promise<unknown> } = {
    tools,
    log,
    registerTool(tool, options) {
      if (tools.has(tool.name)) throw new Error(`duplicate tool ${tool.name}`);
      tools.set(tool.name, { tool, signal: options?.signal });
      log.push(`+${tool.name}`);
      options?.signal?.addEventListener('abort', () => {
        tools.delete(tool.name);
        log.push(`-${tool.name}`);
      });
    },
    names: () => [...tools.keys()].sort(),
    call: async (name, input = {}) => {
      const t = tools.get(name);
      if (!t) throw new Error(`no tool ${name}`);
      return t.tool.execute(input);
    },
  };
  return mc;
}
