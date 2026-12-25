import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
export const NG = join(dirname(createRequire(import.meta.url).resolve('@angular/cli/package.json')), 'bin/ng.js');
export const NG_ENV = { ...process.env, NG_CLI_ANALYTICS: 'false', FORCE_COLOR: '0', NO_COLOR: '1' };

/** A throwaway copy of the fixture app, with this package installed in it. */
export async function createApp(): Promise<{ app: string; remove(): Promise<void> }> {
  // Inside the package, so the app resolves Angular from here.
  const app = await mkdtemp(join(PACKAGE, 'test/fixtures/.tmp-'));
  await cp(join(PACKAGE, 'test/fixtures/poc'), app, { recursive: true, filter: (f) => !/[\\/](dist|node_modules|\.angular)$/.test(f) });
  await mkdir(join(app, 'node_modules/@front-door'), { recursive: true });
  await symlink(PACKAGE, join(app, 'node_modules/@front-door/angular'), 'junction');
  return { app, remove: () => rm(app, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) };
}
