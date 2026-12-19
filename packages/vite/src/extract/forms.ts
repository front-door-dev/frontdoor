import type { NodePath } from '@babel/traverse';
import type * as t from '@babel/types';
import type { JsonSchema } from '@front-door/core';
import { unwrapExpression, type Project } from '../ast/project';
import { traverse } from '../ast/traverse';
import { evaluateZodSchema } from './zod-eval';
import { staticZodToJsonSchema } from './zod-static';

/** A React Hook Form form validated by a Zod schema. */
export interface ExtractedForm {
  file: string;
  /** Component that calls useForm. */
  component: string;
  /** The component function node (for locating JSX/handlers). */
  componentNode: t.Node;
  schema: JsonSchema;
  schemaName?: string;
  schemaSource: 'evaluated' | 'static';
  /** Field names passed to register('…') in the component (falls back to schema keys). */
  fields: string[];
  /** Local name (or `form.handleSubmit`) of RHF's handleSubmit. */
  handleSubmit: string;
  /** Argument passed to handleSubmit(...) — the submit callback. */
  submitHandler?: t.Node;
  warnings: string[];
  loc: { line: number; column: number };
}

type FnPath = NodePath<t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression>;

/** Name of the component a function path defines. */
export function componentName(fn: FnPath): string | undefined {
  const node = fn.node;
  if (node.type === 'FunctionDeclaration') return node.id?.name ?? 'default';
  const parent = fn.parentPath;
  if (parent?.isVariableDeclarator() && parent.node.id.type === 'Identifier') return parent.node.id.name;
  if (parent?.isCallExpression()) {
    // memo(() => …) / forwardRef(…)
    const decl = parent.parentPath;
    if (decl?.isVariableDeclarator() && decl.node.id.type === 'Identifier') return decl.node.id.name;
  }
  if (parent?.isExportDefaultDeclaration()) return 'default';
  return undefined;
}

/** Outermost enclosing function whose name looks like a component (Capitalized). */
export function enclosingComponent(path: NodePath): FnPath | undefined {
  let found: FnPath | undefined;
  let p: NodePath | null = path.parentPath;
  while (p) {
    if (p.isFunctionDeclaration() || p.isFunctionExpression() || p.isArrowFunctionExpression()) {
      const name = componentName(p as FnPath);
      if (name && (/^[A-Z]/.test(name) || name === 'default')) found = p as FnPath;
    }
    p = p.parentPath;
  }
  return found;
}

const calleeText = (c: t.Node): string | undefined =>
  c.type === 'Identifier' ? c.name : c.type === 'MemberExpression' && c.object.type === 'Identifier' && c.property.type === 'Identifier' ? `${c.object.name}.${c.property.name}` : undefined;

interface RawForm {
  file: string;
  component: string;
  componentNode: t.Node;
  schemaArg: t.Node;
  handleSubmit: string;
  register: string;
  submitHandler?: t.Node;
  fields: string[];
  loc: { line: number; column: number };
}

function findRawForms(project: Project): RawForm[] {
  const out: RawForm[] = [];
  for (const mod of project.modules.values()) {
    if (!mod.code.includes('useForm')) continue;
    traverse(mod.ast, {
      CallExpression(path) {
        const callee = path.node.callee;
        const isUseForm = (callee.type === 'Identifier' && callee.name === 'useForm') || (callee.type === 'MemberExpression' && callee.property.type === 'Identifier' && callee.property.name === 'useForm');
        if (!isUseForm) return;
        const opts = path.node.arguments[0] ? unwrapExpression(path.node.arguments[0]) : undefined;
        if (opts?.type !== 'ObjectExpression') return;
        let schemaArg: t.Node | undefined;
        for (const p of opts.properties) {
          if (p.type !== 'ObjectProperty' || p.key.type !== 'Identifier' || p.key.name !== 'resolver') continue;
          const r = unwrapExpression(p.value);
          if (r.type === 'CallExpression' && r.callee.type === 'Identifier' && r.callee.name === 'zodResolver' && r.arguments[0]) schemaArg = r.arguments[0];
        }
        if (!schemaArg) return;
        const fn = enclosingComponent(path);
        if (!fn) return;

        let handleSubmit = 'handleSubmit';
        let register = 'register';
        const decl = path.parentPath;
        if (decl.isVariableDeclarator()) {
          const id = decl.node.id;
          if (id.type === 'Identifier') {
            handleSubmit = `${id.name}.handleSubmit`;
            register = `${id.name}.register`;
          } else if (id.type === 'ObjectPattern') {
            for (const p of id.properties) {
              if (p.type !== 'ObjectProperty' || p.key.type !== 'Identifier' || p.value.type !== 'Identifier') continue;
              if (p.key.name === 'handleSubmit') handleSubmit = p.value.name;
              if (p.key.name === 'register') register = p.value.name;
            }
          }
        }

        let submitHandler: t.Node | undefined;
        const fields: string[] = [];
        fn.traverse({
          CallExpression(inner) {
            const name = calleeText(inner.node.callee);
            const a0 = inner.node.arguments[0];
            if (name === handleSubmit && a0 && !submitHandler) submitHandler = a0;
            if (name === register && a0?.type === 'StringLiteral' && !fields.includes(a0.value)) fields.push(a0.value);
          },
        });
        out.push({
          file: mod.file,
          component: componentName(fn)!,
          componentNode: fn.node,
          schemaArg,
          handleSubmit,
          register,
          submitHandler,
          fields,
          loc: path.node.loc?.start ?? { line: 0, column: 0 },
        });
      },
    });
  }
  return out;
}

/** Find the module + export name a schema identifier can be imported by, if any. */
function exportedAs(project: Project, file: string, node: t.Node): { file: string; exportName: string } | undefined {
  const n = unwrapExpression(node);
  if (n.type !== 'Identifier') return undefined;
  const sym = project.resolveBinding(file, n.name);
  if (!sym?.file) return undefined;
  const mod = project.modules.get(sym.file);
  for (const [exported, b] of mod?.exports ?? []) if ('local' in b && b.local === sym.name) return { file: sym.file, exportName: exported };
  return undefined;
}

/** Extract React Hook Form + zodResolver forms and compile their schemas to JSON Schema. */
export async function extractForms(project: Project): Promise<ExtractedForm[]> {
  const raws = findRawForms(project);
  const cache = new Map<string, Promise<JsonSchema>>();
  return Promise.all(
    raws.map(async (raw): Promise<ExtractedForm> => {
      const arg = unwrapExpression(raw.schemaArg);
      const schemaName = arg.type === 'Identifier' ? arg.name : undefined;
      let schema: JsonSchema | undefined;
      let schemaSource: ExtractedForm['schemaSource'] = 'static';
      const warnings: string[] = [];
      // `schema`, or a factory call `makeSchema(arg)` that is evaluated with no arguments
      const factory = arg.type === 'CallExpression' && arg.callee.type === 'Identifier' ? arg.callee : undefined;
      const exp = exportedAs(project, raw.file, factory ?? raw.schemaArg);
      if (exp) {
        const key = `${exp.file}#${exp.exportName}${factory ? '()' : ''}`;
        if (!cache.has(key)) cache.set(key, evaluateZodSchema(project.root, exp.file, exp.exportName, !!factory));
        try {
          schema = await cache.get(key)!;
          schemaSource = 'evaluated';
        } catch (e) {
          warnings.push(`could not evaluate ${schemaName ?? 'schema'} (${(e as Error).message.split('\n')[0]}); compiled statically instead`);
        }
      }
      if (!schema) {
        const s = staticZodToJsonSchema(project, raw.file, raw.schemaArg);
        schema = s.schema;
        warnings.push(...s.warnings);
      }
      if (schema.type !== 'object') {
        // A tool's input must be an object: fall back to the registered field names.
        warnings.push('the schema did not compile to an object; exposing its registered fields without constraints');
        schema = { type: 'object', properties: Object.fromEntries(raw.fields.map((f) => [f, {}])) };
      }
      const props = (schema as { properties?: Record<string, unknown> }).properties;
      return {
        file: raw.file,
        component: raw.component,
        componentNode: raw.componentNode,
        schema,
        ...(schemaName ? { schemaName } : {}),
        schemaSource,
        fields: raw.fields.length ? raw.fields : Object.keys(props ?? {}),
        handleSubmit: raw.handleSubmit,
        ...(raw.submitHandler ? { submitHandler: raw.submitHandler } : {}),
        warnings,
        loc: raw.loc,
      };
    }),
  );
}
