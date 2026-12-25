import MagicString from 'magic-string';
import type { Injection } from './extract/actions';
import { toPosix } from './files';

export interface TransformedModule {
  code: string;
  map: ReturnType<MagicString['generateMap']>;
}

/**
 * Inject `data-fd-id` and `data-fd-key` attributes into a JSX/TSX module,
 * producing an updated code string and source map for any bundler (Vite, Webpack, Turbopack, unplugin).
 */
const MagicStringCtor = (typeof MagicString === 'function'
  ? MagicString
  : (MagicString as unknown as { default: typeof MagicString }).default);

export function applyInjections(code: string, rawFile: string, allInjections: readonly Injection[]): TransformedModule | null {
  const file = toPosix(rawFile.split('?')[0]!);
  const injections = allInjections.filter((i) => i.file === file).sort((a, b) => a.pos - b.pos);
  if (injections.length === 0) return null;
  const s = new MagicStringCtor(code);
  for (const inj of injections) s.appendLeft(inj.pos, ` ${inj.attr}`);
  return {
    code: s.toString(),
    map: s.generateMap({ hires: true, source: file, includeContent: true }),
  };
}
