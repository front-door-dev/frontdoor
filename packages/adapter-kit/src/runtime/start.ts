import { MANIFEST_PATH, toToolResult, validateManifest, type ActionExecutor, type FrontdoorManifest, type ModelContextLike, type WebMcpTool } from '@front-door/core';
import { installBridge } from './bridge';
import { createExecutor, type SettleOptions } from './executor';
import type { ConfirmFn } from './guardrails';
import { LifecycleManager } from './lifecycle';
import { readPage, type ReadOptions } from './read';
import { StateTracker } from './state';

export interface FrontdoorRuntimeOptions {
  /** Manifest from `virtual:frontdoor/manifest`. Omit to fetch `manifestUrl`. */
  manifest?: FrontdoorManifest;
  /** Where to fetch the manifest when none is given. */
  manifestUrl?: string;
  /** Live updates in dev: the `subscribe` export of `virtual:frontdoor/manifest`. */
  subscribe?: (listener: (manifest: FrontdoorManifest) => void) => () => void;
  /** Register WebMCP tools with the browser (default true). */
  register?: boolean;
  /** Called on manifest and tool registration errors. Frontdoor never throws into your app. */
  onError?: (error: Error) => void;
  /** WebMCP model context override (tests, polyfills). `null` disables registration. */
  modelContext?: ModelContextLike | null;
  /** Runs an action against the live UI. Default: the deterministic DOM executor. */
  execute?: ActionExecutor;
  /** Expose `window.__frontdoor` for agents without WebMCP (default true). */
  bridge?: boolean;
  /** Ask the human before confirm-gated actions (default: built-in dialog / WebMCP requestUserInteraction). */
  confirm?: ConfirmFn;
  /** How the executor decides that the page has settled. */
  settle?: SettleOptions;
}

export type FrontdoorStatus = 'loading' | 'ready' | 'error';

export interface FrontdoorRuntime {
  readonly status: FrontdoorStatus;
  readonly manifest: FrontdoorManifest | undefined;
  readonly error: Error | undefined;
  /** Names of the tools usable right now. */
  readonly tools: readonly string[];
  /** Called after any of the above changes. Returns an unsubscribe function. */
  onChange(listener: () => void): () => void;
  stop(): void;
}

/** Validate a manifest. A bad action is dropped and logged so it never takes the others down. */
function checked(input: unknown): FrontdoorManifest {
  let { errors } = validateManifest(input);
  const bad = new Set<number>();
  for (const e of errors) {
    const m = /^actions\[(\d+)\]/.exec(e);
    if (m) bad.add(Number(m[1]));
  }
  if (bad.size && Array.isArray((input as FrontdoorManifest).actions)) {
    const all = (input as FrontdoorManifest).actions;
    for (const i of bad) console.error(`[frontdoor] Left out tool ${all[i]?.name ?? `#${i}`}: ${errors.filter((e) => e.startsWith(`actions[${i}]`)).join('; ')}`);
    input = { ...(input as FrontdoorManifest), actions: all.filter((_, i) => !bad.has(i)) };
    errors = validateManifest(input).errors;
  }
  if (errors.length) throw new Error(`Invalid Frontdoor manifest: ${errors.slice(0, 3).join('; ')}`);
  return input as FrontdoorManifest;
}

/** Make the current page agent-ready. Browser only: call it after the app has started. */
export function startFrontdoor(options: FrontdoorRuntimeOptions = {}): FrontdoorRuntime {
  const { register = true, bridge = true, manifestUrl = MANIFEST_PATH } = options;
  const report = options.onError ?? ((e: Error) => console.error(`[frontdoor] ${e.message}`));
  const execute = options.execute ?? createExecutor({ confirm: options.confirm, settle: options.settle });
  const listeners = new Set<() => void>();
  let status: FrontdoorStatus = 'loading';
  let manifest: FrontdoorManifest | undefined;
  let error: Error | undefined;
  let tools: readonly string[] = [];
  let manager: LifecycleManager | undefined;
  let uninstallBridge: (() => void) | undefined;
  let stopped = false;
  const changed = () => {
    for (const fn of listeners) fn();
  };

  const tracker = new StateTracker({ manifest: () => manifest });
  const builtins: WebMcpTool[] = [
    {
      name: 'frontdoor_state',
      description:
        'Get the current page state: route, available tools, list items with their keys, messages, disabled tools and form errors. Call this first; every other tool returns a compact diff of this state.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      execute: async () => toToolResult(tracker.current()),
    },
    {
      name: 'frontdoor_read',
      description: 'Read the main content of the current page (descriptions, tables, policies, reviews, open dialogs) as compact text. Pass section to read only one heading.',
      inputSchema: {
        type: 'object',
        properties: {
          section: { type: 'string', description: 'Optional heading text to read only that section.' },
          maxChars: { type: 'number', description: 'Max characters to return (default 4000).' },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      execute: async (input) => toToolResult(readPage(document, (input ?? {}) as ReadOptions)),
    },
  ];

  const use = (next: unknown) => {
    if (stopped) return;
    try {
      manifest = checked(next);
      status = 'ready';
      error = undefined;
    } catch (e) {
      error = e as Error;
      if (!manifest) status = 'error';
      report(error);
      return changed();
    }
    if (bridge) uninstallBridge ??= installBridge({ window, manifest: () => manifest, tracker, execute });
    if (register && manager) manager.setManifest(manifest);
    else if (register) {
      manager = new LifecycleManager({
        manifest,
        modelContext: options.modelContext,
        builtins,
        execute: async (action, input, client) => {
          const result = await execute(action, input, client);
          const diff = tracker.diff();
          return result && typeof result === 'object' && !Array.isArray(result) ? { ...(result as object), diff } : { result, diff };
        },
        onChange: (names) => {
          tools = names;
          changed();
        },
        onError: (action, err) => report(new Error(`Could not register tool ${action.name}: ${(err as Error)?.message ?? String(err)}`)),
      });
      manager.start();
    }
    changed();
  };

  const loading = new AbortController();
  if (options.manifest) use(options.manifest);
  else
    fetch(manifestUrl, { signal: loading.signal, headers: { accept: 'application/json' } })
      .then((r) => {
        if (!r.ok) throw new Error(`Could not load Frontdoor manifest from ${manifestUrl}: HTTP ${r.status}`);
        return r.json() as Promise<unknown>;
      })
      .then(use)
      .catch((e: Error) => {
        if (stopped) return;
        status = 'error';
        error = e;
        report(e);
        changed();
      });
  const unsubscribe = options.subscribe?.(use);

  return {
    get status() {
      return status;
    },
    get manifest() {
      return manifest;
    },
    get error() {
      return error;
    },
    get tools() {
      return tools;
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      loading.abort();
      unsubscribe?.();
      uninstallBridge?.();
      manager?.stop();
      listeners.clear();
    },
  };
}
