import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { Project } from '../src/ast/project';
import { collectSourceFiles } from '../src/files';
import { MINI } from './helpers';

const REEXPORT = fileURLToPath(new URL('./fixtures/reexport', import.meta.url)).replaceAll('\\', '/');

async function load(root: string) {
  const p = new Project(root);
  await p.load(await collectSourceFiles(root, {}));
  return p;
}

describe('Project (Babel module graph)', () => {
  it('parses TS/TSX modules and records parse errors as diagnostics, not throws', async () => {
    const p = await load(MINI);
    expect(p.modules.size).toBeGreaterThanOrEqual(10);
    p.addSource('/virtual/bad.tsx', 'export const x = <div>;');
    expect(p.diagnostics.some((d) => d.level === 'error' && d.source?.file === '/virtual/bad.tsx')).toBe(true);
  });

  it('resolves relative imports with extension and index lookup', async () => {
    const p = await load(REEXPORT);
    expect(p.resolveImport(`${REEXPORT}/src/user.ts`, '.')).toBe(`${REEXPORT}/src/index.ts`);
    expect(p.resolveImport(`${REEXPORT}/src/index.ts`, './Home')).toBe(`${REEXPORT}/src/Home.tsx`);
    expect(p.resolveImport(`${REEXPORT}/src/index.ts`, 'zod')).toBeUndefined();
  });

  it('follows imports to the declaring module (cross-file)', async () => {
    const p = await load(MINI);
    const s = p.resolveBinding(`${MINI.replaceAll('\\', '/')}/src/main.tsx`, 'routes');
    expect(s?.file?.endsWith('src/routes.tsx')).toBe(true);
    expect(s?.name).toBe('routes');
    expect(s?.node?.type).toBe('ArrayExpression');
  });

  it('follows renamed, star and default re-exports', async () => {
    const p = await load(REEXPORT);
    const user = `${REEXPORT}/src/user.ts`;
    const schema = p.resolveBinding(user, 'checkoutSchema');
    expect(schema?.file).toBe(`${REEXPORT}/src/forms/schema.ts`);
    expect(schema?.name).toBe('schema');
    expect(schema?.node?.type).toBe('CallExpression');

    expect(p.resolveBinding(user, 'LIMIT')?.node).toMatchObject({ type: 'NumericLiteral', value: 5 });
    expect(p.resolveBinding(user, 'Home')?.node?.type).toBe('FunctionDeclaration');
  });

  it('resolves namespace member access and reports external modules', async () => {
    const p = await load(REEXPORT);
    const user = `${REEXPORT}/src/user.ts`;
    expect(p.resolveMember(user, 'all', 'helper')?.node?.type).toBe('FunctionDeclaration');
    const z = p.resolveBinding(`${REEXPORT}/src/forms/schema.ts`, 'z');
    expect(z).toEqual({ external: 'zod', imported: 'z' });
  });

  it('returns undefined for unknown names', async () => {
    const p = await load(REEXPORT);
    expect(p.resolveBinding(`${REEXPORT}/src/user.ts`, 'nope')).toBeUndefined();
  });
});

describe('import aliases', () => {
  it('resolves Vite resolve.alias entries (string and RegExp) and absolute replacements', () => {
    const p = new Project('/app', [
      { find: '@', replacement: '/src' },
      { find: /^~ui\/(.*)$/, replacement: '/app/src/ui/$1' },
    ]);
    p.addSource('/app/src/ui/Button.tsx', 'export const Button = () => null;');
    p.addSource('/app/src/a.tsx', "import { Button } from '@/ui/Button'; import { Button as B } from '~ui/Button'; import x from '@scope/pkg';");
    expect(p.resolveBinding('/app/src/a.tsx', 'Button')).toMatchObject({ file: '/app/src/ui/Button.tsx', name: 'Button' });
    expect(p.resolveBinding('/app/src/a.tsx', 'B')).toMatchObject({ file: '/app/src/ui/Button.tsx', name: 'Button' });
    expect(p.resolveBinding('/app/src/a.tsx', 'x')).toMatchObject({ external: '@scope/pkg' });
  });

  it('reads tsconfig compilerOptions.paths', async () => {
    const { tsconfigAliases } = await import('../src/aliases');
    const aliases = tsconfigAliases('/app', { compilerOptions: { baseUrl: '.', paths: { '@/*': ['./src/*'], '#config': ['src/config.ts'] } } });
    const p = new Project('/app', aliases);
    p.addSource('/app/src/ui/Button.tsx', 'export const Button = () => null;');
    p.addSource('/app/src/config.ts', 'export const c = 1;');
    p.addSource('/app/src/a.tsx', "import { Button } from '@/ui/Button'; import { c } from '#config';");
    expect(p.resolveBinding('/app/src/a.tsx', 'Button')).toMatchObject({ file: '/app/src/ui/Button.tsx' });
    expect(p.resolveBinding('/app/src/a.tsx', 'c')).toMatchObject({ file: '/app/src/config.ts' });
  });
});
