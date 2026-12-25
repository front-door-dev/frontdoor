import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { toPosix } from './files';

/** An import alias, shaped like Vite's `resolve.alias` entries. */
export interface ImportAlias {
  find: string | RegExp;
  replacement: string;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Rewrite `spec` with the first alias that matches it. */
export function applyAliases(spec: string, aliases: readonly ImportAlias[]): string {
  for (const a of aliases) {
    if (typeof a.find === 'string') {
      if (spec === a.find) return a.replacement;
      const prefix = a.find.endsWith('/') ? a.find : `${a.find}/`;
      if (spec.startsWith(prefix)) return `${a.replacement.replace(/\/$/, '')}/${spec.slice(prefix.length)}`;
    } else if (a.find.test(spec)) {
      return spec.replace(a.find, a.replacement);
    }
  }
  return spec;
}

/** Aliases from a parsed tsconfig: `"@/*": ["./src/*"]` → `@/x` resolves to `<baseUrl>/src/x`. */
export function tsconfigAliases(dir: string, tsconfig: unknown): ImportAlias[] {
  const opts = (tsconfig as { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } })?.compilerOptions;
  if (!opts?.paths) return [];
  const base = posix.join(toPosix(dir), opts.baseUrl ?? '.');
  const out: ImportAlias[] = [];
  for (const [pattern, targets] of Object.entries(opts.paths)) {
    const target = targets[0];
    if (!target) continue;
    const to = posix.join(base, target);
    if (pattern.includes('*')) {
      const [pre, post] = pattern.split('*') as [string, string];
      out.push({ find: new RegExp(`^${escape(pre)}(.*)${escape(post)}$`), replacement: to.replace('*', '$1') });
    } else out.push({ find: new RegExp(`^${escape(pattern)}$`), replacement: to });
  }
  return out;
}

/** JSON with comments and trailing commas, as tsconfig files are written. */
function parseJsonc(text: string): unknown {
  const stripped = text.replace(/\/\*[\s\S]*?\*\/|("(?:\\.|[^"\\])*")|\/\/[^\n]*/g, (m, str: string | undefined) => str ?? '').replace(/,(\s*[}\]])/g, '$1');
  return JSON.parse(stripped);
}

/** `paths` aliases from the project's tsconfig.json / tsconfig.app.json, if any. */
export async function readTsconfigAliases(root: string): Promise<ImportAlias[]> {
  const out: ImportAlias[] = [];
  for (const name of ['tsconfig.json', 'tsconfig.app.json', 'jsconfig.json']) {
    try {
      out.push(...tsconfigAliases(root, parseJsonc(await readFile(posix.join(toPosix(root), name), 'utf8'))));
    } catch {
      // missing or unreadable: no aliases from it
    }
  }
  return out;
}
