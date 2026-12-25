import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import React, { useActionState, useState } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateManifest, type FrontdoorManifest, type ModelContextLike, type WebMcpTool } from '@front-door/core';
import {
  analyzeNextProject,
  clearNextAnalysisCache,
  ensureNextAnalysis,
  withFrontdoor,
  type NextConfigLike,
} from '../src/index';
import frontdoorNextLoader from '../src/loader';
import { createCatalogRouteHandler, createManifestRouteHandler } from '../src/server';
import { NextFrontdoorProvider } from '../src/client';

let mockPathname = '/';
vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
}));

async function makeTempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

async function writeFixtureFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    await mkdir(join(full, '..'), { recursive: true });
    await writeFile(full, content, 'utf8');
  }
}

function runLoader(resourcePath: string, source: string, root: string): Promise<{ code?: string; map?: unknown }> {
  return new Promise((resolve, reject) => {
    frontdoorNextLoader.call(
      {
        resourcePath,
        rootContext: root,
        getOptions: () => ({ root, options: { failOnUncovered: true } }),
        async: () => (err, code, map) => {
          if (err) reject(err);
          else resolve({ code, map });
        },
      },
      source,
    );
  });
}

describe('@front-door/next — App Router, Server Actions, and Pages Router', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    cleanup();
    clearNextAnalysisCache();
    mockPathname = '/';
    for (const d of dirs.splice(0)) {
      await rm(d, { recursive: true, force: true });
    }
  });

  it('extracts App Router routes, next/link, client actions, and Zod-backed Server Actions (useActionState + bind)', async () => {
    const root = await makeTempDir('fd-next-app-');
    dirs.push(root);

    await writeFixtureFiles(root, {
      'package.json': JSON.stringify({ name: 'next-app-fixture' }),
      'app/layout.tsx': `
        import Link from 'next/link';
        export default function RootLayout({ children }: { children: React.ReactNode }) {
          return (
            <html>
              <body>
                <nav>
                  <Link href="/">Home</Link>
                  <Link href="/checkout">Checkout</Link>
                  <Link href="/users">Users</Link>
                </nav>
                {children}
              </body>
            </html>
          );
        }
      `,
      'app/loading.tsx': `export default function Loading() { return <div>Loading...</div>; }`,
      'app/error.tsx': `'use client'; export default function Err() { return <div>Error</div>; }`,
      'app/@modal/page.tsx': `export default function ModalSlot() { return null; }`,
      'app/page.tsx': `
        import { QuickJump } from '../components/QuickJump';
        export const metadata = { title: 'Storefront', description: 'Browse catalog' };
        export default function HomePage() {
          return <main><h1>Storefront</h1><QuickJump /></main>;
        }
      `,
      'components/QuickJump.tsx': `
        'use client';
        import { useRouter } from 'next/navigation';
        export function QuickJump() {
          const router = useRouter();
          return <button type="button" onClick={() => router.push('/checkout')}>Express checkout</button>;
        }
      `,
      'actions/checkout.ts': `
        'use server';
        import { z } from 'zod';

        export const CheckoutSchema = z.object({
          email: z.string().email(),
          cardNumber: z.string().min(12),
          country: z.enum(['US', 'IL', 'GB']),
        });

        export async function placeOrderAction(_prev: { error?: string }, formData: FormData) {
          const parsed = CheckoutSchema.safeParse(Object.fromEntries(formData));
          if (!parsed.success) return { error: 'Invalid payment input' };
          return {};
        }

        export const EditUserSchema = z.object({
          name: z.string().min(2),
          role: z.enum(['Owner', 'Admin', 'Viewer']),
        });

        export async function updateUserAction(_id: string, _prev: { error?: string }, formData: FormData) {
          const parsed = EditUserSchema.parse(Object.fromEntries(formData));
          return { ok: Boolean(parsed) };
        }
      `,
      'app/(store)/checkout/page.tsx': `
        'use client';
        import { useActionState } from 'react';
        import { placeOrderAction } from '../../../actions/checkout';

        export default function CheckoutPage() {
          const [state, formAction, pending] = useActionState(placeOrderAction, {});
          return (
            <form action={formAction}>
              {state.error && <p role="alert">{state.error}</p>}
              <label>Email <input name="email" type="email" /></label>
              <label>Card number <input name="cardNumber" /></label>
              <label>Country
                <select name="country" defaultValue="IL">
                  <option value="US">US</option>
                  <option value="IL">IL</option>
                  <option value="GB">GB</option>
                </select>
              </label>
              <button type="submit" disabled={pending}>Place order</button>
            </form>
          );
        }
      `,
      'app/users/[id]/page.tsx': `
        'use client';
        import { useActionState } from 'react';
        import { updateUserAction } from '../../../actions/checkout';

        export default function EditUserPage({ user }: { user: { id: string; name: string; role: string } }) {
          const boundUpdate = updateUserAction.bind(null, user.id);
          const [state, formAction] = useActionState(boundUpdate, {});
          return (
            <form action={formAction}>
              {state.error && <p role="alert">{state.error}</p>}
              <label>Full name <input name="name" defaultValue={user.name} /></label>
              <label>Role
                <select name="role" defaultValue={user.role}>
                  <option value="Owner">Owner</option>
                  <option value="Admin">Admin</option>
                  <option value="Viewer">Viewer</option>
                </select>
              </label>
              <button type="submit">Save changes</button>
            </form>
          );
        }
      `,
      'app/docs/[...slug]/page.tsx': `
        export default function DocsCatchAll() {
          return <article>Docs</article>;
        }
      `,
    });

    const res = await ensureNextAnalysis(root, { failOnUncovered: true, origin: 'https://shop.example' });
    expect(validateManifest(res.manifest).errors).toEqual([]);
    expect(res.coverage.uncovered).toEqual([]);

    // Routes: `(store)` stripped, `@modal`, `loading`, `error` ignored, `[id]` -> `:id`, `[...slug]` -> `*`
    expect(res.manifest.routes.map((r) => r.path)).toEqual(['/', '/checkout', '/docs/*', '/users/:id']);

    // useRouter().push stays a click tool scoped to `/`
    const expressBtn = res.manifest.actions.find((a) => a.name === 'express_checkout');
    expect(expressBtn?.kind).toBe('click');
    expect(expressBtn?.routeId).toBe('route:/');

    // next/link in layout becomes global navigate tools
    const goCheckout = res.manifest.actions.find((a) => a.name === 'go_to_checkout');
    expect(goCheckout?.kind).toBe('navigate');
    expect(goCheckout?.routeId).toBeUndefined();

    // Server action via useActionState: Zod schema extracted + defaultValue="IL" marked optional with default + payment auto-guard
    const placeOrder = res.manifest.actions.find((a) => a.name === 'place_order');
    expect(placeOrder?.kind).toBe('submit');
    expect(placeOrder?.routeId).toBe('route:/checkout');
    expect(placeOrder?.guardrails.confirm).toBe(true);
    expect(placeOrder?.inputSchema.properties?.email).toMatchObject({ type: 'string', format: 'email' });
    expect(placeOrder?.inputSchema.properties?.cardNumber).toMatchObject({ type: 'string', minLength: 12 });
    expect(placeOrder?.inputSchema.properties?.country).toMatchObject({ enum: ['US', 'IL', 'GB'], default: 'IL' });
    expect(placeOrder?.inputSchema.required).toEqual(['email', 'cardNumber']);

    // Server action via .bind() + useActionState with dynamic record prefills (`defaultValue={user.name}`) -> fields optional!
    const saveUser = res.manifest.actions.find((a) => a.name === 'save_changes');
    expect(saveUser?.kind).toBe('submit');
    expect(saveUser?.routeId).toBe('route:/users/:id');
    expect(saveUser?.inputSchema.properties?.role).toMatchObject({ enum: ['Owner', 'Admin', 'Viewer'] });
    expect(saveUser?.inputSchema.required).toBeUndefined();

    // Public artifacts written
    const pubManifest = JSON.parse(await readFile(join(root, 'public/.well-known/frontdoor/manifest.json'), 'utf8')) as FrontdoorManifest;
    expect(pubManifest.app.framework).toBe('next');
    const pubCatalog = JSON.parse(await readFile(join(root, 'public/.well-known/ai-catalog.json'), 'utf8')) as {
      entries: { capabilities?: unknown[] }[];
    };
    expect(pubCatalog.entries[0]?.capabilities?.length).toBe(res.manifest.actions.length);

    // Loader preserves 'use client' directive at top of file while injecting data-fd-id
    const checkoutPath = join(root, 'app/(store)/checkout/page.tsx');
    const checkoutSrc = await readFile(checkoutPath, 'utf8');
    const loaded = await runLoader(checkoutPath, checkoutSrc, root);
    expect(loaded.code?.trimStart().startsWith("'use client';")).toBe(true);
    expect(loaded.code).toContain(`data-fd-id="${placeOrder!.bindingId}"`);
  });

  it('configures Webpack, Turbopack, and dynamic server route handlers cleanly', async () => {
    const root = await makeTempDir('fd-next-cfg-');
    dirs.push(root);
    await writeFixtureFiles(root, {
      'package.json': JSON.stringify({ name: 'cfg-app' }),
      'app/page.tsx': `import Link from 'next/link'; export default function Page() { return <Link href="/about">About</Link>; }`,
      'app/about/page.tsx': `export default function About() { return <h1>About</h1>; }`,
    });

    const wrapped = withFrontdoor({ reactStrictMode: true }, { root, turbopack: true }) as NextConfigLike;
    expect(wrapped.turbopack).toBeDefined();

    const webpackCfg: Record<string, unknown> = { module: { rules: [] }, resolve: { alias: {} }, plugins: [] };
    wrapped.webpack!(webpackCfg, { dir: root, dev: false, isServer: false });
    const rules = (webpackCfg.module as { rules: { enforce?: string }[] }).rules;
    expect(rules[0]?.enforce).toBe('pre');
    const aliases = (webpackCfg.resolve as { alias: Record<string, string> }).alias;
    expect(aliases['@front-door/next/manifest']).toContain('manifest.mjs');

    const res = await analyzeNextProject(root);
    const getCatalog = createCatalogRouteHandler(res.manifest);
    const resp = getCatalog(
      new Request('http://internal/api', {
        headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'preview-42.vercel.app' },
      }),
    );
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { origin?: string; tools: { pageUrl?: string }[] };
    expect(JSON.stringify(body)).toContain('https://preview-42.vercel.app');

    const getManifest = createManifestRouteHandler(res.manifest);
    expect(getManifest().status).toBe(200);
  });

  it.each([
    ['14.2.35', false],
    ['15.2.9', false],
    ['15.3.0', true],
    ['16.5.3', true],
  ])('configures Turbopack on its own when Next.js %s reads that config', async (version, expected) => {
    const root = await makeTempDir('fd-next-ver-');
    dirs.push(root);
    await writeFixtureFiles(root, {
      'package.json': '{}',
      'node_modules/next/package.json': JSON.stringify({ name: 'next', version }),
    });
    expect('turbopack' in (withFrontdoor({}, { root }) as NextConfigLike)).toBe(expected);
    expect('turbopack' in (withFrontdoor({}, { root, turbopack: false }) as NextConfigLike)).toBe(false);
  });

  it('extracts Next.js Pages Router routes (pages/, _app layout, dynamic params, ignoring api/ and _document)', async () => {
    const root = await makeTempDir('fd-next-pages-');
    dirs.push(root);

    await writeFixtureFiles(root, {
      'package.json': JSON.stringify({ name: 'next-pages-fixture' }),
      'pages/_document.tsx': `export default function Doc() { return <html />; }`,
      'pages/404.tsx': `export default function NotFound() { return <h1>404</h1>; }`,
      'pages/api/flights.ts': `export default function handler(_req: unknown, res: { json: (x: unknown) => void }) { res.json({ ok: true }); }`,
      'pages/_app.tsx': `
        import Link from 'next/link';
        export default function MyApp({ Component, pageProps }: { Component: React.ComponentType<Record<string, unknown>>; pageProps: Record<string, unknown> }) {
          return (
            <div>
              <header>
                <Link href="/">Home</Link>
                <Link href="/trips">My trips</Link>
              </header>
              <Component {...pageProps} />
            </div>
          );
        }
      `,
      'pages/index.tsx': `
        import { useRouter } from 'next/router';
        export default function HomePage() {
          const router = useRouter();
          return (
            <form onSubmit={(e) => { e.preventDefault(); void router.push('/trips'); }}>
              <label>Origin <input name="origin" required /></label>
              <button type="submit">Search flights</button>
            </form>
          );
        }
      `,
      'pages/trips/index.tsx': `
        import Link from 'next/link';
        const TRIPS = [{ ref: 'WF-100' }, { ref: 'WF-200' }];
        export default function TripsPage() {
          return (
            <ul>
              {TRIPS.map((t) => (
                <li key={t.ref}><Link href={\`/trips/\${t.ref}\`}>Open trip</Link></li>
              ))}
            </ul>
          );
        }
      `,
      'pages/trips/[ref].tsx': `
        export default function TripDetailPage() {
          return <button type="button" onClick={() => undefined} data-frontdoor-ignore>Noop</button>;
        }
      `,
      'pages/help/[[...topic]].tsx': `
        export default function HelpTopicPage() {
          return <div>Help</div>;
        }
      `,
    });

    const res = await analyzeNextProject(root, { failOnUncovered: true });
    expect(validateManifest(res.manifest).errors).toEqual([]);
    expect(res.coverage.uncovered).toEqual([]);
    expect(res.manifest.routes.map((r) => r.path)).toEqual(['/', '/help/*', '/trips', '/trips/:ref']);

    // Header links in pages/_app.tsx are global (available on all routes)
    const goTrips = res.manifest.actions.find((a) => a.name === 'go_to_my_trips');
    expect(goTrips?.routeId).toBeUndefined();

    // Home form is scoped to `/`
    const searchFlights = res.manifest.actions.find((a) => a.name === 'search_flights');
    expect(searchFlights?.routeId).toBe('route:/');
    expect(searchFlights?.inputSchema.required).toEqual(['origin']);

    // Dynamic list link on `/trips`
    const openTrip = res.manifest.actions.find((a) => a.name === 'go_to_open_trip');
    expect(openTrip?.routeId).toBe('route:/trips');
    expect(openTrip?.target).toBe('/trips/:ref');
    expect(openTrip?.inputSchema.properties?.key).toMatchObject({ enum: ['WF-100', 'WF-200'] });
  });

  it('executes Server Action forms through NextFrontdoorProvider with useActionState pending & error handling', async () => {
    const tools = new Map<string, WebMcpTool>();
    const mc: ModelContextLike = {
      registerTool(tool, opts) {
        tools.set(tool.name, tool);
        opts?.signal?.addEventListener('abort', () => tools.delete(tool.name));
      },
    };

    const manifest: FrontdoorManifest = {
      irVersion: '0.1',
      app: { name: 'sa-runtime', framework: 'next' },
      routes: [{ id: 'route:/', path: '/', title: 'Home', params: [] }],
      actions: [
        {
          id: 'action:save_profile',
          name: 'save_profile',
          description: 'Submit profile form.',
          kind: 'submit',
          routeId: 'route:/',
          bindingId: 'fd-sa0001',
          inputSchema: {
            type: 'object',
            properties: {
              email: { type: 'string' },
              role: { type: 'string', enum: ['Admin', 'Viewer'] },
            },
            required: ['email'],
            additionalProperties: false,
          },
          guardrails: { confirm: false },
        },
      ],
    };

    function ServerActionForm() {
      const [saved, setSaved] = useState('');
      const [state, formAction, pending] = useActionState(
        async (_prev: { error?: string }, fd: FormData) => {
          await new Promise((r) => setTimeout(r, 120));
          const email = String(fd.get('email') ?? '');
          const role = String(fd.get('role') ?? 'Viewer');
          if (!email.includes('@')) return { error: 'Enter a valid work email' };
          setSaved(`${email}:${role}`);
          return {};
        },
        {},
      );

      return (
        <NextFrontdoorProvider manifest={manifest} modelContext={mc}>
          <form data-fd-id="fd-sa0001" action={formAction}>
            {state.error && <p role="alert">{state.error}</p>}
            <label>
              Email <input name="email" defaultValue="" />
            </label>
            <label>
              Role
              <select name="role" defaultValue="Viewer">
                <option value="Admin">Admin</option>
                <option value="Viewer">Viewer</option>
              </select>
            </label>
            <button type="submit" disabled={pending}>
              Save profile
            </button>
          </form>
          {saved && <output role="status">Saved {saved}</output>}
        </NextFrontdoorProvider>
      );
    }

    render(<ServerActionForm />);
    const saveTool = tools.get('save_profile');
    expect(saveTool).toBeDefined();

    // 1. Invalid email -> waits for async server action transition and captures role="alert" error
    const badRes = await saveTool!.execute({ email: 'not-an-email' });
    if (badRes.isError) throw new Error(`Tool returned isError: ${badRes.content[0]!.text}`);
    const badJson = JSON.parse(badRes.content[0]!.text) as { ok: boolean; errors?: { field: string; message: string }[] };
    expect(badJson.ok).toBe(false);
    expect(badJson.errors?.[0]?.message).toContain('Enter a valid work email');

    // 2. Valid email + role -> waits for pending state to clear and updates UI cleanly
    const okRes = await saveTool!.execute({ email: 'ada@acme.io', role: 'Admin' });
    const okJson = JSON.parse(okRes.content[0]!.text) as { ok: boolean };
    expect(okJson.ok).toBe(true);
    expect(document.body.textContent).toContain('Saved ada@acme.io:Admin');
  });
});
