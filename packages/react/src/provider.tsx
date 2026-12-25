import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MANIFEST_PATH, toToolResult, validateManifest, type ActionExecutor, type FrontdoorManifest, type ModelContextLike, type WebMcpTool } from '@front-door/core';
import { LifecycleManager } from './lifecycle';
import { createExecutor } from './executor';
import { StateTracker } from './state';
import { readPage, type ReadOptions } from './read';
import { installBridge } from './bridge';
import type { ConfirmFn } from './guardrails';
import { FrontdoorContext, type FrontdoorContextValue } from './context';

type LoadState = Omit<FrontdoorContextValue, 'tools'>;

export interface FrontdoorProviderProps {
  children?: ReactNode;
  /** Manifest from `virtual:frontdoor/manifest`. Omit to fetch `manifestUrl`. */
  manifest?: FrontdoorManifest;
  /** Where to fetch the manifest when no `manifest` prop is given. */
  manifestUrl?: string;
  /** Live updates (dev HMR): `subscribe` export of `virtual:frontdoor/manifest`. */
  subscribe?: (listener: (manifest: FrontdoorManifest) => void) => () => void;
  /** Register WebMCP tools with the browser (default true). */
  register?: boolean;
  /** Called on manifest load/validation errors and tool errors. Frontdoor never throws into your app. */
  onError?: (error: Error) => void;
  /** WebMCP model context override (tests / polyfills). Default: `document.modelContext`. `null` disables registration. */
  modelContext?: ModelContextLike | null;
  /** Executes an action against the live UI. Default: the deterministic DOM executor. */
  execute?: ActionExecutor;
  /** Expose `window.__frontdoor` (JSON/Diff bridge for non-WebMCP agents). Default true. */
  bridge?: boolean;
  /** Ask the human before confirm-gated actions (default: built-in dialog / WebMCP requestUserInteraction). */
  confirm?: ConfirmFn;
}

/**
 * Validate a manifest. A bad action is dropped (and logged) so one broken tool
 * never takes the others down; anything else wrong is an error.
 */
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

/** Without an onError, failures are still visible in the console. */
const logError = (e: Error) => console.error(`[frontdoor] ${e.message}`);

/**
 * Makes the app agent-ready: loads the compiled manifest and (in later layers)
 * registers WebMCP tools as their components mount.
 */
export function FrontdoorProvider({ children, manifest: given, manifestUrl = MANIFEST_PATH, subscribe, register = true, onError, modelContext, execute: customExecute, confirm, bridge = true }: FrontdoorProviderProps) {
  const defaultExecute = useMemo(() => createExecutor({ confirm }), [confirm]);
  const execute = customExecute ?? defaultExecute;
  const initial = useMemo<LoadState>(() => {
    if (!given) return { status: 'loading' };
    try {
      return { status: 'ready', manifest: checked(given) };
    } catch (e) {
      return { status: 'error', error: e as Error };
    }
  }, [given]);
  const [state, setState] = useState<LoadState>(initial);
  useEffect(() => setState(initial), [initial]);

  useEffect(() => {
    if (state.error) (onError ?? logError)(state.error);
  }, [state.error]);

  useEffect(() => {
    if (given) return;
    const ctrl = new AbortController();
    fetch(manifestUrl, { signal: ctrl.signal, headers: { accept: 'application/json' } })
      .then((r) => {
        if (!r.ok) throw new Error(`Could not load Frontdoor manifest from ${manifestUrl}: HTTP ${r.status}`);
        return r.json() as Promise<unknown>;
      })
      .then((json) => setState({ status: 'ready', manifest: checked(json) }))
      .catch((e: Error) => {
        if (!ctrl.signal.aborted) setState({ status: 'error', error: e });
      });
    return () => ctrl.abort();
  }, [given, manifestUrl]);

  useEffect(() => {
    if (!subscribe) return;
    return subscribe((next) => {
      try {
        setState({ status: 'ready', manifest: checked(next) });
      } catch (e) {
        setState((s) => ({ ...s, error: e as Error }));
      }
    });
  }, [subscribe]);

  const [tools, setTools] = useState<string[]>([]);
  const managerRef = useRef<LifecycleManager | null>(null);
  const executeRef = useRef(execute);
  executeRef.current = execute;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const manifest = state.manifest;
  const manifestRef = useRef(manifest);
  manifestRef.current = manifest;
  const trackerRef = useRef<StateTracker | null>(null);
  if (!trackerRef.current && typeof document !== 'undefined') trackerRef.current = new StateTracker({ manifest: () => manifestRef.current });

  useEffect(() => {
    if (!register || !manifest || typeof document === 'undefined') return;
    if (managerRef.current) {
      managerRef.current.setManifest(manifest);
      return;
    }
    const tracker = trackerRef.current!;
    const stateTool: WebMcpTool = {
      name: 'frontdoor_state',
      description:
        'Get the current page state: route, available tools, list items with their keys, messages, disabled tools and form errors. Call this first; every other tool returns a compact diff of this state.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      execute: async () => toToolResult(tracker.current()),
    };
    const readTool: WebMcpTool = {
      name: 'frontdoor_read',
      description:
        'Read the main content of the current page (descriptions, tables, policies, reviews, open dialogs) as compact text. Pass section to read only one heading.',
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
    };
    const m = new LifecycleManager({
      manifest,
      modelContext,
      builtins: [stateTool, readTool],
      execute: async (action, input, client) => {
        const result = await executeRef.current(action, input, client);
        const diff = tracker.diff();
        return result && typeof result === 'object' && !Array.isArray(result) ? { ...(result as object), diff } : { result, diff };
      },
      onChange: setTools,
      onError: (action, err) => (onErrorRef.current ?? logError)(new Error(`Could not register tool ${action.name}: ${(err as Error)?.message ?? err}`)),
    });
    managerRef.current = m;
    m.start();
  }, [register, manifest, modelContext]);

  const hasManifest = !!manifest;
  useEffect(() => {
    if (!bridge || !hasManifest || typeof window === 'undefined') return;
    return installBridge({
      window,
      manifest: () => manifestRef.current,
      tracker: trackerRef.current!,
      execute: (action, input, client) => executeRef.current(action, input, client),
    });
  }, [bridge, hasManifest]);

  useEffect(
    () => () => {
      managerRef.current?.stop();
      managerRef.current = null;
    },
    [register, modelContext],
  );

  const value = useMemo<FrontdoorContextValue>(() => ({ ...state, tools }), [state, tools]);
  return <FrontdoorContext.Provider value={value}>{children}</FrontdoorContext.Provider>;
}
