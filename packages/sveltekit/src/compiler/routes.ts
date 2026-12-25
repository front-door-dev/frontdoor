import { posix } from 'node:path';
import { pascal, type Page } from '@front-door/adapter-kit/compiler';

const isGroup = (segment: string) => /^\(.*\)$/.test(segment);
/** `x+2e` escapes a character that can't be in a folder name. */
const unescape = (s: string) => s.replace(/\[(x|u)\+([0-9a-f-]+)\]/gi, (_, _kind: string, hex: string) => String.fromCodePoint(...hex.split('-').map((h) => parseInt(h, 16))));
const PARAM = /\[+(\.\.\.)?(\w+)(?:=\w+)?\]+/g;

const segmentsOf = (file: string, routesDir: string) => posix.relative(routesDir, posix.dirname(file)).split('/').filter(Boolean);

/** Component name for a route file: `trips/[id]/+page.svelte` → `TripsIdPage`; `(admin)/+layout.svelte` → `AdminLayout`. */
export function routeFileName(file: string, routesDir: string): string | undefined {
  const kind = /^\+(page|layout|error)\b/.exec(posix.basename(file))?.[1];
  if (!kind) return undefined;
  const segments = segmentsOf(file, routesDir);
  const last = segments.at(-1);
  const own = last?.startsWith('[') ? segments.slice(-2).join('-') : last;
  const name = pascal(own ?? (kind === 'page' ? 'home' : '')) + pascal(kind);
  return /^[A-Z]/.test(name) ? name : `R${name}`;
}

/** Folder of the page at `path` (`/login`), for form actions given by address. */
export function folderOf(path: string, files: Iterable<string>, routesDir: string): string | undefined {
  for (const file of files) if (posix.basename(file).startsWith('+page') && pathsOf(segmentsOf(file, routesDir)).includes(path || '/')) return posix.dirname(file);
  return undefined;
}

/** The addresses of a page: two when it has an optional parameter. */
function pathsOf(segments: string[]): string[] {
  const parts = segments.filter((s) => !isGroup(s));
  const path = (list: string[]) => `/${list.map((s) => (/^\[\.\.\.\w+(=\w+)?\]$/.test(s) ? '*' : unescape(s).replace(PARAM, ':$2'))).join('/')}`;
  const without = parts.filter((s) => !/^\[\[.*\]\]$/.test(s));
  return without.length === parts.length ? [path(parts)] : [path(without), path(parts)];
}

/**
 * The pages under `src/routes`. Each comes with its layouts, outermost first, down to where
 * `+page@.svelte` or `+layout@(app).svelte` starts over. `titleOf` gives a page's `<title>`.
 */
export function readRoutes(files: Iterable<string>, routesDir: string, titleOf: (file: string) => string | undefined): Page[] {
  const pages: string[] = [];
  const layouts = new Map<string, string>();
  for (const file of files) {
    if (!file.startsWith(`${routesDir}/`)) continue;
    if (/\/\+page(@[^/]*)?\.svelte$/.test(file)) pages.push(file);
    if (/\/\+layout(@[^/]*)?\.svelte$/.test(file)) layouts.set(posix.dirname(file), file);
  }
  const reset = (file: string) => /\/\+\w+@([^/]*)\.svelte$/.exec(file)?.[1];

  const chain = (page: string): string[] => {
    const out = [page];
    let dir = posix.dirname(page);
    let until = reset(page);
    for (;;) {
      // Named folder reached (`''` is the root): its layout is the next one used.
      if (until !== undefined && (until === '' ? dir === routesDir : posix.basename(dir) === until)) until = undefined;
      const layout = until === undefined ? layouts.get(dir) : undefined;
      if (layout) {
        out.unshift(layout);
        until = reset(layout);
        if (until !== undefined && dir !== routesDir) {
          dir = posix.dirname(dir);
          continue;
        }
      }
      if (dir === routesDir || dir.length <= routesDir.length) return out;
      dir = posix.dirname(dir);
    }
  };

  const seen = new Set<string>();
  return pages
    .flatMap((file) => pathsOf(segmentsOf(file, routesDir)).map((path): Page => ({ path, files: chain(file), ...(titleOf(file) ? { title: titleOf(file)! } : {}) })))
    .filter((p) => !seen.has(p.path) && seen.add(p.path))
    .sort((a, b) => a.path.localeCompare(b.path));
}
