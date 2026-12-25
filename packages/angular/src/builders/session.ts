import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import type { BuilderContext } from '@angular-devkit/architect';
import type { Plugin } from 'esbuild';
import { applyInjections, formatDiagnostic, MANIFEST_MODULE_ID, toPosix, uncoveredError, type FrontdoorOptions } from '@front-door/adapter-kit/compiler';
import { analyzeAngular, type AngularAnalysis } from '../compiler';

interface TypeScriptSystem {
  sys: { readFile(path: string, encoding?: string): string | undefined };
}

const NAMESPACE = 'frontdoor';
const REPLY_TIMEOUT_MS = 20_000;

/** `@angular/build` as installed in the app, with its compiler kept in this process so our file hook reaches it. */
export async function loadAngularBuild(workspaceRoot: string): Promise<{ build: typeof import('@angular/build'); ts: TypeScriptSystem }> {
  // Read once, when @angular/build first loads.
  process.env.NG_BUILD_PARALLEL_TS = '0';
  const fromApp = createRequire(join(workspaceRoot, 'package.json'));
  const entry = fromApp.resolve('@angular/build');
  const ts = createRequire(entry)('typescript') as TypeScriptSystem;
  return { build: fromApp(entry) as typeof import('@angular/build'), ts };
}

/** The analysis of one project, and the hook that hands tagged sources to Angular's compiler. */
export class FrontdoorSession {
  private worker: Worker | undefined;
  private readonly tagged = new Set<string>();
  private restore: (() => void) | undefined;

  private constructor(
    private readonly root: string,
    private readonly options: FrontdoorOptions,
    private readonly context: BuilderContext,
    public analysis: AngularAnalysis,
  ) {}

  static async start(root: string, options: FrontdoorOptions, context: BuilderContext): Promise<FrontdoorSession> {
    const session = new FrontdoorSession(root, options, context, await analyzeAngular(root, options));
    session.report();
    return session;
  }

  /** Why the build must fail, if it must. */
  failure(): string | undefined {
    const uncovered = uncoveredError(this.analysis, this.options);
    if (uncovered) return uncovered;
    return this.options.strict && this.analysis.diagnostics.some((d) => d.level === 'error') ? '[frontdoor] Analysis failed (strict).' : undefined;
  }

  private report(): void {
    const { actions, routes } = this.analysis.manifest;
    this.context.logger.info(`[frontdoor] ${actions.length} tools, ${routes.length} routes.`);
    for (const d of this.analysis.diagnostics) {
      if (d.level === 'error') this.context.logger.error(formatDiagnostic(d));
      else if (d.level === 'warning') this.context.logger.warn(formatDiagnostic(d));
      else this.context.logger.debug(formatDiagnostic(d));
    }
  }

  /** Return tagged source for the project's templates and components. Nothing on disk changes. */
  hook(ts: TypeScriptSystem): void {
    const original = ts.sys.readFile;
    ts.sys.readFile = (path, encoding) => {
      const code = original.call(ts.sys, path, encoding);
      const file = toPosix(resolve(path));
      return code === undefined || !this.analysis.sources.has(file) ? code : this.tag(file, code);
    };
    this.restore = () => {
      ts.sys.readFile = original;
    };
  }

  private tag(file: string, code: string): string {
    // In watch mode the file has changed since it was analyzed.
    if (this.analysis.sources.get(file) !== code) this.refresh();
    if (this.analysis.sources.get(file) !== code) return code;
    const result = applyInjections(code, file, this.analysis.injections);
    if (!result) return code;
    this.tagged.add(file);
    return result.code;
  }

  /** `readFile` is synchronous and the analysis is not, so it runs in a worker while this thread waits. */
  private refresh(): void {
    this.worker ??= new Worker(new URL('./worker.js', import.meta.url));
    this.worker.unref();
    const done = new SharedArrayBuffer(4);
    const { port1, port2 } = new MessageChannel();
    this.worker.postMessage({ root: this.root, options: this.options, done, port: port2 }, [port2]);
    Atomics.wait(new Int32Array(done), 0, 0, REPLY_TIMEOUT_MS);
    const reply = receiveMessageOnPort(port1)?.message as { result?: AngularAnalysis; error?: string } | undefined;
    port1.close();
    if (!reply?.result) {
      this.context.logger.warn(`[frontdoor] ${reply?.error ?? 'Could not analyze the change.'} Keeping the previous tools.`);
      return;
    }
    this.analysis = reply.result;
    this.report();
  }

  /** Did the compiler read the files we tagged? If not, the hook no longer works with this Angular version. */
  missedTemplates(): string | undefined {
    if (this.tagged.size > 0 || this.analysis.injections.length === 0) return undefined;
    return '[frontdoor] Angular did not read any tagged template, so the tools would not find their elements. This @angular/build version may not be supported.';
  }

  /** Serves `virtual:frontdoor/manifest`. */
  plugin(): Plugin {
    return {
      name: 'frontdoor',
      setup: (build) => {
        build.onResolve({ filter: new RegExp(`^${MANIFEST_MODULE_ID}$`) }, (a) => ({ path: a.path, namespace: NAMESPACE }));
        build.onLoad({ filter: /.*/, namespace: NAMESPACE }, () => ({
          contents: `export default ${JSON.stringify(this.analysis.manifest)};\nexport const subscribe = () => () => {};\n`,
          loader: 'js',
        }));
      },
    };
  }

  async stop(): Promise<void> {
    this.restore?.();
    await this.worker?.terminate();
  }
}

/** The CLI fills options that were not set with `undefined` or an empty list; leave those out. */
export function frontdoorSettings(srcDirs: string[], given: FrontdoorOptions = {}): FrontdoorOptions {
  const set = Object.entries(given).filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0));
  return { srcDirs, ...(Object.fromEntries(set) as FrontdoorOptions) };
}

/** Where the project lives, and the folder its sources are in. */
export async function projectFolders(context: BuilderContext, projectName: string | undefined): Promise<{ root: string; srcDirs: string[] }> {
  const metadata = projectName ? await context.getProjectMetadata(projectName) : {};
  const root = resolve(context.workspaceRoot, (metadata.root as string | undefined) ?? '');
  const source = metadata.sourceRoot as string | undefined;
  return { root, srcDirs: [source === undefined ? 'src' : relative(root, resolve(context.workspaceRoot, source)) || '.'] };
}
