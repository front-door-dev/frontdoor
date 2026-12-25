import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

export interface CollectOptions {
  /** Source directories relative to root. Default: ['src'], falling back to Next/Remix roots when absent. */
  srcDirs?: string[];
}

const SOURCE = /\.(tsx?|jsx?|mts|mjs)$/;
const SKIP_FILE = /(\.d\.ts|\.(test|spec|stories)\.[jt]sx?)$/;
const SKIP_DIR = new Set([
  'node_modules',
  '__tests__',
  '__mocks__',
  'dist',
  'out',
  'build',
  'public',
  'e2e',
  'playwright-report',
  'test-results',
  '.git',
]);
const FALLBACK_DIRS = ['app', 'pages', 'components', 'lib', 'actions'];

export const toPosix = (p: string) => p.replaceAll('\\', '/');

/** Recursively list app source files (absolute, posix paths, deduplicated and sorted). */
export async function collectSourceFiles(root: string, options: CollectOptions): Promise<string[]> {
  const out = new Set<string>();
  async function walk(dir: string) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!SKIP_DIR.has(e.name) && !e.name.startsWith('.')) await walk(join(dir, e.name));
      } else if (SOURCE.test(e.name) && !SKIP_FILE.test(e.name)) {
        out.add(toPosix(join(dir, e.name)));
      }
    }
  }
  if (options.srcDirs) {
    for (const d of options.srcDirs) await walk(join(root, d));
  } else {
    await walk(join(root, 'src'));
    if (out.size === 0) {
      for (const d of FALLBACK_DIRS) await walk(join(root, d));
    }
  }
  return [...out].sort();
}
