/**
 * Frontdoor Intermediate Representation (IR).
 *
 * The IR is the framework-agnostic contract between adapters (React/Vite today;
 * Vue, Next.js, Angular, Shopify, WordPress later) and the standards emitters
 * (WebMCP, /.well-known/ai-catalog.json, JSON/diff bridge). Nothing in here may
 * import a UI framework or a bundler.
 */

export const IR_VERSION = '0.1' as const;
export type IrVersion = typeof IR_VERSION;

/** JSON-compatible value. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Subset of JSON Schema (draft 2020-12) used for action inputs. */
export interface JsonSchema {
  type?: 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'null' | Array<string>;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: JsonValue[];
  const?: JsonValue;
  format?: string;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  minItems?: number;
  maxItems?: number;
  default?: JsonValue;
  additionalProperties?: boolean | JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  [extension: `x-${string}`]: unknown;
}

/** Object-typed JSON Schema, required for tool inputs. */
export interface ObjectJsonSchema extends JsonSchema {
  type: 'object';
  properties?: Record<string, JsonSchema>;
}

/** Where an IR node came from in user source code (for diagnostics). */
export interface SourceLocation {
  file: string;
  line: number;
  column: number;
}

/** A navigable page/view. */
export interface RouteIR {
  /** Stable id, conventionally `route:<path>`. */
  id: string;
  /** Path pattern using `:param` segments, e.g. `/checkout/:flightId`. */
  path: string;
  title?: string;
  description?: string;
  /** Names of dynamic params in `path`. */
  params: string[];
  parentId?: string;
  lazy?: boolean;
  source?: SourceLocation;
}

export type ActionKind = 'click' | 'submit' | 'navigate' | 'input';
export const ACTION_KINDS: readonly ActionKind[] = ['click', 'submit', 'navigate', 'input'];

/** Safety guardrails attached to an action. */
export interface Guardrails {
  /** Requires explicit human confirmation before execution (`data-frontdoor-confirm`). */
  confirm: boolean;
  confirmMessage?: string;
  /** Never exposed to agents (`data-frontdoor-ignore`). Adapters normally drop these entirely. */
  ignore?: boolean;
  /** Action has no side effects (safe to retry / call speculatively). */
  readOnly?: boolean;
}

/** A typed action an agent may invoke; maps 1:1 to a WebMCP tool. */
export interface ActionIR {
  /** Stable id, conventionally `action:<name>`. */
  id: string;
  /** Tool name: `^[A-Za-z0-9_-]{1,64}$`. */
  name: string;
  description: string;
  kind: ActionKind;
  /** Route where the action is available. Omitted = global (available everywhere). */
  routeId?: string;
  /** Component that owns the action, for lifecycle scoping. */
  component?: string;
  /** DOM binding id (value of `data-fd-id`) the runtime resolves to an element. */
  bindingId: string;
  inputSchema: ObjectJsonSchema;
  guardrails: Guardrails;
  /** For `navigate` actions: the path it leads to, as a route pattern when it varies (`/trips/:reference`). */
  target?: string;
  source?: SourceLocation;
}

export interface AppInfo {
  name: string;
  description?: string;
  /** Adapter that produced the manifest, e.g. `react`. */
  framework?: string;
  /** Public origin, e.g. `https://skybook.example`. Filled at build/deploy time. */
  host?: string;
}

/** The full compiled description of an app. */
export interface FrontdoorManifest {
  irVersion: IrVersion;
  app: AppInfo;
  routes: RouteIR[];
  actions: ActionIR[];
  /** Example natural-language requests the app can satisfy (feeds ai-catalog representativeQueries). */
  representativeQueries?: string[];
}

/** A point-in-time view of app state, as seen by an agent. */
export interface StateNode {
  route: { path: string; params: Record<string, string>; query: Record<string, string> };
  /** Names of tools currently available. */
  tools: string[];
  /** App-visible data: form values, list summaries, selection, errors... */
  data: { [key: string]: JsonValue };
}

export type DiffOp =
  | { op: 'add'; path: string; value: JsonValue }
  | { op: 'remove'; path: string }
  | { op: 'replace'; path: string; value: JsonValue };

/** Structural difference between two StateNodes (JSON-Pointer paths, RFC 6901). */
export interface StateDiff {
  ops: DiffOp[];
}
