import {
  BRIDGE_VERSION,
  createBridgeHost,
  parseBridgeMessage,
  type ActionExecutor,
  type BridgeResponse,
  type BridgeTool,
  type CompactOp,
  type FrontdoorManifest,
  type StateNode,
} from '@front-door/core';
import type { StateTracker } from './state';
import { readPage, type ReadOptions } from './read';

/** `window.__frontdoor`: the JSON/Diff bridge for agents without WebMCP (headless browsers, extensions). */
export interface FrontdoorWindowApi {
  version: typeof BRIDGE_VERSION;
  manifest(): FrontdoorManifest | undefined;
  /** Raw protocol entry point (object or JSON string). See docs/protocol/bridge.md. */
  handle(message: unknown): Promise<BridgeResponse>;
  listTools(): Promise<BridgeTool[]>;
  callTool(name: string, args?: Record<string, unknown>): Promise<{ content: string; isError?: true; diff: CompactOp[] }>;
  getState(): Promise<StateNode>;
  read(options?: ReadOptions): Promise<string>;
}

export interface BridgeOptions {
  window: Window;
  manifest: () => FrontdoorManifest | undefined;
  tracker: StateTracker;
  execute: ActionExecutor;
}

/** Install `window.__frontdoor` + a postMessage transport. Returns an uninstaller. */
export function installBridge({ window: win, manifest, tracker, execute }: BridgeOptions): () => void {
  const host = createBridgeHost({
    listActions: () => {
      const live = new Set(tracker.snapshot().tools);
      return (manifest()?.actions ?? []).filter((a) => live.has(a.name));
    },
    getState: () => tracker.snapshot(),
    readPage: (opts) => readPage(win.document, opts),
    callAction: (action, input) => Promise.resolve(execute(action, input, undefined)),
  });

  const handle = async (message: unknown): Promise<BridgeResponse> => {
    const parsed = parseBridgeMessage(message);
    if (!parsed.ok) return { v: BRIDGE_VERSION, id: null, error: parsed.error };
    return host.handle(parsed.message);
  };
  let seq = 0;
  const call = async (method: string, params?: unknown) => {
    const res = await handle({ v: BRIDGE_VERSION, id: `fd-${++seq}`, method, ...(params ? { params } : {}) });
    if ('error' in res) throw new Error(res.error.message);
    return res.result;
  };

  const api: FrontdoorWindowApi = {
    version: BRIDGE_VERSION,
    manifest,
    handle,
    listTools: async () => ((await call('tools/list')) as { tools: BridgeTool[] }).tools,
    callTool: async (name, args = {}) => (await call('tools/call', { name, arguments: args })) as { content: string; isError?: true; diff: CompactOp[] },
    getState: async () => ((await call('state/get')) as { state: StateNode }).state,
    read: async (opts) => ((await call('page/read', opts)) as { content: string }).content,
  };

  const onMessage = (e: MessageEvent) => {
    if (e.source !== win && e.source !== null) return;
    const req = (e.data as { __frontdoor?: unknown } | null)?.__frontdoor;
    if (req === undefined) return;
    void handle(req).then((response) => win.postMessage({ __frontdoor_response: response }, '*'));
  };

  const w = win as Window & { __frontdoor?: FrontdoorWindowApi };
  w.__frontdoor = api;
  win.addEventListener('message', onMessage);
  return () => {
    win.removeEventListener('message', onMessage);
    if (w.__frontdoor === api) delete w.__frontdoor;
  };
}
