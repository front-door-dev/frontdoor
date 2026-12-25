import type { IncomingMessage, ServerResponse } from 'node:http';
import { createBuilder, targetFromTargetString, type BuilderContext, type BuilderOutput } from '@angular-devkit/architect';
import type { DevServerBuilderOptions } from '@angular/build';
import { COVERAGE_PATH, COVERAGE_REPORT_FILENAME, outputFiles, type FrontdoorOptions } from '@front-door/adapter-kit/compiler';
import { FrontdoorSession, frontdoorSettings, loadAngularBuild, projectFolders } from './session';

const APPLICATION = '@angular/build:application';

/** Show Angular's dev server the build target it wraps: its own builder, without our options. */
function asAngularTarget(context: BuilderContext): BuilderContext {
  return new Proxy(context, {
    get(target, key) {
      if (key === 'getBuilderNameForTarget') return async () => APPLICATION;
      if (key === 'getTargetOptions')
        return async (t: Parameters<BuilderContext['getTargetOptions']>[0]) => {
          const { frontdoor: _, ...options } = await target.getTargetOptions(t);
          return options;
        };
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

async function* serve(rest: DevServerBuilderOptions, context: BuilderContext): AsyncIterable<BuilderOutput> {
  const options = await context.validateOptions<DevServerBuilderOptions & Record<string, never>>(rest as never, '@angular/build:dev-server');
  const target = targetFromTargetString(options.buildTarget, context.target?.project, 'build');
  const { frontdoor } = (await context.getTargetOptions(target)) as { frontdoor?: FrontdoorOptions };
  const { root, srcDirs } = await projectFolders(context, target.project);
  const { build: angular, ts } = await loadAngularBuild(context.workspaceRoot);
  // An unfinished page must not stop the dev server.
  const settings: FrontdoorOptions = { ...frontdoorSettings(srcDirs, frontdoor), failOnUncovered: false };
  const session = await FrontdoorSession.start(root, settings, context);
  const middleware = (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => {
    const path = req.url?.split('?')[0] ?? '';
    const body = outputFiles(session.analysis, settings).get(path === COVERAGE_PATH ? `/${COVERAGE_REPORT_FILENAME}` : path);
    if (body === undefined) return next();
    res.setHeader('Content-Type', 'application/json');
    res.end(body);
  };
  try {
    session.hook(ts);
    yield* angular.executeDevServerBuilder(options, asAngularTarget(context), { buildPlugins: [session.plugin()], middleware: [middleware] });
  } finally {
    await session.stop();
  }
}

const builder: ReturnType<typeof createBuilder<DevServerBuilderOptions & Record<string, never>>> = createBuilder<DevServerBuilderOptions & Record<string, never>>(serve as never);
export default builder;
