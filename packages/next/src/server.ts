import { generateAiCatalog, type AiCatalogOptions, type FrontdoorManifest } from '@front-door/core';

const CORS_HEADERS: Record<string, string> = {
  'content-type': 'application/json; charset=utf-8',
  'access-control-allow-origin': '*',
  'cache-control': 'public, max-age=60',
};

function requestOrigin(request: Request): string | undefined {
  const proto = request.headers.get('x-forwarded-proto');
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  if (host) {
    const scheme = proto?.split(',')[0]?.trim() || (host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : 'https');
    return `${scheme}://${host.split(',')[0]!.trim()}`;
  }
  try {
    return new URL(request.url).origin;
  } catch {
    return undefined;
  }
}

/**
 * Optional App Router `GET` route handler (`app/.well-known/ai-catalog.json/route.ts`)
 * for multi-domain deployments that compute `ai-catalog.json` URLs from the incoming request origin.
 */
export function createCatalogRouteHandler(manifest: FrontdoorManifest, options: AiCatalogOptions = {}) {
  return function GET(request: Request): Response {
    const origin = options.origin ?? requestOrigin(request);
    const catalog = generateAiCatalog(manifest, { ...options, ...(origin ? { origin } : {}) });
    return new Response(JSON.stringify(catalog, null, 2), { status: 200, headers: CORS_HEADERS });
  };
}

/**
 * Optional App Router `GET` route handler (`app/.well-known/frontdoor/manifest.json/route.ts`)
 * serving the compiled Frontdoor manifest dynamically.
 */
export function createManifestRouteHandler(manifest: FrontdoorManifest) {
  const body = JSON.stringify(manifest, null, 2);
  return function GET(): Response {
    return new Response(body, { status: 200, headers: CORS_HEADERS });
  };
}
