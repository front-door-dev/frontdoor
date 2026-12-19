import { ACTION_KINDS, IR_VERSION } from './ir';

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** WebMCP-safe tool name check. */
export function isValidToolName(name: string): boolean {
  return TOOL_NAME.test(name);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** Extract `:param` names from a path pattern. */
export function pathParams(path: string): string[] {
  return [...path.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => m[1]!);
}

/**
 * Structural validation of a manifest. Returns every problem found rather than
 * throwing on the first, so adapters can surface all diagnostics at once.
 */
export function validateManifest(input: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isObj(input)) return { ok: false, errors: ['manifest: expected object'] };

  if (input.irVersion !== IR_VERSION) errors.push(`irVersion: expected "${IR_VERSION}"`);

  if (!isObj(input.app)) errors.push('app: required object');
  else if (!isNonEmptyString(input.app.name)) errors.push('app.name: required non-empty string');

  const routeIds = new Set<string>();
  if (!Array.isArray(input.routes)) errors.push('routes: required array');
  else
    input.routes.forEach((r: unknown, i) => {
      const at = `routes[${i}]`;
      if (!isObj(r)) return void errors.push(`${at}: expected object`);
      if (!isNonEmptyString(r.id)) errors.push(`${at}.id: required non-empty string`);
      else if (routeIds.has(r.id)) errors.push(`${at}.id: duplicate "${r.id}"`);
      else routeIds.add(r.id);
      if (typeof r.path !== 'string' || !r.path.startsWith('/')) errors.push(`${at}.path: must start with "/"`);
      if (!Array.isArray(r.params)) errors.push(`${at}.params: required array`);
      else if (typeof r.path === 'string') {
        const declared = pathParams(r.path);
        for (const p of r.params) if (!declared.includes(p as string)) errors.push(`${at}.params: "${String(p)}" not in path "${r.path}"`);
      }
    });

  const actionIds = new Set<string>();
  const toolNames = new Set<string>();
  if (!Array.isArray(input.actions)) errors.push('actions: required array');
  else
    input.actions.forEach((a: unknown, i) => {
      const at = `actions[${i}]`;
      if (!isObj(a)) return void errors.push(`${at}: expected object`);
      if (!isNonEmptyString(a.id)) errors.push(`${at}.id: required non-empty string`);
      else if (actionIds.has(a.id)) errors.push(`${at}.id: duplicate "${a.id}"`);
      else actionIds.add(a.id);

      if (typeof a.name !== 'string' || !isValidToolName(a.name)) errors.push(`${at}.name: invalid tool name`);
      else if (toolNames.has(a.name)) errors.push(`${at}.name: duplicate tool name "${a.name}"`);
      else toolNames.add(a.name);

      if (!isNonEmptyString(a.description)) errors.push(`${at}.description: required non-empty string`);
      if (!ACTION_KINDS.includes(a.kind as never)) errors.push(`${at}.kind: must be one of ${ACTION_KINDS.join(', ')}`);
      if (!isNonEmptyString(a.bindingId)) errors.push(`${at}.bindingId: required non-empty string`);
      if (a.routeId !== undefined && !routeIds.has(a.routeId as string)) errors.push(`${at}.routeId: unknown route "${String(a.routeId)}"`);
      if (a.target !== undefined && !isNonEmptyString(a.target)) errors.push(`${at}.target: must be a non-empty string`);

      if (!isObj(a.inputSchema)) errors.push(`${at}.inputSchema: required object`);
      else if (a.inputSchema.type !== 'object') errors.push(`${at}.inputSchema.type: must be "object"`);

      if (!isObj(a.guardrails)) errors.push(`${at}.guardrails: required object`);
      else if (typeof a.guardrails.confirm !== 'boolean') errors.push(`${at}.guardrails.confirm: required boolean`);
    });

  return { ok: errors.length === 0, errors };
}

/** JSON Schema (2020-12) describing a FrontdoorManifest, for external tooling. */
export const manifestJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://frontdoor.dev/schemas/manifest-0.1.json',
  title: 'FrontdoorManifest',
  type: 'object',
  required: ['irVersion', 'app', 'routes', 'actions'],
  properties: {
    irVersion: { const: IR_VERSION },
    app: {
      type: 'object',
      required: ['name'],
      properties: { name: { type: 'string', minLength: 1 }, description: { type: 'string' }, framework: { type: 'string' }, host: { type: 'string' } },
    },
    routes: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'path', 'params'],
        properties: {
          id: { type: 'string' },
          path: { type: 'string', pattern: '^/' },
          title: { type: 'string' },
          description: { type: 'string' },
          params: { type: 'array', items: { type: 'string' } },
          parentId: { type: 'string' },
          lazy: { type: 'boolean' },
        },
      },
    },
    actions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'name', 'description', 'kind', 'bindingId', 'inputSchema', 'guardrails'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string', pattern: TOOL_NAME.source },
          description: { type: 'string', minLength: 1 },
          kind: { enum: [...ACTION_KINDS] },
          routeId: { type: 'string' },
          component: { type: 'string' },
          bindingId: { type: 'string' },
          target: { type: 'string', minLength: 1 },
          inputSchema: { type: 'object', required: ['type'], properties: { type: { const: 'object' } } },
          guardrails: {
            type: 'object',
            required: ['confirm'],
            properties: { confirm: { type: 'boolean' }, confirmMessage: { type: 'string' }, ignore: { type: 'boolean' }, readOnly: { type: 'boolean' } },
          },
        },
      },
    },
    representativeQueries: { type: 'array', items: { type: 'string' } },
  },
} as const;
