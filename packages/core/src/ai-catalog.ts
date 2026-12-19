import type { FrontdoorManifest } from './ir';
import type { ValidationResult } from './validate';

/** Agentic Resource Discovery catalog location. */
export const AI_CATALOG_PATH = '/.well-known/ai-catalog.json';
/** Where the full Frontdoor manifest is served for headless (bridge) agents. */
export const MANIFEST_PATH = '/.well-known/frontdoor/manifest.json';

export const WEBMCP_MEDIA_TYPE = 'application/vnd.frontdoor.webmcp+json';
export const BRIDGE_MEDIA_TYPE = 'application/vnd.frontdoor.bridge+json';

export interface AiCatalogCapability {
  name: string;
  description: string;
  route?: string;
  requiresConfirmation?: true;
}

export interface AiCatalogEntry {
  identifier: string;
  displayName: string;
  description?: string;
  mediaType: string;
  url?: string;
  data?: unknown;
  representativeQueries?: string[];
  capabilities?: AiCatalogCapability[];
}

export interface AiCatalog {
  specVersion: string;
  host: { displayName: string; identifier: string };
  entries: AiCatalogEntry[];
}

export interface AiCatalogOptions {
  /** Public origin, e.g. `https://shop.example`. Omit at build time for relative URLs. */
  origin?: string;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^-|-$/g, '');

/** Build `/.well-known/ai-catalog.json` from a manifest. */
export function generateAiCatalog(manifest: FrontdoorManifest, options: AiCatalogOptions = {}): AiCatalog {
  const origin = (options.origin ?? manifest.app.host ?? '').replace(/\/$/, '');
  const hostId = origin ? new URL(origin).host : slug(manifest.app.name);
  const at = (path: string) => `${origin}${path}`;
  const routePath = new Map(manifest.routes.map((r) => [r.id, r.path]));

  const visible = manifest.actions.filter((a) => !a.guardrails.ignore);
  const capabilities: AiCatalogCapability[] = visible.map((a) => {
    const route = a.routeId ? routePath.get(a.routeId) : undefined;
    return {
      name: a.name,
      description: a.description,
      ...(route ? { route } : {}),
      ...(a.guardrails.confirm ? { requiresConfirmation: true as const } : {}),
    };
  });
  const queries = manifest.representativeQueries?.length ? manifest.representativeQueries : visible.map((a) => a.description);
  const description = manifest.app.description;

  return {
    specVersion: '1.0',
    host: { displayName: manifest.app.name, identifier: hostId },
    entries: [
      {
        identifier: `urn:frontdoor:${hostId}:webmcp`,
        displayName: `${manifest.app.name} (in-browser tools)`,
        ...(description ? { description } : {}),
        mediaType: WEBMCP_MEDIA_TYPE,
        url: at('/'),
        representativeQueries: queries,
        capabilities,
      },
      {
        identifier: `urn:frontdoor:${hostId}:bridge`,
        displayName: `${manifest.app.name} (headless JSON/diff bridge)`,
        mediaType: BRIDGE_MEDIA_TYPE,
        url: at(MANIFEST_PATH),
        capabilities,
      },
    ],
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Structural check of an ai-catalog document. */
export function validateAiCatalog(input: unknown): ValidationResult {
  const errors: string[] = [];
  const c = isObj(input) ? input : {};
  if (typeof c.specVersion !== 'string') errors.push('specVersion: required string');
  if (!isObj(c.host)) errors.push('host: required object');
  else {
    if (typeof c.host.displayName !== 'string') errors.push('host.displayName: required string');
    if (typeof c.host.identifier !== 'string') errors.push('host.identifier: required string');
  }
  if (!Array.isArray(c.entries)) errors.push('entries: required array');
  else
    c.entries.forEach((e: unknown, i) => {
      const at = `entries[${i}]`;
      if (!isObj(e)) return void errors.push(`${at}: expected object`);
      if (typeof e.identifier !== 'string' || !e.identifier.startsWith('urn:')) errors.push(`${at}.identifier: must be a URN`);
      if (typeof e.displayName !== 'string') errors.push(`${at}.displayName: required string`);
      if (typeof e.mediaType !== 'string') errors.push(`${at}.mediaType: required string`);
      if (e.url === undefined && e.data === undefined) errors.push(`${at}: needs url or data`);
    });
  return { ok: errors.length === 0, errors };
}
