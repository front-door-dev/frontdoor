import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateAiCatalog, validateManifest } from '@front-door/core';
import {
  analyzeProject,
  applyInjections,
  extractNextAppRoutes,
  isClientModule,
  PACKAGE_NAME,
  Project,
} from '../src/index';

describe('@front-door/compiler core and Next.js App Router PoC', () => {
  it('exports the framework-neutral compiler package identity', () => {
    expect(PACKAGE_NAME).toBe('@front-door/compiler');
  });

  it('extracts Next.js App Router routes, next/link navigate tools, client actions, keyed lists, and server-action forms', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fd-next-poc-'));
    try {
      await mkdir(join(dir, 'app', '(shop)', 'orders', '[id]'), { recursive: true });
      await mkdir(join(dir, 'app', '@modal'), { recursive: true });
      await mkdir(join(dir, 'components'), { recursive: true });

      await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'mini-next-poc', private: true }));

      await writeFile(
        join(dir, 'app/layout.tsx'),
        `import Link from 'next/link';
         export default function RootLayout({ children }: { children: React.ReactNode }) {
           return (
             <html>
               <body>
                 <nav>
                   <Link href="/">Home</Link>
                   <Link href="/orders">Orders</Link>
                 </nav>
                 {children}
               </body>
             </html>
           );
         }`,
      );

      await writeFile(
        join(dir, 'components/CreateOrderForm.tsx'),
        `'use client';
         export function CreateOrderForm({ createOrder }: { createOrder: (fd: FormData) => Promise<void> }) {
           return (
             <form action={createOrder}>
               <label htmlFor="customer">Customer email</label>
               <input id="customer" name="customerEmail" type="email" required />
               <label htmlFor="plan">Plan</label>
               <select id="plan" name="plan" required>
                 <option value="starter">Starter</option>
                 <option value="pro">Pro</option>
               </select>
               <button type="submit">Create order</button>
             </form>
           );
         }`,
      );

      await writeFile(
        join(dir, 'components/OrderList.tsx'),
        `'use client';
         const ORDERS = [
           { id: 'ord-101', title: 'Pro annual' },
           { id: 'ord-102', title: 'Starter monthly' },
         ];
         export function OrderList({ onRefund }: { onRefund: (id: string) => void }) {
           return (
             <ul>
               {ORDERS.map((order) => (
                 <li key={order.id}>
                   <span>{order.title}</span>
                   <button type="button" onClick={() => onRefund(order.id)}>Refund order</button>
                 </li>
               ))}
             </ul>
           );
         }`,
      );

      await writeFile(
        join(dir, 'app/page.tsx'),
        `import { CreateOrderForm } from '../components/CreateOrderForm';
         export const metadata = { title: 'Dashboard', description: 'Create and track customer orders.' };
         async function createOrder(_fd: FormData) { 'use server'; }
         export default function DashboardPage() {
           return <main><CreateOrderForm createOrder={createOrder} /></main>;
         }`,
      );

      await writeFile(
        join(dir, 'app/(shop)/orders/page.tsx'),
        `import { OrderList } from '../../../components/OrderList';
         export const metadata = { title: 'Orders' };
         export default function OrdersPage() {
           return <OrderList onRefund={() => undefined} />;
         }`,
      );

      await writeFile(
        join(dir, 'app/(shop)/orders/[id]/page.tsx'),
        `export default function OrderDetailPage() {
           return <article>Order detail</article>;
         }`,
      );

      // Parallel route slot should not create a `/@modal` URL route
      await writeFile(
        join(dir, 'app/@modal/page.tsx'),
        `export default function ModalSlot() { return null; }`,
      );

      const root = dir.replaceAll('\\', '/');
      const analysis = await analyzeProject(root, {
        app: { name: 'MiniNextPoC', framework: 'next' },
        srcDirs: ['app', 'components'],
        failOnUncovered: true,
      });

      expect(validateManifest(analysis.manifest).errors).toEqual([]);
      expect(analysis.coverage.uncovered).toEqual([]);

      // Verify `'use client'` detection helper
      const formMod = analysis.project.modules.get(`${root}/components/CreateOrderForm.tsx`)!;
      const pageMod = analysis.project.modules.get(`${root}/app/page.tsx`)!;
      expect(isClientModule(formMod)).toBe(true);
      expect(isClientModule(pageMod)).toBe(false);

      // Verify App Router routes (`/` + `/orders` + `/orders/:id`, ignoring `(shop)` group and `@modal` slot)
      const nextRoutes = extractNextAppRoutes(analysis.project as Project);
      expect(nextRoutes.map((r) => ({ path: r.route.path, params: r.route.params, title: r.route.title }))).toEqual([
        { path: '/', params: [], title: 'Dashboard' },
        { path: '/orders', params: [], title: 'Orders' },
        { path: '/orders/:id', params: ['id'], title: 'Order Detail' },
      ]);

      const byName = Object.fromEntries(analysis.manifest.actions.map((a) => [a.name, a]));
      expect(Object.keys(byName).sort()).toEqual(['create_order', 'go_to_home', 'go_to_orders', 'refund_order']);

      // Layout `next/link` -> navigate tools available globally (`routeId: undefined`)
      expect(byName.go_to_orders).toMatchObject({
        kind: 'navigate',
        target: '/orders',
        guardrails: { confirm: false },
      });
      expect(byName.go_to_orders!.routeId).toBeUndefined();

      // Server-action `<form action={createOrder}>` -> typed submit tool scoped to `route:/`
      expect(byName.create_order).toMatchObject({
        kind: 'submit',
        routeId: 'route:/',
        inputSchema: {
          type: 'object',
          properties: {
            customerEmail: { type: 'string', format: 'email' },
            plan: { type: 'string', enum: ['starter', 'pro'] },
          },
          required: ['customerEmail', 'plan'],
        },
      });

      // Keyed list inside `'use client'` component -> click tool scoped to `route:/orders` with auto-confirm on `refund`
      expect(byName.refund_order).toMatchObject({
        kind: 'click',
        routeId: 'route:/orders',
        guardrails: { confirm: true },
        inputSchema: {
          properties: { key: { type: 'string', enum: ['ord-101', 'ord-102'] } },
          required: ['key'],
        },
      });

      // `applyInjections` injects `data-fd-id` and `data-fd-key` cleanly for Webpack/Turbopack loaders
      const listFile = `${root}/components/OrderList.tsx`;
      const transformed = applyInjections(analysis.project.modules.get(listFile)!.code, listFile, analysis.injections);
      expect(transformed).not.toBeNull();
      expect(transformed!.code).toContain(`data-fd-id="${byName.refund_order!.bindingId}"`);
      expect(transformed!.code).toContain('data-fd-key={String(order.id)}');

      const catalog = generateAiCatalog(analysis.manifest, { origin: 'https://orders.example.com' });
      expect(catalog.entries[0]?.capabilities).toHaveLength(4);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
