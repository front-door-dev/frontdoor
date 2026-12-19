import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

export interface CollectOptions {
  /** Source directories relative to root. Default: ['src']. */
  srcDirs?: string[];
}

const SOURCE = /\.(tsx?|jsx?|mts|mjs)$/;
const SKIP_FILE = /(\.d\.ts|\.(test|spec|stories)\.[jt]sx?)$/;
const SKIP_DIR = new Set(['node_modules', '__tests__', '__mocks__', 'dist', '.git']);

export const toPosix = (p: string) => p.replaceAll('\\', '/');

/** Recursively list app source files (absolute, posix paths, sorted). */
export async function collectSourceFiles(root: string, options: CollectOptions): Promise<string[]> {
  const out: string[] = [];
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
      } else if (SOURCE.test(e.name) && !SKIP_FILE.test(e.name)) out.push(toPosix(join(dir, e.name)));
    }
  }
  for (const d of options.srcDirs ?? ['src']) await walk(join(root, d));
  return out.sort();
}
