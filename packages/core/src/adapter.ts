import { IR_VERSION, type ActionIR, type AppInfo, type FrontdoorManifest, type RouteIR, type SourceLocation } from './ir';
import { validateManifest } from './validate';

/** A source file handed to an adapter. */
export interface SourceFile {
  file: string;
  code: string;
}

/** What an adapter returns for one file. Fragments are merged across files. */
export interface ExtractResult {
  routes?: RouteIR[];
  actions?: ActionIR[];
}

export interface Diagnostic {
  level: 'error' | 'warning' | 'info';
  message: string;
  source?: SourceLocation;
}

export interface AdapterContext {
  warn(message: string, source?: SourceLocation): void;
  /** All files in the compilation, so adapters can resolve cross-file symbols. */
  files: ReadonlyMap<string, string>;
}

/**
 * The contract every framework adapter implements (React/Vite today; Vue, Next.js,
 * Angular, Shopify, WordPress later). Adapters only translate source into IR
 * fragments; validation, merging and emitting standards are core's job.
 *
 * The runtime half of an adapter (registering tools as components mount, resolving
 * `bindingId`s to elements) lives in the framework's runtime package and consumes
 * the same manifest.
 */
export interface FrameworkAdapter {
  /** Adapter id, e.g. `react-vite`. */
  name: string;
  /** Framework written to `manifest.app.framework`, e.g. `react`. */
  framework: string;
  /** Whether this adapter wants to look at `file`. */
  test(file: string): boolean;
  extract(file: SourceFile, ctx: AdapterContext): ExtractResult | Promise<ExtractResult>;
}

export interface CompileInput {
  app: AppInfo;
  files: SourceFile[];
  representativeQueries?: string[];
}

export interface CompileOutput {
  manifest: FrontdoorManifest;
  diagnostics: Diagnostic[];
}

/** Run an adapter over a set of files and produce a validated manifest. */
export async function compileWithAdapter(adapter: FrameworkAdapter, input: CompileInput): Promise<CompileOutput> {
  const diagnostics: Diagnostic[] = [];
  const ctx: AdapterContext = {
    warn: (message, source) => void diagnostics.push(source ? { level: 'warning', message, source } : { level: 'warning', message }),
    files: new Map(input.files.map((f) => [f.file, f.code])),
  };

  const routes = new Map<string, RouteIR>();
  const actions = new Map<string, ActionIR>();
  for (const f of input.files) {
    if (!adapter.test(f.file)) continue;
    const res = await adapter.extract(f, ctx);
    for (const r of res.routes ?? []) if (!routes.has(r.id)) routes.set(r.id, r);
    for (const a of res.actions ?? []) if (!actions.has(a.id)) actions.set(a.id, a);
  }

  const manifest: FrontdoorManifest = {
    irVersion: IR_VERSION,
    app: { ...input.app, framework: input.app.framework ?? adapter.framework },
    routes: [...routes.values()],
    actions: [...actions.values()],
    ...(input.representativeQueries ? { representativeQueries: input.representativeQueries } : {}),
  };

  for (const message of validateManifest(manifest).errors) diagnostics.push({ level: 'error', message });
  return { manifest, diagnostics };
}
