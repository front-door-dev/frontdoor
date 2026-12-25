import { diffState } from './diff';
import type { ActionIR, JsonValue, ObjectJsonSchema, StateNode } from './ir';

/**
 * Frontdoor JSON/Diff bridge: a transport-agnostic, JSON-RPC-flavoured protocol
 * for agents that do not speak WebMCP (headless browsers, server-side agents).
 * It exposes the same tools as WebMCP, and every call returns a compact state
 * diff instead of a fresh DOM dump. Spec: docs/protocol/bridge.md
 */
export const BRIDGE_VERSION = 1 as const;

export type BridgeRequest =
  | { v: 1; id: number | string; method: 'tools/list' }
  | { v: 1; id: number | string; method: 'tools/call'; params: { name: string; arguments: Record<string, unknown> } }
  | { v: 1; id: number | string; method: 'state/get' }
  | { v: 1; id: number | string; method: 'page/read'; params?: { section?: string; maxChars?: number } };

export interface BridgeTool {
  name: string;
  description: string;
  inputSchema: ObjectJsonSchema;
  confirm?: true;
}

/** Compact diff op: `["+"|"~", path, value]` or `["-", path]`. */
export type CompactOp = ['+' | '~', string, JsonValue] | ['-', string];

export type BridgeResult =
  | { tools: BridgeTool[] }
  | { content: string; isError?: true; diff: CompactOp[] }
  | { state: StateNode }
  | { content: string };

export interface BridgeError {
  code: number;
  message: string;
}

export type BridgeResponse = { v: 1; id: number | string; result: BridgeResult } | { v: 1; id: number | string | null; error: BridgeError };

export const BRIDGE_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  unknownMethod: -32601,
  invalidParams: -32602,
} as const;

export interface BridgeHostOptions {
  listActions(): readonly ActionIR[];
  /** Whether an action is available right now (route/component mounted). Defaults to true. */
  isAvailable?(action: ActionIR): boolean;
  getState(): StateNode | Promise<StateNode>;
  readPage?(options?: { section?: string; maxChars?: number }): string | Promise<string>;
  callAction(action: ActionIR, input: Record<string, unknown>): Promise<unknown>;
}

const toCompact = (state: StateNode, next: StateNode): CompactOp[] =>
  diffState(state as unknown as JsonValue, next as unknown as JsonValue).ops.map((op) =>
    op.op === 'remove' ? ['-', op.path] : [op.op === 'add' ? '+' : '~', op.path, op.value],
  );

/** Server side of the bridge; wire `handle` to any transport (postMessage, CDP binding, HTTP...). */
export function createBridgeHost(options: BridgeHostOptions) {
  const available = () => options.listActions().filter((a) => !a.guardrails.ignore && (options.isAvailable?.(a) ?? true));

  async function handle(request: BridgeRequest): Promise<BridgeResponse> {
    const { id } = request;
    const fail = (code: number, message: string): BridgeResponse => ({ v: BRIDGE_VERSION, id, error: { code, message } });
    switch (request.method) {
      case 'tools/list':
        return {
          v: BRIDGE_VERSION,
          id,
          result: {
            tools: available().map((a) => ({
              name: a.name,
              description: a.description,
              inputSchema: a.inputSchema,
              ...(a.guardrails.confirm ? { confirm: true as const } : {}),
            })),
          },
        };
      case 'state/get':
        return { v: BRIDGE_VERSION, id, result: { state: await options.getState() } };
      case 'page/read':
        if (!options.readPage) return fail(BRIDGE_ERRORS.unknownMethod, 'page/read is not supported by this host');
        return { v: BRIDGE_VERSION, id, result: { content: await options.readPage(request.params) } };
      case 'tools/call': {
        if (request.params?.name === 'frontdoor_read' && options.readPage) {
          const content = await options.readPage(request.params.arguments as { section?: string; maxChars?: number } | undefined);
          return { v: BRIDGE_VERSION, id, result: { content, diff: [] } };
        }
        if (request.params?.name === 'frontdoor_state') {
          return { v: BRIDGE_VERSION, id, result: { content: JSON.stringify(await options.getState()), diff: [] } };
        }
        const action = available().find((a) => a.name === request.params?.name);
        if (!action) return fail(BRIDGE_ERRORS.invalidParams, `unknown tool "${request.params?.name}"`);
        const before = await options.getState();
        let content: string;
        let isError = false;
        try {
          const out = await options.callAction(action, request.params.arguments ?? {});
          content = typeof out === 'string' ? out : out === undefined ? 'ok' : JSON.stringify(out);
        } catch (err) {
          content = err instanceof Error ? err.message : String(err);
          isError = true;
        }
        const diff = toCompact(before, await options.getState());
        return { v: BRIDGE_VERSION, id, result: isError ? { content, isError: true, diff } : { content, diff } };
      }
      default:
        return fail(BRIDGE_ERRORS.unknownMethod, `unknown method "${(request as { method: string }).method}"`);
    }
  }

  return { handle };
}

/** Parse and minimally validate an incoming bridge message. */
export function parseBridgeMessage(input: unknown): { ok: true; message: BridgeRequest } | { ok: false; error: BridgeError } {
  let msg: unknown = input;
  if (typeof input === 'string') {
    try {
      msg = JSON.parse(input);
    } catch {
      return { ok: false, error: { code: BRIDGE_ERRORS.parse, message: 'parse error' } };
    }
  }
  const m = msg as Partial<BridgeRequest> | null;
  if (!m || typeof m !== 'object') return { ok: false, error: { code: BRIDGE_ERRORS.invalidRequest, message: 'invalid request' } };
  if (m.v !== BRIDGE_VERSION) return { ok: false, error: { code: BRIDGE_ERRORS.invalidRequest, message: 'unsupported bridge version' } };
  if ((typeof m.id !== 'number' && typeof m.id !== 'string') || typeof m.method !== 'string')
    return { ok: false, error: { code: BRIDGE_ERRORS.invalidRequest, message: 'invalid request' } };
  return { ok: true, message: m as BridgeRequest };
}
