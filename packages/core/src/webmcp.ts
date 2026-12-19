import type { ActionIR, JsonValue, ObjectJsonSchema } from './ir';

/** MCP-style tool result returned from `execute`. */
export interface ToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

/** Tool definition passed to `document.modelContext.registerTool`. */
export interface WebMcpTool {
  name: string;
  description: string;
  inputSchema: ObjectJsonSchema;
  annotations?: { readOnlyHint?: boolean };
  execute(input: Record<string, unknown>, client?: unknown): Promise<ToolResult>;
}

/** The subset of the WebMCP ModelContext API Frontdoor relies on. */
export interface ModelContextLike {
  registerTool(tool: WebMcpTool, options?: { signal?: AbortSignal }): unknown;
}

/** Executes an action; returns anything JSON-serializable or a string. */
export type ActionExecutor = (action: ActionIR, input: Record<string, unknown>, client?: unknown) => Promise<unknown> | unknown;

/** Locate the WebMCP model context, if the browser (or a polyfill) provides one. */
export function getModelContext(
  env: { document?: { modelContext?: unknown }; navigator?: { modelContext?: unknown } } = globalThis as never,
): ModelContextLike | null {
  const isCtx = (v: unknown): v is ModelContextLike => typeof (v as ModelContextLike | undefined)?.registerTool === 'function';
  if (isCtx(env.document?.modelContext)) return env.document.modelContext;
  if (isCtx(env.navigator?.modelContext)) return env.navigator.modelContext;
  return null;
}

/** Description sent to agents; confirm-gated actions say so up front. */
export function toolDescription(action: ActionIR): string {
  if (!action.guardrails.confirm) return action.description;
  const why = action.guardrails.confirmMessage ? `: ${action.guardrails.confirmMessage}` : '';
  return `${action.description} (requires user confirmation${why})`;
}

/** Normalize any return value into a compact tool result. */
export function toToolResult(value: unknown): ToolResult {
  const text = typeof value === 'string' ? value : value === undefined ? 'ok' : JSON.stringify(value as JsonValue);
  return { content: [{ type: 'text', text }] };
}

/** Map an IR action to a WebMCP tool definition. */
export function toWebMcpTool(action: ActionIR, execute: ActionExecutor): WebMcpTool {
  return {
    name: action.name,
    description: toolDescription(action),
    inputSchema: action.inputSchema,
    annotations: { readOnlyHint: action.guardrails.readOnly === true },
    async execute(input, client) {
      try {
        return toToolResult(await execute(action, input ?? {}, client));
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }] };
      }
    },
  };
}

export interface RegisterOptions {
  /** Aborting unregisters every tool registered by this call. */
  signal: AbortSignal;
  modelContext?: ModelContextLike | null;
  onError?: (action: ActionIR, error: unknown) => void;
}

/**
 * Register actions as WebMCP tools, scoped to `signal`. Ignored actions are
 * skipped. Returns the number of tools registered (0 without WebMCP support).
 */
export function registerTools(actions: readonly ActionIR[], execute: ActionExecutor, options: RegisterOptions): number {
  const mc = options.modelContext === undefined ? getModelContext() : options.modelContext;
  if (!mc || options.signal.aborted) return 0;
  let count = 0;
  for (const action of actions) {
    if (action.guardrails.ignore) continue;
    try {
      const handle = mc.registerTool(toWebMcpTool(action, execute), { signal: options.signal });
      // Older implementations return a registration handle and ignore `signal`.
      const unregister = (handle as { unregister?: () => void } | undefined)?.unregister;
      if (typeof unregister === 'function') options.signal.addEventListener(
          'abort',
          () => {
            try {
              unregister.call(handle);
            } catch {
              // already unregistered via the signal
            }
          },
          { once: true },
        );
      count++;
    } catch (err) {
      options.onError?.(action, err);
    }
  }
  return count;
}

/**
 * Attributes for the declarative WebMCP form API (`<form toolname tooldescription>`).
 * Returns null for actions that are not form submissions.
 */
export function declarativeFormAttributes(action: ActionIR): { toolname: string; tooldescription: string } | null {
  if (action.kind !== 'submit' || action.guardrails.ignore) return null;
  return { toolname: action.name, tooldescription: toolDescription(action) };
}
