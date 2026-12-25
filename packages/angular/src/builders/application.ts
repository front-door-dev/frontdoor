import { join, resolve } from 'node:path';
import { createBuilder, type BuilderContext, type BuilderOutput } from '@angular-devkit/architect';
import type { ApplicationBuilderOptions } from '@angular/build';
import { writeCoverageReport, writeOutput, type FrontdoorOptions } from '@front-door/adapter-kit/compiler';
import { FrontdoorSession, frontdoorSettings, loadAngularBuild, projectFolders } from './session';

type Options = ApplicationBuilderOptions & { frontdoor?: FrontdoorOptions };

/** The folder Angular writes the browser files to. */
function browserOutput(context: BuilderContext, options: ApplicationBuilderOptions): string {
  const out = options.outputPath ?? join('dist', context.target?.project ?? '');
  return typeof out === 'string' ? resolve(context.workspaceRoot, out, 'browser') : resolve(context.workspaceRoot, out.base, out.browser ?? 'browser');
}

async function* build({ frontdoor, ...rest }: Options, context: BuilderContext): AsyncIterable<BuilderOutput> {
  // Our schema passes unknown options through; Angular's own fills in the defaults and rejects typos.
  const options = await context.validateOptions<ApplicationBuilderOptions & Record<string, never>>(rest as never, '@angular/build:application');
  const { root, srcDirs } = await projectFolders(context, context.target?.project);
  const { build: angular, ts } = await loadAngularBuild(context.workspaceRoot);
  const settings = frontdoorSettings(srcDirs, frontdoor);
  const session = await FrontdoorSession.start(root, settings, context);
  try {
    session.hook(ts);
    for await (const result of angular.buildApplication(options, context, { codePlugins: [session.plugin()] })) {
      if (!result.success) {
        yield result;
        continue;
      }
      await writeOutput(browserOutput(context, options), session.analysis, settings);
      await writeCoverageReport(root, session.analysis, settings);
      const error = session.failure() ?? session.missedTemplates();
      yield error ? { ...result, success: false, error } : result;
    }
  } finally {
    await session.stop();
  }
}

const builder: ReturnType<typeof createBuilder<Options & Record<string, never>>> = createBuilder<Options & Record<string, never>>(build as never);
export default builder;
