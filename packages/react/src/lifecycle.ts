import { getModelContext, registerTools, type ActionExecutor, type ActionIR, type FrontdoorManifest, type ModelContextLike, type WebMcpTool } from '@front-door/core';

const LOCATION_EVENT = 'frontdoor:locationchange';
const PATCHED = Symbol.for('frontdoor.history.patched');

/** Match a React Router style pattern (`/pay/:id`, `/*`) against a pathname. Case-insensitive. */
export function matchRoute(pattern: string, pathname: string): Record<string, string> | null {
  const strip = (s: string) => (s.length > 1 ? s.replace(/\/+$/, '') : s);
  const pat = strip(pattern).split('/').filter(Boolean);
  const path = strip(pathname).split('/').filter(Boolean);
  const params: Record<string, string> = {};
  for (let i = 0; i < pat.length; i++) {
    const seg = pat[i]!;
    if (seg === '*') {
      params['*'] = path.slice(i).map(decodeURIComponent).join('/');
      return params;
    }
    const part = path[i];
    if (part === undefined) {
      if (seg.endsWith('?')) continue;
      return null;
    }
    if (seg.startsWith(':')) params[seg.slice(1).replace(/\?$/, '')] = decodeURIComponent(part);
    else if (seg.toLowerCase() !== part.toLowerCase()) return null;
  }
  return path.length === pat.length ? params : null;
}

/** The route a path belongs to, the way routers choose: `/issues/new` before `/issues/:id` before `/*`, whatever their order. */
export function findRoute<R extends { path: string }>(routes: readonly R[], pathname: string): { route: R; params: Record<string, string> } | undefined {
  const rank = (path: string) => path.split('/').filter(Boolean).map((seg) => (seg.includes('*') ? 0 : seg.startsWith(':') ? 1 : 2)).join('') + (path.endsWith('*') ? '' : '3');
  let best: { route: R; params: Record<string, string>; rank: string } | undefined;
  for (const route of routes) {
    const params = matchRoute(route.path, pathname);
    if (params && (!best || rank(route.path) > best.rank)) best = { route, params, rank: rank(route.path) };
  }
  return best;
}

/** Make pushState/replaceState observable (SPA routers don't fire popstate for them). */
function patchHistory(win: Window) {
  const h = win.history as History & { [PATCHED]?: boolean };
  if (h[PATCHED]) return;
  h[PATCHED] = true;
  for (const method of ['pushState', 'replaceState'] as const) {
    const original = h[method];
    h[method] = function (this: History, ...args: Parameters<History['pushState']>) {
      const r = original.apply(this, args);
      win.dispatchEvent(new Event(LOCATION_EVENT));
      return r;
    } as History['pushState'];
  }
}

export interface LifecycleOptions {
  manifest: FrontdoorManifest;
  execute: ActionExecutor;
  /** WebMCP model context; `undefined` = detect (`document.modelContext`), `null` = track only. */
  modelContext?: ModelContextLike | null;
  /** Called with the sorted names of available tools whenever the set changes. */
  onChange?: (names: string[]) => void;
  onError?: (action: ActionIR, error: unknown) => void;
  document?: Document;
  /** Always-on tools (e.g. frontdoor_state) registered for as long as the manager runs. */
  builtins?: WebMcpTool[];
}

interface Registration {
  action: ActionIR;
  fingerprint: string;
  controller: AbortController;
}

/**
 * Keeps WebMCP tools in sync with what the user can actually do right now:
 * a tool is registered while its route is active and its element is mounted,
 * and unregistered (AbortSignal) on navigation or unmount.
 */
export class LifecycleManager {
  private manifest: FrontdoorManifest;
  private readonly doc: Document;
  private readonly mc: ModelContextLike | null;
  private readonly registered = new Map<string, Registration>();
  private observer?: MutationObserver;
  private scheduled = false;
  private running = false;
  private lastNames = '';
  private readonly onLocation = () => this.schedule();
  private builtinsController?: AbortController;

  constructor(private readonly options: LifecycleOptions) {
    this.manifest = options.manifest;
    this.doc = options.document ?? document;
    this.mc = options.modelContext === undefined ? getModelContext() : options.modelContext;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const win = this.doc.defaultView;
    if (win) {
      patchHistory(win);
      win.addEventListener('popstate', this.onLocation);
      win.addEventListener(LOCATION_EVENT, this.onLocation);
    }
    if (this.mc && this.options.builtins?.length) {
      this.builtinsController = new AbortController();
      for (const tool of this.options.builtins) {
        try {
          this.mc.registerTool(tool, { signal: this.builtinsController.signal });
        } catch {
          // a page-level tool with this name already exists; skip
        }
      }
    }
    this.observer = new MutationObserver(() => this.schedule());
    this.observer.observe(this.doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-fd-id', 'data-frontdoor-ignore'] });
    this.refresh();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.observer?.disconnect();
    const win = this.doc.defaultView;
    win?.removeEventListener('popstate', this.onLocation);
    win?.removeEventListener(LOCATION_EVENT, this.onLocation);
    this.builtinsController?.abort();
    for (const r of this.registered.values()) r.controller.abort();
    this.registered.clear();
    this.emit([]);
  }

  setManifest(manifest: FrontdoorManifest): void {
    this.manifest = manifest;
    if (this.running) this.refresh();
  }

  getManifest(): FrontdoorManifest {
    return this.manifest;
  }

  /** Actions usable right now (route active + element mounted). */
  available(): ActionIR[] {
    const path = this.doc.defaultView?.location.pathname ?? '/';
    const routes = new Map(this.manifest.routes.map((r) => [r.id, r]));
    return this.manifest.actions
      .filter((a) => !a.guardrails.ignore)
      .filter((a) => {
        if (a.routeId) {
          const route = routes.get(a.routeId);
          if (route && !matchRoute(route.path, path)) return false;
        }
        return [...this.doc.querySelectorAll(`[data-fd-id="${a.bindingId}"]`)].some((el) => !el.closest('[data-frontdoor-ignore]'));
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Is `name` currently registered/available? */
  isAvailable(name: string): boolean {
    return this.available().some((a) => a.name === name);
  }

  private schedule() {
    if (this.scheduled || !this.running) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (this.running) this.refresh();
    });
  }

  refresh(): void {
    const next = this.available();
    const nextByName = new Map(next.map((a) => [a.name, a]));
    for (const [name, reg] of this.registered) {
      const a = nextByName.get(name);
      if (!a || JSON.stringify(a) !== reg.fingerprint) {
        reg.controller.abort();
        this.registered.delete(name);
      }
    }
    for (const a of next) {
      if (this.registered.has(a.name)) continue;
      const controller = new AbortController();
      this.registered.set(a.name, { action: a, fingerprint: JSON.stringify(a), controller });
      if (this.mc) registerTools([a], this.options.execute, { signal: controller.signal, modelContext: this.mc, onError: this.options.onError });
    }
    this.emit(next.map((a) => a.name));
  }

  private emit(names: string[]) {
    const key = names.join(',');
    if (key === this.lastNames) return;
    this.lastNames = key;
    this.options.onChange?.(names);
  }
}
