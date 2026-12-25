import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toPosix } from '@front-door/compiler';

const SKIP_FILE = /(\.d\.ts|\.(test|spec|stories|cy)\.[a-z]+)$/;
const SKIP_DIR = new Set(['node_modules', '__tests__', '__mocks__', 'dist']);

/** Read every source file under `dirs` with one of `extensions`, keyed by absolute posix path, in a stable order. */
export async function readSources(root: string, dirs: readonly string[], extensions: RegExp): Promise<Map<string, string>> {
  const found: string[] = [];
  const walkDir = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    await Promise.all(
      entries.map(async (e) => {
        if (e.isDirectory()) {
          if (!SKIP_DIR.has(e.name) && !e.name.startsWith('.')) await walkDir(join(dir, e.name));
        } else if (extensions.test(e.name) && !SKIP_FILE.test(e.name)) found.push(toPosix(join(dir, e.name)));
      }),
    );
  };
  await Promise.all(dirs.map((d) => walkDir(join(root, d))));
  const files = [...new Set(found)].sort();
  const codes = await Promise.all(files.map((f) => readFile(f, 'utf8')));
  return new Map(files.map((f, i) => [f, codes[i]!]));
}
