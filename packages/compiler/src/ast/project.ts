import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { parse, type ParserPlugin } from '@babel/parser';
import type * as t from '@babel/types';
import type { Diagnostic } from '@front-door/core';
import { toPosix } from '../files';
import { applyAliases, type ImportAlias } from '../aliases';

/** A symbol resolved to its declaration inside the project. */
export interface LocalSymbol {
  file: string;
  name: string;
  /** Initializer (for variables, unwrapped from TS casts) or the declaration itself. */
  node: t.Node;
  external?: undefined;
  imported?: undefined;
}

/** A symbol that comes from a package outside the project (e.g. zod). */
export interface ExternalSymbol {
  external: string;
  imported: string;
  file?: undefined;
  name?: undefined;
  node?: undefined;
}

export type ResolvedSymbol = LocalSymbol | ExternalSymbol;

interface ImportBinding {
  source: string;
  /** 'default', '*' (namespace) or the imported name. */
  imported: string;
}

type ExportBinding = { local: string } | { source: string; imported: string };

export interface ModuleInfo {
  file: string;
  ast: t.File;
  code: string;
  imports: Map<string, ImportBinding>;
  exports: Map<string, ExportBinding>;
  starExports: string[];
  locals: Map<string, t.Node>;
}

const DEFAULT_LOCAL = '*default*';
const EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mts', '.mjs'];

/** Strip TS-only wrappers (`as`, `satisfies`, `!`, parens) around an expression. */
export function unwrapExpression(node: t.Node): t.Node {
  let n = node;
  while (
    n.type === 'TSAsExpression' ||
    n.type === 'TSSatisfiesExpression' ||
    n.type === 'TSNonNullExpression' ||
    n.type === 'ParenthesizedExpression' ||
    n.type === 'TSTypeAssertion'
  )
    n = n.expression;
  return n;
}

function pluginsFor(file: string): ParserPlugin[] {
  if (/\.(tsx)$/.test(file)) return ['typescript', 'jsx'];
  if (/\.(ts|mts|cts)$/.test(file)) return ['typescript'];
  return ['jsx'];
}

/**
 * The module graph of an app: Babel ASTs plus import/export tables, with
 * cross-file symbol resolution (renamed, default, namespace and star re-exports).
 * Parser choice and trade-offs: docs/adr/0003-ast-parser.md.
 */
export class Project {
  readonly modules = new Map<string, ModuleInfo>();
  readonly diagnostics: Diagnostic[] = [];

  constructor(
    readonly root: string,
    /** Import aliases (Vite `resolve.alias`, tsconfig `paths`), e.g. `@/` → `<root>/src/`. */
    readonly aliases: readonly ImportAlias[] = [],
  ) {}

  async load(files: string[]): Promise<void> {
    await Promise.all(files.map(async (f) => this.addSource(f, await readFile(f, 'utf8'))));
  }

  /** Parse (or re-parse) one module. Returns undefined on a syntax error, which is recorded as a diagnostic. */
  addSource(file: string, code: string): ModuleInfo | undefined {
    file = toPosix(file);
    this.removeDiagnostics(file);
    let ast: t.File;
    try {
      ast = parse(code, { sourceType: 'module', plugins: pluginsFor(file), sourceFilename: file });
    } catch (e) {
      const err = e as Error & { loc?: { line: number; column: number } };
      this.modules.delete(file);
      this.diagnostics.push({
        level: 'error',
        message: `Could not parse ${posix.relative(toPosix(this.root), file) || file}: ${err.message}`,
        source: { file, line: err.loc?.line ?? 1, column: err.loc?.column ?? 0 },
      });
      return undefined;
    }
    const mod = indexModule(file, code, ast);
    this.modules.set(file, mod);
    return mod;
  }

  remove(file: string): void {
    file = toPosix(file);
    this.modules.delete(file);
    this.removeDiagnostics(file);
  }

  private removeDiagnostics(file: string) {
    for (let i = this.diagnostics.length - 1; i >= 0; i--) if (this.diagnostics[i]!.source?.file === file) this.diagnostics.splice(i, 1);
  }

  /** Resolve a relative import specifier to a loaded module path; undefined for packages/unknown files. */
  resolveImport(from: string, spec: string): string | undefined {
    spec = toPosix(applyAliases(spec, this.aliases));
    const root = toPosix(this.root);
    const absolute = /^[A-Za-z]:\//.test(spec) || (spec.startsWith('/') && spec.startsWith(`${root}/`));
    if (!absolute && !spec.startsWith('.') && !spec.startsWith('/')) return undefined;
    const base = absolute ? spec : spec.startsWith('/') ? posix.join(root, spec) : posix.join(posix.dirname(toPosix(from)), spec);
    const stripped = base.replace(/\.(js|jsx|mjs)$/, '');
    const candidates = [base, ...EXTENSIONS.map((e) => stripped + e), ...EXTENSIONS.map((e) => `${base}/index${e}`)];
    return candidates.find((c) => this.modules.has(c));
  }

  /** Resolve a name visible at the top level of `file` to its declaration. */
  resolveBinding(file: string, name: string, seen = new Set<string>()): ResolvedSymbol | undefined {
    const key = `${file}#${name}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    const mod = this.modules.get(toPosix(file));
    if (!mod) return undefined;
    const local = mod.locals.get(name);
    if (local) return { file: mod.file, name, node: local };
    const imp = mod.imports.get(name);
    if (!imp) return undefined;
    const target = this.resolveImport(mod.file, imp.source);
    if (!target) return { external: imp.source, imported: imp.imported };
    if (imp.imported === '*') return { file: target, name: '*', node: this.modules.get(target)!.ast.program };
    return this.resolveExport(target, imp.imported, seen);
  }

  /** Resolve what module `file` exports under `exported`. */
  resolveExport(file: string, exported: string, seen = new Set<string>()): ResolvedSymbol | undefined {
    const mod = this.modules.get(toPosix(file));
    if (!mod) return undefined;
    const exp = mod.exports.get(exported);
    if (exp) {
      if ('local' in exp) {
        const r = this.resolveBinding(mod.file, exp.local, seen);
        return r && r.name === DEFAULT_LOCAL ? { ...r, name: 'default' } : r;
      }
      const target = this.resolveImport(mod.file, exp.source);
      if (!target) return { external: exp.source, imported: exp.imported };
      if (exp.imported === '*') return { file: target, name: '*', node: this.modules.get(target)!.ast.program };
      return this.resolveExport(target, exp.imported, seen);
    }
    if (exported === 'default') return undefined;
    for (const source of mod.starExports) {
      const target = this.resolveImport(mod.file, source);
      const r = target ? this.resolveExport(target, exported, seen) : undefined;
      if (r) return r;
    }
    return undefined;
  }

  /** Resolve `ns.member` where `ns` is a namespace import (`import * as ns`). */
  resolveMember(file: string, ns: string, member: string): ResolvedSymbol | undefined {
    const mod = this.modules.get(toPosix(file));
    const imp = mod?.imports.get(ns);
    if (!mod || !imp || imp.imported !== '*') return undefined;
    const target = this.resolveImport(mod.file, imp.source);
    if (!target) return { external: imp.source, imported: member };
    return this.resolveExport(target, member);
  }
}

function declare(locals: Map<string, t.Node>, decl: t.Node): string[] {
  switch (decl.type) {
    case 'VariableDeclaration': {
      const names: string[] = [];
      for (const d of decl.declarations) {
        if (d.id.type !== 'Identifier') continue;
        locals.set(d.id.name, d.init ? unwrapExpression(d.init) : d);
        names.push(d.id.name);
      }
      return names;
    }
    case 'FunctionDeclaration':
    case 'ClassDeclaration':
    case 'TSEnumDeclaration':
      if (decl.id) {
        locals.set(decl.id.name, decl);
        return [decl.id.name];
      }
      return [];
    default:
      return [];
  }
}

function exportedName(n: t.Identifier | t.StringLiteral): string {
  return n.type === 'Identifier' ? n.name : n.value;
}

function indexModule(file: string, code: string, ast: t.File): ModuleInfo {
  const mod: ModuleInfo = { file, ast, code, imports: new Map(), exports: new Map(), starExports: [], locals: new Map() };
  for (const stmt of ast.program.body) {
    switch (stmt.type) {
      case 'ImportDeclaration':
        if (stmt.importKind === 'type') break;
        for (const s of stmt.specifiers) {
          if (s.type === 'ImportSpecifier' && s.importKind === 'type') continue;
          const imported = s.type === 'ImportDefaultSpecifier' ? 'default' : s.type === 'ImportNamespaceSpecifier' ? '*' : exportedName(s.imported);
          mod.imports.set(s.local.name, { source: stmt.source.value, imported });
        }
        break;
      case 'ExportNamedDeclaration':
        if (stmt.exportKind === 'type') break;
        if (stmt.declaration) for (const n of declare(mod.locals, stmt.declaration)) mod.exports.set(n, { local: n });
        for (const s of stmt.specifiers) {
          if (s.type === 'ExportSpecifier' && s.exportKind === 'type') continue;
          const exported = exportedName(s.exported);
          if (stmt.source) {
            const imported = s.type === 'ExportNamespaceSpecifier' ? '*' : s.type === 'ExportDefaultSpecifier' ? 'default' : exportedName(s.local);
            mod.exports.set(exported, { source: stmt.source.value, imported });
          } else if (s.type === 'ExportSpecifier') mod.exports.set(exported, { local: exportedName(s.local) });
        }
        break;
      case 'ExportAllDeclaration':
        if (stmt.exportKind !== 'type') mod.starExports.push(stmt.source.value);
        break;
      case 'ExportDefaultDeclaration': {
        const d = stmt.declaration;
        if ((d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') && d.id) {
          declare(mod.locals, d);
          mod.exports.set('default', { local: d.id.name });
        } else if (d.type === 'Identifier') {
          mod.exports.set('default', { local: d.name });
        } else {
          mod.locals.set(DEFAULT_LOCAL, d.type.startsWith('TS') && d.type !== 'TSAsExpression' && d.type !== 'TSSatisfiesExpression' ? d : unwrapExpression(d));
          mod.exports.set('default', { local: DEFAULT_LOCAL });
        }
        break;
      }
      default:
        declare(mod.locals, stmt);
    }
  }
  return mod;
}
