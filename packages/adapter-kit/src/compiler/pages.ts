import { toPosix, type ExtractedRoute, type Project } from '@front-door/compiler';

export interface Page {
  /** With parameters as `:name` and a catch-all as `*`. */
  path: string;
  /** The page, and the pages and layout it is shown in, outermost first. */
  files: string[];
  name?: string;
  title?: string;
}

/** Routes given as page files, each analyzed as `<file>.tsx`. */
export function pageRoutes(pages: readonly Page[], project: Project): ExtractedRoute[] {
  return pages.map((p): ExtractedRoute => {
    const components = p.files.flatMap((f) => {
      const sym = project.resolveExport(`${toPosix(f)}.tsx`, 'default');
      return sym && sym.external === undefined ? [{ file: sym.file, name: sym.name, node: sym.node }] : [];
    });
    const file = p.files.at(-1)!;
    return {
      components,
      route: {
        id: `route:${p.path}`,
        path: p.path,
        title: p.title ?? titleOf(p.path),
        params: [...p.path.matchAll(/:(\w+)/g)].map((m) => m[1]!),
        lazy: true,
        source: { file: `${toPosix(file)}.tsx`, line: 1, column: 0 },
      },
    };
  });
}

/** `/orders/:id` → `Orders`. */
function titleOf(path: string): string {
  const last = path.split('/').filter((s) => s && !s.startsWith(':') && s !== '*').pop();
  return last ? last.replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : path.includes('*') ? 'Not found' : 'Home';
}

