export const PACKAGE_NAME = '@front-door/compiler';

export { applyAliases, tsconfigAliases, readTsconfigAliases, type ImportAlias } from './aliases';
export { analyzeProject, type AnalysisResult, type AnalyzeContext } from './analyze';
export { collectSourceFiles, toPosix, type CollectOptions } from './files';
export { applyInjections, type TransformedModule } from './inject';
export type { FrontdoorOptions, CoverageReport, CoverageMiss, ExpectedMiss } from './options';

export { literal } from './ast/literal';
export {
  Project,
  unwrapExpression,
  type LocalSymbol,
  type ExternalSymbol,
  type ResolvedSymbol,
  type ModuleInfo,
} from './ast/project';
export { traverse, generate } from './ast/traverse';

export { extractActions, toToolName, type Injection, type ExtractedAction, type ActionsResult } from './extract/actions';
export { extractForms, componentName, enclosingComponent, type ExtractedForm } from './extract/forms';
export { extractPlainFormSchema, toCamelFieldKey, type PlainForwarder } from './extract/plain-form';
export { extractRoutes, joinPath, titleFromName, type ComponentRef, type ExtractedRoute } from './extract/routes';
export { extractNextAppRoutes, extractNextPagesRoutes, extractNextRoutes, isClientModule } from './extract/next-routes';
export { extractTanStackRoutes, normalizeTanStackPath, type TanStackExtractedRoute } from './extract/tanstack-routes';
export { extractRemixRoutes, extractRemixRouteActionSchema } from './extract/remix-routes';
export { extractServerActionForm, type ResolvedServerAction } from './extract/server-actions';
export { evaluateZodSchema } from './extract/zod-eval';
export { staticZodToJsonSchema, type StaticSchemaResult } from './extract/zod-static';
export {
  compileSchemaNode,
  detectSchemaDialect,
  staticArkTypeToJsonSchema,
  staticSchemaToJsonSchema,
  staticValibotToJsonSchema,
  staticYupToJsonSchema,
  type SchemaDialect,
} from './extract/schema-compiler';
