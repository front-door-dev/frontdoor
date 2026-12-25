import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { validateManifest } from '@front-door/core';
import { analyzeProject, applyInjections } from '../src/index';
import { evaluateZodSchema } from '../src/extract/zod-eval';

async function makeFixture(prefix: string, files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    await mkdir(join(full, '..'), { recursive: true });
    await writeFile(full, content, 'utf8');
  }
  return dir;
}

describe('@front-door/compiler — React ecosystem', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs.splice(0)) {
      await rm(d, { recursive: true, force: true });
    }
  });

  it('extracts TanStack Router code-based and file-based routes, validateSearch query schemas, and parameterized <Link>', async () => {
    const dir = await makeFixture('fd-tanstack-router-', {
      'package.json': JSON.stringify({ name: 'tanstack-app', private: true }),
      'src/router.tsx': `
        import { createRootRoute, createRoute, createRouter, Link, Outlet, useNavigate } from '@tanstack/react-router';
        import { z } from 'zod';

        const OrdersSearchSchema = z.object({
          status: z.enum(['open', 'paid', 'refunded']).optional(),
          page: z.number().int().min(1).default(1),
        });

        const rootRoute = createRootRoute({
          component: function RootLayout() {
            return (
              <div>
                <nav>
                  <Link to="/">Dashboard</Link>
                  <Link to="/orders">Orders</Link>
                </nav>
                <Outlet />
              </div>
            );
          },
        });

        const indexRoute = createRoute({
          getParentRoute: () => rootRoute,
          path: '/',
          component: function HomePage() {
            const navigate = useNavigate();
            return (
              <main>
                <h1>Dashboard</h1>
                <button type="button" onClick={() => navigate({ to: '/orders' })}>View all orders</button>
              </main>
            );
          },
        });

        const ordersRoute = createRoute({
          getParentRoute: () => rootRoute,
          path: 'orders',
          validateSearch: OrdersSearchSchema,
          component: function OrdersPage() {
            const items = [{ id: 'ord-1', label: 'Order #1' }, { id: 'ord-2', label: 'Order #2' }];
            return (
              <ul>
                {items.map((item) => (
                  <li key={item.id}>
                    <Link to="/orders/$orderId" params={{ orderId: item.id }}>Open order</Link>
                  </li>
                ))}
              </ul>
            );
          },
        });

        const orderDetailRoute = createRoute({
          getParentRoute: () => ordersRoute,
          path: '$orderId',
          component: function OrderDetailPage() {
            return <article>Order details</article>;
          },
        });

        const routeTree = rootRoute.addChildren([indexRoute, ordersRoute.addChildren([orderDetailRoute])]);
        export const router = createRouter({ routeTree });
      `,
      'src/routes/_auth.tsx': `
        import { createFileRoute, Outlet } from '@tanstack/react-router';
        export const Route = createFileRoute('/_auth')({
          component: function AuthShell() { return <section><Outlet /></section>; },
        });
      `,
      'src/routes/_auth.account.tsx': `
        import { createFileRoute } from '@tanstack/react-router';
        export const Route = createFileRoute('/_auth/account')({
          component: function AccountPage() {
            return <button type="button" onClick={() => undefined}>Rotate API key</button>;
          },
        });
      `,
      'src/routes/docs.$.tsx': `
        import { createFileRoute } from '@tanstack/react-router';
        export const Route = createFileRoute('/docs/$')({
          component: function DocsSplatPage() { return <article>Docs</article>; },
        });
      `,
    });
    dirs.push(dir);

    const analysis = await analyzeProject(dir.replaceAll('\\', '/'), { failOnUncovered: true });
    expect(analysis.coverage.uncovered).toEqual([]);
    expect(validateManifest(analysis.manifest)).toEqual({ ok: true, errors: [] });

    const paths = analysis.manifest.routes.map((r) => r.path).sort();
    expect(paths).toEqual(['/', '/account', '/docs/*', '/orders', '/orders/:orderId']);

    const goToOrders = analysis.manifest.actions.find((a) => a.name === 'go_to_orders');
    expect(goToOrders).toBeDefined();
    expect(goToOrders?.kind).toBe('navigate');
    expect(goToOrders?.target).toBe('/orders');
    expect(goToOrders?.inputSchema.properties?.status).toMatchObject({
      type: 'string',
      enum: ['open', 'paid', 'refunded'],
    });
    expect(goToOrders?.inputSchema.properties?.page).toMatchObject({
      type: 'integer',
      minimum: 1,
      default: 1,
    });
    expect(goToOrders?.inputSchema.required ?? []).toEqual([]);

    const openOrder = analysis.manifest.actions.find((a) => a.name === 'go_to_open_order');
    expect(openOrder).toBeDefined();
    expect(openOrder?.target).toBe('/orders/:orderId');
    expect(openOrder?.inputSchema.required).toContain('key');

    const rotateKey = analysis.manifest.actions.find((a) => a.name === 'rotate_api_key');
    expect(rotateKey?.routeId).toBe('route:/account');
  });

  it('extracts React Router v7 Framework Mode (app/routes.ts) and Remix flat-file routes, <Form>, <fetcher.Form>, and route action schemas', async () => {
    const configDir = await makeFixture('fd-rr7-framework-', {
      'package.json': JSON.stringify({ name: 'rr7-framework-app', private: true }),
      'app/root.tsx': `
        import { Link, Outlet } from 'react-router';
        export default function Root() {
          return (
            <div>
              <nav>
                <Link to="/">Home</Link>
                <Link to="/billing/invoices">Invoices</Link>
              </nav>
              <Outlet />
            </div>
          );
        }
      `,
      'app/routes.ts': `
        import { type RouteConfig, index, layout, prefix, route } from '@react-router/dev/routes';
        export default [
          index('routes/home.tsx'),
          layout('routes/billing-layout.tsx', [
            ...prefix('billing', [
              route('invoices', 'routes/invoices.tsx'),
              route('invoices/:invoiceId', 'routes/invoice-detail.tsx'),
            ]),
          ]),
        ] satisfies RouteConfig;
      `,
      'app/routes/home.tsx': `
        import { Form } from 'react-router';
        import * as v from 'valibot';

        const SubscribeSchema = v.object({
          email: v.pipe(v.string(), v.email()),
          tier: v.picklist(['free', 'pro', 'team']),
        });

        export async function action({ request }: { request: Request }) {
          const fd = await request.formData();
          return v.parse(SubscribeSchema, Object.fromEntries(fd));
        }

        export default function HomeRoute() {
          return (
            <Form method="post">
              <label>Email <input name="email" type="email" /></label>
              <label>Tier
                <select name="tier">
                  <option value="free">Free</option>
                  <option value="pro">Pro</option>
                  <option value="team">Team</option>
                </select>
              </label>
              <button type="submit">Subscribe workspace</button>
            </Form>
          );
        }
      `,
      'app/routes/billing-layout.tsx': `
        import { Outlet } from 'react-router';
        export default function BillingLayout() { return <section><Outlet /></section>; }
      `,
      'app/routes/invoices.tsx': `
        import { useFetcher } from 'react-router';
        import { z } from 'zod';

        const MarkPaidSchema = z.object({
          note: z.string().min(3),
        });

        export async function clientAction({ request }: { request: Request }) {
          const fd = await request.formData();
          return MarkPaidSchema.parse(Object.fromEntries(fd));
        }

        export default function InvoicesRoute() {
          const fetcher = useFetcher();
          return (
            <fetcher.Form method="post">
              <label>Note <input name="note" /></label>
              <button type="submit">Record payment</button>
            </fetcher.Form>
          );
        }
      `,
      'app/routes/invoice-detail.tsx': `
        export default function InvoiceDetailRoute() { return <article>Invoice</article>; }
      `,
    });
    dirs.push(configDir);

    const rr7 = await analyzeProject(configDir.replaceAll('\\', '/'), { failOnUncovered: true });
    expect(rr7.coverage.uncovered).toEqual([]);
    expect(rr7.manifest.routes.map((r) => r.path)).toEqual([
      '/',
      '/billing/invoices',
      '/billing/invoices/:invoiceId',
    ]);

    const subscribe = rr7.manifest.actions.find((a) => a.name === 'subscribe_workspace');
    expect(subscribe?.kind).toBe('submit');
    expect(subscribe?.routeId).toBe('route:/');
    expect(subscribe?.inputSchema.properties?.email).toMatchObject({ type: 'string', format: 'email' });
    expect(subscribe?.inputSchema.properties?.tier).toMatchObject({
      type: 'string',
      enum: ['free', 'pro', 'team'],
    });
    expect(subscribe?.inputSchema.required).toEqual(expect.arrayContaining(['email', 'tier']));

    const recordPayment = rr7.manifest.actions.find((a) => a.name === 'record_payment');
    expect(recordPayment?.kind).toBe('submit');
    expect(recordPayment?.routeId).toBe('route:/billing/invoices');
    expect(recordPayment?.inputSchema.properties?.note).toMatchObject({ type: 'string', minLength: 3 });

    // Also verify Remix v2 flat-file route conventions (`_index.tsx`, `orders.$id.tsx`, `_auth.settings.tsx`, `files.$.tsx`)
    const flatDir = await makeFixture('fd-remix-flat-', {
      'package.json': JSON.stringify({ name: 'remix-flat-app', private: true }),
      'app/root.tsx': `export default function Root() { return <main />; }`,
      'app/routes/_index.tsx': `export default function Index() { return <h1>Home</h1>; }`,
      'app/routes/orders.$id.tsx': `export default function Order() { return <h1>Order</h1>; }`,
      'app/routes/_auth.settings.tsx': `export default function Settings() { return <h1>Settings</h1>; }`,
      'app/routes/files.$.tsx': `export default function Files() { return <h1>Files</h1>; }`,
    });
    dirs.push(flatDir);

    const remixFlat = await analyzeProject(flatDir.replaceAll('\\', '/'));
    expect(remixFlat.manifest.routes.map((r) => r.path)).toEqual([
      '/',
      '/files/*',
      '/orders/:id',
      '/settings',
    ]);
  });

  it('compiles Formik + Yup and TanStack Form schemas, initial defaults, and field-level validators', async () => {
    const dir = await makeFixture('fd-formik-tanstack-form-', {
      'package.json': JSON.stringify({ name: 'forms-app', private: true }),
      'src/App.tsx': `
        import { BrowserRouter, Routes, Route } from 'react-router';
        import { Formik, Form, Field, useFormik } from 'formik';
        import * as yup from 'yup';
        import { useForm } from '@tanstack/react-form';
        import * as v from 'valibot';

        const ProfileYupSchema = yup.object({
          email: yup.string().email().required(),
          role: yup.string().oneOf(['admin', 'editor', 'viewer']).default('viewer'),
          age: yup.number().integer().min(18).max(120).required(),
          bio: yup.string().max(160),
        });

        const InviteYupSchema = yup.object().shape({
          inviteEmail: yup.string().email().required(),
          department: yup.string().default('Engineering'),
        });

        function FormikPage() {
          const inviteFormik = useFormik({
            initialValues: { inviteEmail: '', department: 'Engineering' },
            validationSchema: InviteYupSchema,
            onSubmit: () => undefined,
          });

          return (
            <div>
              <Formik
                initialValues={{ email: '', role: 'viewer', age: 25, bio: '' }}
                validationSchema={ProfileYupSchema}
                onSubmit={() => undefined}
              >
                <Form aria-label="Save member profile">
                  <Field name="email" type="email" />
                  <Field name="role" as="select">
                    <option value="admin">Admin</option>
                    <option value="editor">Editor</option>
                    <option value="viewer">Viewer</option>
                  </Field>
                  <Field name="age" type="number" />
                  <Field name="bio" as="textarea" />
                  <button type="submit">Save profile</button>
                </Form>
              </Formik>

              <form onSubmit={inviteFormik.handleSubmit}>
                <input name="inviteEmail" type="email" value={inviteFormik.values.inviteEmail} onChange={inviteFormik.handleChange} />
                <input name="department" value={inviteFormik.values.department} onChange={inviteFormik.handleChange} />
                <button type="submit">Send invite</button>
              </form>
            </div>
          );
        }

        const ProjectSchema = v.object({
          slug: v.pipe(v.string(), v.minLength(3), v.maxLength(30)),
          visibility: v.optional(v.picklist(['private', 'public']), 'private'),
        });

        function TanStackFormPage() {
          const form = useForm({
            defaultValues: { slug: '', visibility: 'private', seats: 5 },
            validators: {
              onSubmit: ProjectSchema,
            },
            onSubmit: async () => undefined,
          });

          return (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void form.handleSubmit();
              }}
            >
              <form.Field name="slug">
                {(field) => <input name={field.name} value={field.state.value} onChange={(e) => field.handleChange(e.target.value)} />}
              </form.Field>
              <form.Field name="visibility">
                {(field) => (
                  <select name={field.name} value={field.state.value} onChange={(e) => field.handleChange(e.target.value)}>
                    <option value="private">Private</option>
                    <option value="public">Public</option>
                  </select>
                )}
              </form.Field>
              <form.Field
                name="seats"
                validators={{ onChange: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(500)) }}
              >
                {(field) => <input name={field.name} type="number" value={field.state.value} onChange={(e) => field.handleChange(Number(e.target.value))} />}
              </form.Field>
              <button type="submit">Create workspace</button>
            </form>
          );
        }

        export function App() {
          return (
            <BrowserRouter>
              <Routes>
                <Route path="/formik" element={<FormikPage />} />
                <Route path="/tanstack-form" element={<TanStackFormPage />} />
              </Routes>
            </BrowserRouter>
          );
        }
      `,
    });
    dirs.push(dir);

    const analysis = await analyzeProject(dir.replaceAll('\\', '/'), { failOnUncovered: true });
    expect(analysis.coverage.uncovered).toEqual([]);

    const saveProfile = analysis.manifest.actions.find((a) => a.name === 'save_profile');
    expect(saveProfile).toBeDefined();
    expect(saveProfile?.inputSchema.properties?.email).toMatchObject({ type: 'string', format: 'email' });
    expect(saveProfile?.inputSchema.properties?.role).toMatchObject({
      type: 'string',
      enum: ['admin', 'editor', 'viewer'],
      default: 'viewer',
    });
    expect(saveProfile?.inputSchema.properties?.age).toMatchObject({
      type: 'integer',
      minimum: 18,
      maximum: 120,
      default: 25,
    });
    expect(saveProfile?.inputSchema.properties?.bio).toMatchObject({ type: 'string', maxLength: 160 });
    // Yup fields without .required() (bio, role) and fields with defaults (age=25) are optional; required email stays required!
    expect(saveProfile?.inputSchema.required).toEqual(['email']);

    const sendInvite = analysis.manifest.actions.find((a) => a.name === 'send_invite');
    expect(sendInvite).toBeDefined();
    expect(sendInvite?.inputSchema.properties?.inviteEmail).toMatchObject({ type: 'string', format: 'email' });
    expect(sendInvite?.inputSchema.properties?.department).toMatchObject({
      type: 'string',
      default: 'Engineering',
    });
    expect(sendInvite?.inputSchema.required).toEqual(['inviteEmail']);

    const createWorkspace = analysis.manifest.actions.find((a) => a.name === 'create_workspace');
    expect(createWorkspace).toBeDefined();
    expect(createWorkspace?.inputSchema.properties?.slug).toMatchObject({
      type: 'string',
      minLength: 3,
      maxLength: 30,
    });
    expect(createWorkspace?.inputSchema.properties?.visibility).toMatchObject({
      type: 'string',
      enum: ['private', 'public'],
      default: 'private',
    });
    expect(createWorkspace?.inputSchema.properties?.seats).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 500,
      default: 5,
    });
    expect(createWorkspace?.inputSchema.required).toEqual(['slug']);
  });

  it('compiles Standard Schema v1 (~standard), Valibot, and ArkType resolvers in React Hook Form', async () => {
    const dir = await makeFixture('fd-standard-schemas-', {
      'package.json': JSON.stringify({ name: 'schemas-app', private: true }),
      'src/schemas.ts': `
        import * as v from 'valibot';
        import { type } from 'arktype';

        export const ValibotOrderSchema = v.object({
          customerEmail: v.pipe(v.string(), v.email(), v.description('Billing recipient')),
          plan: v.picklist(['starter', 'growth', 'enterprise']),
          quantity: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)),
          coupon: v.optional(v.string()),
          autoRenew: v.optional(v.boolean(), true),
        });

        export const ArkTeamSchema = type({
          teamEmail: 'string.email',
          handle: '3 <= string <= 24',
          'role?': "'owner' | 'admin' | 'member'",
          region: 'string = "IL"',
          seats: 'number.integer >= 1',
          tags: 'string[]',
        });
      `,
      'src/App.tsx': `
        import { BrowserRouter, Routes, Route } from 'react-router';
        import { useForm } from 'react-hook-form';
        import { valibotResolver } from '@hookform/resolvers/valibot';
        import { arktypeResolver } from '@hookform/resolvers/arktype';
        import { ValibotOrderSchema, ArkTeamSchema } from './schemas';

        function ValibotCheckout() {
          const { register, handleSubmit } = useForm({
            resolver: valibotResolver(ValibotOrderSchema),
          });
          return (
            <form onSubmit={handleSubmit(() => undefined)}>
              <input {...register('customerEmail')} />
              <select {...register('plan')}>
                <option value="starter">Starter</option>
                <option value="growth">Growth</option>
                <option value="enterprise">Enterprise</option>
              </select>
              <input type="number" {...register('quantity')} />
              <input {...register('coupon')} />
              <input type="checkbox" {...register('autoRenew')} />
              <button type="submit">Submit order</button>
            </form>
          );
        }

        function ArkTypeTeamForm() {
          const { register, handleSubmit } = useForm({
            resolver: arktypeResolver(ArkTeamSchema),
          });
          return (
            <form onSubmit={handleSubmit(() => undefined)}>
              <input {...register('teamEmail')} />
              <input {...register('handle')} />
              <input {...register('region')} />
              <input type="number" {...register('seats')} />
              <button type="submit">Provision team</button>
            </form>
          );
        }

        export function App() {
          return (
            <BrowserRouter>
              <Routes>
                <Route path="/valibot" element={<ValibotCheckout />} />
                <Route path="/arktype" element={<ArkTypeTeamForm />} />
              </Routes>
            </BrowserRouter>
          );
        }
      `,
    });
    dirs.push(dir);

    const analysis = await analyzeProject(dir.replaceAll('\\', '/'), { failOnUncovered: true });
    expect(analysis.coverage.uncovered).toEqual([]);

    const submitOrder = analysis.manifest.actions.find((a) => a.name === 'submit_order');
    expect(submitOrder).toBeDefined();
    expect(submitOrder?.inputSchema.properties?.customerEmail).toMatchObject({
      type: 'string',
      format: 'email',
      description: 'Billing recipient',
    });
    expect(submitOrder?.inputSchema.properties?.plan).toMatchObject({
      type: 'string',
      enum: ['starter', 'growth', 'enterprise'],
    });
    expect(submitOrder?.inputSchema.properties?.quantity).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 100,
    });
    expect(submitOrder?.inputSchema.properties?.autoRenew).toMatchObject({
      type: 'boolean',
      default: true,
    });
    expect(submitOrder?.inputSchema.required).toEqual(['customerEmail', 'plan', 'quantity']);

    const provisionTeam = analysis.manifest.actions.find((a) => a.name === 'provision_team');
    expect(provisionTeam).toBeDefined();
    expect(provisionTeam?.inputSchema.properties?.teamEmail).toMatchObject({
      type: 'string',
      format: 'email',
    });
    expect(provisionTeam?.inputSchema.properties?.handle).toMatchObject({
      type: 'string',
      minLength: 3,
      maxLength: 24,
    });
    expect(provisionTeam?.inputSchema.properties?.role).toMatchObject({
      type: 'string',
      enum: ['owner', 'admin', 'member'],
    });
    expect(provisionTeam?.inputSchema.properties?.region).toMatchObject({
      type: 'string',
      default: 'IL',
    });
    expect(provisionTeam?.inputSchema.properties?.seats).toMatchObject({
      type: 'integer',
      minimum: 1,
    });
    expect(provisionTeam?.inputSchema.properties?.tags).toMatchObject({
      type: 'array',
      items: { type: 'string' },
    });
    expect(provisionTeam?.inputSchema.required).toEqual(['teamEmail', 'handle', 'seats', 'tags']);

    // Verify Standard JSON Schema v1 (~standard.jsonSchema.input) build-time evaluator path
    const stdDir = await makeFixture('fd-std-eval-', {
      'schema.ts': `
        export const CustomStandardSchema = {
          '~standard': {
            version: 1,
            vendor: 'custom-std',
            jsonSchema: {
              input: ({ target }: { target: string }) => ({
                $schema: target,
                type: 'object',
                properties: {
                  token: { type: 'string', minLength: 10 },
                  dryRun: { type: 'boolean', default: false },
                },
                required: ['token'],
                additionalProperties: false,
              }),
            },
          },
        };
      `,
    });
    dirs.push(stdDir);
    const stdEval = await evaluateZodSchema(
      stdDir.replaceAll('\\', '/'),
      join(stdDir, 'schema.ts').replaceAll('\\', '/'),
      'CustomStandardSchema',
    );
    expect(stdEval).toMatchObject({
      type: 'object',
      properties: {
        token: { type: 'string', minLength: 10 },
        dryRun: { type: 'boolean', default: false },
      },
      required: ['token'],
    });
  });

  it('extracts Radix UI / shadcn, Headless UI, and MUI controls with 0 uncovered misses and injects data-fd-id onto triggers', async () => {
    const dir = await makeFixture('fd-ui-kits-', {
      'package.json': JSON.stringify({ name: 'ui-kits-app', private: true }),
      'src/components/ui/select.tsx': `
        import * as SelectPrimitive from '@radix-ui/react-select';
        export const Select = SelectPrimitive.Root;
        export const SelectValue = SelectPrimitive.Value;
        export function SelectTrigger(props: React.ComponentProps<typeof SelectPrimitive.Trigger>) {
          return <SelectPrimitive.Trigger {...props} />;
        }
        export function SelectContent(props: React.ComponentProps<typeof SelectPrimitive.Content>) {
          return <SelectPrimitive.Content {...props} />;
        }
        export function SelectItem(props: React.ComponentProps<typeof SelectPrimitive.Item>) {
          return <SelectPrimitive.Item {...props} />;
        }
      `,
      'src/components/ui/switch.tsx': `
        import * as SwitchPrimitive from '@radix-ui/react-switch';
        export function Switch(props: React.ComponentProps<typeof SwitchPrimitive.Root>) {
          return <SwitchPrimitive.Root {...props} />;
        }
      `,
      'src/components/ui/tabs.tsx': `
        import * as TabsPrimitive from '@radix-ui/react-tabs';
        export const Tabs = TabsPrimitive.Root;
        export const TabsList = TabsPrimitive.List;
        export const TabsTrigger = TabsPrimitive.Trigger;
        export const TabsContent = TabsPrimitive.Content;
      `,
      'src/components/ui/dropdown-menu.tsx': `
        import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu';
        export const DropdownMenu = DropdownMenuPrimitive.Root;
        export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;
        export const DropdownMenuContent = DropdownMenuPrimitive.Content;
        export const DropdownMenuItem = DropdownMenuPrimitive.Item;
      `,
      'src/App.tsx': `
        import { useState } from 'react';
        import { BrowserRouter, Routes, Route } from 'react-router';
        import { Listbox, ListboxButton, ListboxOptions, ListboxOption } from '@headlessui/react';
        import { Slider, RadioGroup, FormControlLabel, Radio } from '@mui/material';
        import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from './components/ui/select';
        import { Switch } from './components/ui/switch';
        import { Tabs, TabsList, TabsTrigger, TabsContent } from './components/ui/tabs';
        import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from './components/ui/dropdown-menu';

        function SettingsView() {
          const [theme, setTheme] = useState('dark');
          const [alerts, setAlerts] = useState(true);
          const [tab, setTab] = useState('general');
          const [region, setRegion] = useState('eu-west');
          const [volume, setVolume] = useState(50);
          const [cycle, setCycle] = useState('annual');

          return (
            <main>
              <Select value={theme} onValueChange={setTheme}>
                <SelectTrigger aria-label="Theme">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="light">Light</SelectItem>
                  <SelectItem value="dark">Dark</SelectItem>
                  <SelectItem value="system">System</SelectItem>
                </SelectContent>
              </Select>

              <Switch aria-label="Email alerts" checked={alerts} onCheckedChange={setAlerts} />

              <Tabs value={tab} onValueChange={setTab}>
                <TabsList aria-label="Settings section">
                  <TabsTrigger value="general">General</TabsTrigger>
                  <TabsTrigger value="security">Security</TabsTrigger>
                  <TabsTrigger value="billing">Billing</TabsTrigger>
                </TabsList>
                <TabsContent value="general">General panel</TabsContent>
              </Tabs>

              <DropdownMenu>
                <DropdownMenuTrigger aria-label="Workspace actions">Actions</DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuItem onSelect={() => undefined}>Export audit log</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              <Listbox value={region} onChange={setRegion}>
                <ListboxButton aria-label="Region">{region}</ListboxButton>
                <ListboxOptions>
                  <ListboxOption value="us-east">US East</ListboxOption>
                  <ListboxOption value="eu-west">EU West</ListboxOption>
                </ListboxOptions>
              </Listbox>

              <Slider aria-label="Alert threshold" min={0} max={100} value={volume} onChange={(_, v) => setVolume(v as number)} />

              <RadioGroup aria-label="Billing cycle" value={cycle} onChange={(e) => setCycle(e.target.value)}>
                <FormControlLabel value="monthly" control={<Radio />} label="Monthly" />
                <FormControlLabel value="annual" control={<Radio />} label="Annual" />
              </RadioGroup>
            </main>
          );
        }

        export function App() {
          return (
            <BrowserRouter>
              <Routes>
                <Route path="/settings" element={<SettingsView />} />
              </Routes>
            </BrowserRouter>
          );
        }
      `,
    });
    dirs.push(dir);

    const root = dir.replaceAll('\\', '/');
    const analysis = await analyzeProject(root, { failOnUncovered: true });
    expect(analysis.coverage.uncovered).toEqual([]);

    const names = analysis.manifest.actions.map((a) => a.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'set_theme',
        'toggle_email_alerts',
        'set_settings_section',
        'open_workspace_actions',
        'export_audit_log',
        'set_region',
        'set_alert_threshold',
        'set_billing_cycle',
      ]),
    );

    const setTheme = analysis.manifest.actions.find((a) => a.name === 'set_theme');
    expect(setTheme?.inputSchema.properties?.value).toMatchObject({
      type: 'string',
      enum: ['light', 'dark', 'system'],
    });

    const setSection = analysis.manifest.actions.find((a) => a.name === 'set_settings_section');
    expect(setSection?.inputSchema.properties?.value).toMatchObject({
      type: 'string',
      enum: ['general', 'security', 'billing'],
    });

    const setRegion = analysis.manifest.actions.find((a) => a.name === 'set_region');
    expect(setRegion?.inputSchema.properties?.value).toMatchObject({
      type: 'string',
      enum: ['us-east', 'eu-west'],
    });

    const setThreshold = analysis.manifest.actions.find((a) => a.name === 'set_alert_threshold');
    expect(setThreshold?.inputSchema.properties?.value).toMatchObject({
      type: 'number',
      minimum: 0,
      maximum: 100,
    });

    // Verify applyInjections places data-fd-id onto <SelectTrigger>, <TabsList>, <ListboxButton> (not the Fragment-like Root)
    const appPath = `${root}/src/App.tsx`;
    const appSource = analysis.project.modules.get(appPath)!.code;
    const injected = applyInjections(appSource, appPath, analysis.injections);
    expect(injected?.code).toContain(`<SelectTrigger data-fd-id="${setTheme!.bindingId}"`);
    expect(injected?.code).toContain(`<TabsList data-fd-id="${setSection!.bindingId}"`);
    expect(injected?.code).toContain(`<ListboxButton data-fd-id="${setRegion!.bindingId}"`);
  });

  const analyzeFixture = async (prefix: string, files: Record<string, string>) => {
    const dir = await makeFixture(prefix, { 'package.json': JSON.stringify({ name: 'fixture', private: true }), ...files });
    dirs.push(dir);
    return analyzeProject(dir.replaceAll('\\', '/'), { failOnUncovered: true });
  };
  const page = (name: string) => `export default function ${name}() { return <h1>${name}</h1>; }`;

  it('reads TanStack file names the way the router does: groups, un-nested segments and index pages', async () => {
    const route = (id: string, name: string, body = `<h1>${name}</h1>`) =>
      `import { createFileRoute, Link } from '@tanstack/react-router';
       export const Route = createFileRoute('${id}')({ component: ${name} });
       function ${name}() { return ${body}; }`;
    const { manifest } = await analyzeFixture('fd-tsr-names-', {
      'src/routes/(shop)/orders.index.tsx': route('/(shop)/orders/', 'Orders', '<button onClick={() => location.reload()}>Reload orders</button>'),
      'src/routes/(shop)/orders.$id.tsx': route('/(shop)/orders/$id', 'Order'),
      'src/routes/(shop)/orders_.$id.print.tsx': route('/(shop)/orders_/$id/print', 'Print'),
    });
    expect(manifest.routes.map((r) => r.path).sort()).toEqual(['/orders', '/orders/:id', '/orders/:id/print']);
    // The index page is not a layout: its button is not on the other pages.
    expect(manifest.actions.find((a) => a.name === 'reload_orders')?.routeId).toBe('route:/orders');
  });

  it('chains Remix flat-file layouts and skips un-nested and pathless segments', async () => {
    const layout = (name: string) =>
      `import { Outlet } from '@remix-run/react';
       export default function ${name}() { return <div><button onClick={() => window.print()}>Print ${name}</button><Outlet /></div>; }`;
    const { manifest } = await analyzeFixture('fd-remix-layouts-', {
      'app/root.tsx': `import { Outlet } from '@remix-run/react'; export default function App() { return <Outlet />; }`,
      'app/routes/_shop.tsx': layout('Shop'),
      'app/routes/_shop.orders.tsx': layout('Orders'),
      'app/routes/_shop.orders._index.tsx': page('OrderList'),
      'app/routes/_shop.orders.$id.tsx': page('OrderDetail'),
      'app/routes/_shop.orders_.export.tsx': page('OrderExport'),
      'app/routes/about.tsx': page('About'),
    });
    expect(manifest.routes.map((r) => r.path).sort()).toEqual(['/about', '/orders', '/orders/:id', '/orders/export']);
    expect(manifest.actions.map((a) => a.name)).toEqual(expect.arrayContaining(['print_shop', 'print_orders']));
  });

  it('leaves hidden fields out of a route action form and reads a named Valibot parse', async () => {
    const { manifest } = await analyzeFixture('fd-remix-hidden-', {
      'app/routes.ts': `import { route } from '@react-router/dev/routes'; export default [route('products/:sku', 'routes/product.tsx')];`,
      'app/root.tsx': `import { Outlet } from 'react-router'; export default function App() { return <Outlet />; }`,
      'app/routes/product.tsx': `
        import { Form } from 'react-router';
        import { object, parse, string, minLength, pipe } from 'valibot';
        const schema = object({ sku: string(), note: pipe(string(), minLength(3)) });
        export async function action({ request }) { return parse(schema, Object.fromEntries(await request.formData())); }
        export default function Product({ params }) {
          return (
            <Form method="post">
              <input type="hidden" name="sku" value={params.sku} />
              <label>Note <input name="note" /></label>
              <button type="submit">Add note</button>
            </Form>
          );
        }`,
    });
    expect(manifest.actions.find((a) => a.name === 'add_note')?.inputSchema).toMatchObject({
      properties: { note: { type: 'string', minLength: 3 } },
      required: ['note'],
    });
    expect(manifest.actions.find((a) => a.name === 'add_note')?.inputSchema.properties).not.toHaveProperty('sku');
  });

  it('gives form-library fields one tool, names forms after a kit submit button, and guards only the last step of a dialog', async () => {
    const { manifest } = await analyzeFixture('fd-kit-forms-', {
      'src/App.tsx': `
        import { useState } from 'react';
        import { Button, Slider } from '@mui/material';
        import * as AlertDialog from '@radix-ui/react-alert-dialog';
        import { useForm } from '@tanstack/react-form';
        import { BrowserRouter, Route, Routes } from 'react-router';
        function Home() {
          const [gone, setGone] = useState(false);
          const form = useForm({ defaultValues: { seats: 1 }, onSubmit: ({ value }) => console.log(value) });
          return (
            <main>
              <form onSubmit={(e) => { e.preventDefault(); form.handleSubmit(); }}>
                <form.Field name="seats">
                  {(field) => <Slider aria-label="Seats" value={field.state.value} onChange={(_, v) => field.handleChange(v)} />}
                </form.Field>
                <Button type="submit">Calculate quote</Button>
              </form>
              <AlertDialog.Root>
                <AlertDialog.Trigger>Delete account</AlertDialog.Trigger>
                <AlertDialog.Content>
                  <AlertDialog.Action onClick={() => setGone(true)}>Delete forever</AlertDialog.Action>
                </AlertDialog.Content>
              </AlertDialog.Root>
              {gone && <p>Gone</p>}
            </main>
          );
        }
        export function App() { return <BrowserRouter><Routes><Route path="/" element={<Home />} /></Routes></BrowserRouter>; }`,
    });
    expect(Object.fromEntries(manifest.actions.map((a) => [a.name, a.guardrails.confirm]))).toEqual({
      calculate_quote: false,
      open_delete_account: false,
      delete_forever: true,
    });
  });
});
