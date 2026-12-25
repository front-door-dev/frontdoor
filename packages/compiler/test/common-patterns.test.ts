import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { analyzeProject, applyInjections, type AnalysisResult } from '../src/index';

const dirs: string[] = [];
afterAll(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

/** Analyze a small app given as `path → source`. */
async function analyze(files: Record<string, string>): Promise<AnalysisResult & { out: (file: string) => string }> {
  const dir = await mkdtemp(join(tmpdir(), 'fd-patterns-'));
  dirs.push(dir);
  const all: Record<string, string> = {
    'package.json': '{"name":"patterns"}',
    'tsconfig.json': '{"compilerOptions":{"baseUrl":".","paths":{"@/*":["./src/*"]}}}',
    ...files,
  };
  for (const [f, code] of Object.entries(all)) {
    await mkdir(dirname(join(dir, f)), { recursive: true });
    await writeFile(join(dir, f), code);
  }
  const r = await analyzeProject(dir, {});
  return { ...r, out: (file) => applyInjections(all[file]!, join(dir, file), r.injections)?.code ?? all[file]! };
}

const tool = (r: AnalysisResult, name: string) => {
  const hit = r.manifest.actions.find((a) => a.name === name);
  if (!hit) throw new Error(`no tool ${name}; have: ${r.manifest.actions.map((a) => a.name).join(', ')}`);
  return hit;
};
const names = (r: AnalysisResult) => r.manifest.actions.map((a) => a.name).sort();

const PATHS = `
  const ORDERS = '/shop/orders';
  export const urls = {
    home: { path: '/', href: () => '/' },
    signIn: { path: '/sign-in', href: (next?: string | null) => \`/sign-in\${next ? \`?next=\${encodeURIComponent(next)}\` : ''}\` },
    shop: {
      root: { path: '/shop' },
      overview: { path: '' },
      orders: { path: 'orders', href: () => ORDERS },
      order: { path: 'orders/:orderId', href: (id: string) => \`\${ORDERS}/\${id}\` },
    },
  } as const;`;

describe('routes kept in a shared paths object', () => {
  const app = {
    'src/config/urls.ts': PATHS,
    'src/router.tsx': `
      import { createBrowserRouter } from 'react-router';
      import { urls } from '@/config/urls';
      import { Shell } from './Shell';
      const convert = (m: any) => ({ Component: m.default });
      export const makeRouter = () => createBrowserRouter([
        { path: urls.home.path, lazy: () => import('./pages/home').then(convert) },
        { path: urls.shop.root.path, element: <Shell />, children: [
          { path: urls.shop.orders.path, lazy: () => import('./pages/orders').then(convert) },
          { path: urls.shop.order.path, lazy: () => import('./pages/order').then(convert) },
          { path: urls.shop.overview.path, lazy: () => import('./pages/overview').then(convert) },
        ] },
      ]);`,
    'src/Shell.tsx': `
      import { NavLink, Outlet } from 'react-router';
      import { urls } from '@/config/urls';
      export function Shell() {
        const isAdmin = Math.random() > 1;
        const menu = [{ name: 'Orders', to: urls.shop.orders.href() }, isAdmin && { name: 'Staff', to: '/shop/staff' }].filter(Boolean);
        return <div><nav>{menu.map((item) => <NavLink key={item.name} to={item.to}>{item.name}</NavLink>)}</nav><Outlet /></div>;
      }`,
    'src/pages/home.tsx': `
      import { Link } from 'react-router';
      import { urls } from '@/config/urls';
      const Home = () => <main><Link to={urls.signIn.href()}>Sign in</Link></main>;
      export default Home;`,
    'src/pages/overview.tsx': `const Overview = () => <button onClick={() => refresh()}>Refresh numbers</button>; export default Overview;`,
    'src/pages/order.tsx': `const Order = () => <button onClick={() => print()}>Print order</button>; export default Order;`,
    'src/pages/orders.tsx': `
      import { Link } from 'react-router';
      import { urls } from '@/config/urls';
      const Orders = ({ orders }) => <ul>{orders.map((o) => <li key={o.id}><Link to={urls.shop.order.href(o.id)}>View</Link></li>)}</ul>;
      export default Orders;`,
  };

  it('resolves nested paths, including the empty child path', async () => {
    const r = await analyze(app);
    expect(r.manifest.routes.map((x) => x.path).sort()).toEqual(['/', '/shop', '/shop/orders', '/shop/orders/:orderId']);
    expect(tool(r, 'print_order').routeId).toBe('route:/shop/orders/:orderId');
    expect(tool(r, 'refresh_numbers').routeId).toBe('route:/shop');
  });

  it('follows links built by path helper functions', async () => {
    const r = await analyze(app);
    expect(tool(r, 'go_to_sign_in')).toMatchObject({ kind: 'navigate', target: '/sign-in' });
    expect(tool(r, 'go_to_view')).toMatchObject({ kind: 'navigate', target: '/shop/orders/:orderId' });
    expect(tool(r, 'go_to_view').inputSchema.required).toEqual(['key']);
  });

  it('exposes a menu of links whose targets are only known at run time, keyed by item', async () => {
    const r = await analyze(app);
    const nav = tool(r, 'go_to_menu');
    expect(nav.kind).toBe('navigate');
    expect(nav.target).toBeUndefined();
    expect(nav.description).not.toContain('undefined');
    expect(nav.inputSchema.required).toEqual(['key']);
    expect(r.out('src/Shell.tsx')).toContain('data-fd-key={String(item.name)}');
  });

  it('does not read a local variable as the module constant of the same name', async () => {
    const r = await analyze({
      'src/App.tsx': `
        import { Link } from 'react-router';
        const target = { href: '/wrong' };
        export function App({ load }) {
          const target = load();
          return <Link to={target.href}>Next</Link>;
        }`,
    });
    expect(r.manifest.actions.filter((a) => a.target === '/wrong')).toEqual([]);
  });
});

const BUTTON = `
  import * as React from 'react';
  import { Slot } from '@radix-ui/react-slot';
  export const Button = React.forwardRef<HTMLButtonElement, any>(({ className, asChild = false, icon, children, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return <Comp className={className} ref={ref} {...props}>{icon}<span>{children}</span></Comp>;
  });`;

describe('shadcn-style wrappers', () => {
  it('treats `Comp = asChild ? Slot : "button"` as a button', async () => {
    const r = await analyze({
      'src/ui/button.tsx': BUTTON,
      'src/App.tsx': `
        import { Button } from '@/ui/button';
        export function App() { return <Button onClick={() => archive()}>Archive thread</Button>; }`,
    });
    expect(names(r)).toEqual(['archive_thread']);
    expect(r.out('src/App.tsx')).toMatch(/<Button data-fd-id="fd-\w+" onClick/);
    expect(r.coverage.uncovered).toEqual([]);
  });

  it('understands an `as` prop with a native default', async () => {
    const r = await analyze({
      'src/App.tsx': `
        const Tap = ({ as: Tag = 'button', ...rest }) => <Tag {...rest} />;
        export function App() { return <Tap onClick={() => mute()}>Mute thread</Tap>; }`,
    });
    expect(names(r)).toEqual(['mute_thread']);
  });

  it('follows a styled wrapper around a router link', async () => {
    const r = await analyze({
      'src/ui/link.tsx': `
        import { Link as RouterLink } from 'react-router';
        export const Link = ({ className, children, ...props }) => <RouterLink className={className} {...props}>{children}</RouterLink>;`,
      'src/App.tsx': `
        import { Link } from './ui/link';
        export function App() { return <Link to="/help">Get help</Link>; }`,
    });
    expect(tool(r, 'go_to_get_help')).toMatchObject({ kind: 'navigate', target: '/help' });
    expect(names(r)).toEqual(['go_to_get_help']);
    expect(r.coverage.uncovered).toEqual([]);
  });

  it('exposes menu items built on a Radix primitive', async () => {
    const r = await analyze({
      'src/ui/menu.tsx': `
        import * as React from 'react';
        import * as MenuPrimitive from '@radix-ui/react-dropdown-menu';
        export const MenuItem = React.forwardRef<any, any>(({ className, ...props }, ref) => <MenuPrimitive.Item ref={ref} className={className} {...props} />);`,
      'src/App.tsx': `
        import { MenuItem } from './ui/menu';
        export function App() { return <MenuItem onClick={() => signOut()}>Sign out</MenuItem>; }`,
    });
    expect(names(r)).toEqual(['sign_out']);
  });

  it('leaves a button that only styles its child link to the link', async () => {
    const r = await analyze({
      'src/ui/button.tsx': BUTTON,
      'src/App.tsx': `
        import { Link } from 'react-router';
        import { Button } from '@/ui/button';
        export function App() { return <Button asChild><Link to="/plans">See plans</Link></Button>; }`,
    });
    expect(names(r)).toEqual(['go_to_see_plans']);
    expect(r.coverage.uncovered).toEqual([]);
  });
});

const DIALOG = `
  import * as React from 'react';
  import * as DialogPrimitive from '@radix-ui/react-dialog';
  export const Dialog = DialogPrimitive.Root;
  export const DialogTrigger = DialogPrimitive.Trigger;
  export const DialogContent = React.forwardRef<any, any>(({ children, ...props }, ref) => (
    <DialogPrimitive.Portal><DialogPrimitive.Content ref={ref} {...props}>{children}</DialogPrimitive.Content></DialogPrimitive.Portal>
  ));`;
const CONFIRM = `
  import { Dialog, DialogContent, DialogTrigger } from './dialog';
  export const ConfirmDialog = ({ trigger, action, title }) => (
    <Dialog><DialogTrigger asChild>{trigger}</DialogTrigger><DialogContent><h2>{title}</h2>{action}</DialogContent></Dialog>
  );`;
const REMOVE = `
  import { Button } from '@/ui/button';
  import { ConfirmDialog } from '@/ui/confirm';
  export const RemoveInvoice = ({ id }: { id: string }) => {
    const remove = useRemove();
    return <ConfirmDialog title="Delete invoice?" trigger={<Button>Delete invoice</Button>} action={<Button onClick={() => remove.mutate({ id })}>Delete invoice</Button>} />;
  };`;
const kit = { 'src/ui/button.tsx': BUTTON, 'src/ui/dialog.tsx': DIALOG, 'src/ui/confirm.tsx': CONFIRM };

describe('buttons that open a pop-up', () => {
  it('exposes a button inside a trigger, without asking the user before it opens', async () => {
    const r = await analyze({
      ...kit,
      'src/App.tsx': `
        import { Dialog, DialogTrigger } from '@/ui/dialog';
        import { Button } from '@/ui/button';
        export function App() { return <Dialog><DialogTrigger asChild><Button>Delete account</Button></DialogTrigger></Dialog>; }`,
    });
    expect(tool(r, 'open_delete_account')).toMatchObject({ kind: 'click', guardrails: { confirm: false } });
    expect(names(r)).toEqual(['open_delete_account']);
    expect(r.coverage.uncovered).toEqual([]);
  });

  it('exposes a trigger used directly, from the package or a wrapper', async () => {
    const r = await analyze({
      ...kit,
      'src/App.tsx': `
        import * as Popover from '@radix-ui/react-popover';
        import { DialogTrigger } from '@/ui/dialog';
        export function App() { return <div><DialogTrigger>Edit profile</DialogTrigger><Popover.Trigger>Filters</Popover.Trigger></div>; }`,
    });
    expect(names(r)).toEqual(['open_edit_profile', 'open_filters']);
    expect(r.out('src/App.tsx')).toMatch(/<Popover\.Trigger data-fd-id=/);
  });

  it('still asks the user when the button in a trigger does something itself', async () => {
    const r = await analyze({
      ...kit,
      'src/App.tsx': `
        import { DialogTrigger } from '@/ui/dialog';
        import { Button } from '@/ui/button';
        export function App() { return <DialogTrigger asChild><Button onClick={() => wipe()}>Delete account</Button></DialogTrigger>; }`,
    });
    expect(tool(r, 'delete_account').guardrails.confirm).toBe(true);
  });

  it('ignores hover-only triggers', async () => {
    const r = await analyze({
      'src/App.tsx': `
        import * as Tooltip from '@radix-ui/react-tooltip';
        export function App() { return <Tooltip.Trigger>What is this?</Tooltip.Trigger>; }`,
    });
    expect(names(r)).toEqual([]);
  });

  it('exposes a button passed as a prop to a component that uses it as its trigger', async () => {
    const r = await analyze({ ...kit, 'src/Remove.tsx': REMOVE });
    expect(names(r)).toEqual(['delete_invoice', 'open_delete_invoice']);
    expect(tool(r, 'open_delete_invoice').guardrails.confirm).toBe(false);
    expect(tool(r, 'delete_invoice').guardrails.confirm).toBe(true);
    expect(r.coverage.uncovered).toEqual([]);
  });

  it('keys row actions rendered by a table column callback', async () => {
    const r = await analyze({
      ...kit,
      'src/Remove.tsx': REMOVE,
      'src/App.tsx': `
        import { Link } from 'react-router';
        import { RemoveInvoice } from './Remove';
        import { Table } from './table';
        export function App({ invoices }) {
          return <Table data={invoices} columns={[
            { title: 'View', Cell({ entry: { id } }) { return <Link to={\`/invoices/\${id}\`}>View</Link>; } },
            { title: 'Delete', Cell: ({ entry }) => <RemoveInvoice id={entry.id} /> },
          ]} />;
        }`,
    });
    for (const n of ['go_to_view', 'open_delete_invoice', 'delete_invoice']) expect(tool(r, n).inputSchema.required).toEqual(['key']);
    expect(r.out('src/App.tsx')).toMatch(/<Link (?=[^>]*data-fd-key=\{String\(id\)\})/);
    expect(r.out('src/Remove.tsx').match(/data-fd-key=\{String\(id\)\}/g)).toHaveLength(2);
  });

  it('keys a row menu by the id its content uses, and exposes items that act on select', async () => {
    const r = await analyze({
      ...kit,
      'src/ui/menu.tsx': `
        import { DropdownMenu as Menu } from 'radix-ui';
        export function MenuTrigger({ ...props }) { return <Menu.Trigger data-slot="trigger" {...props} />; }
        export function MenuContent(props) { return <Menu.Portal><Menu.Content {...props} /></Menu.Portal>; }
        export function MenuItem({ className, ...props }) { return <Menu.Item className={className} {...props} />; }`,
      'src/App.tsx': `
        import { MenuContent, MenuItem, MenuTrigger } from './ui/menu';
        import { Button } from '@/ui/button';
        import { Table } from './table';
        export function App({ rows, copy }) {
          return <Table rows={rows} columns={[{ id: 'more', cell: ({ row }) => (
            <div>
              <MenuTrigger asChild><Button>More</Button></MenuTrigger>
              <MenuContent>
                <MenuItem onSelect={() => copy(row.original.id)}>Copy link</MenuItem>
                <MenuItem onSelect={(e) => e.preventDefault()}>Stay open</MenuItem>
              </MenuContent>
            </div>
          ) }]} />;
        }`,
    });
    expect(names(r)).toEqual(['copy_link', 'open_more']);
    expect(tool(r, 'open_more').inputSchema.required).toEqual(['key']);
    expect(r.out('src/App.tsx').match(/data-fd-key=\{String\(row\.original\.id\)\}/g)).toHaveLength(2);
  });

  it('keys a confirm button that is moved out of its list row into a pop-up', async () => {
    const r = await analyze({
      ...kit,
      'src/Remove.tsx': REMOVE,
      'src/App.tsx': `
        import { RemoveInvoice } from './Remove';
        export function App({ invoices }) { return <ul>{invoices.map((v, i) => <li key={v.id || i}><RemoveInvoice id={v.id} /></li>)}</ul>; }`,
    });
    expect(r.out('src/App.tsx')).toContain('data-fd-key={String(v.id || i)}');
    // the pop-up is not inside the <li>, so its button carries the key itself
    expect(r.out('src/Remove.tsx')).toMatch(/action=\{<Button (?=[^>]*data-fd-key=\{String\(id\)\})/);
  });
});

const FORM = `
  import { zodResolver } from '@hookform/resolvers/zod';
  import { useForm } from 'react-hook-form';
  export const Form = ({ onSubmit, children, options, id, schema }) => {
    const form = useForm({ ...options, resolver: zodResolver(schema) });
    return <form onSubmit={form.handleSubmit(onSubmit)} id={id}>{children(form)}</form>;
  };`;
const schemas = `
  import { z } from 'zod';
  export const noteSchema = z.object({ title: z.string().min(1), text: z.string() });
  export const loginSchema = z.object({ email: z.string(), remember: z.boolean() });`;

describe('one form component shared by the whole app', () => {
  const app = {
    'src/ui/button.tsx': BUTTON,
    'src/ui/form.tsx': FORM,
    'src/schemas.ts': schemas,
    'src/EditNote.tsx': `
      import { Button } from '@/ui/button';
      import { Form } from '@/ui/form';
      import { noteSchema } from './schemas';
      export const EditNote = ({ note, save }) => (
        <div>
          <Form id="edit-note" onSubmit={(v) => save(v)} schema={noteSchema} options={{ defaultValues: { title: note.title, text: note.text } }}>
            {({ register }) => <><input {...register('title')} /><textarea {...register('text')} /></>}
          </Form>
          <footer><Button form="edit-note" type="submit">Submit</Button></footer>
        </div>
      );`,
    'src/Login.tsx': `
      import { Form } from './ui/form';
      import { loginSchema } from './schemas';
      import { Button } from '@/ui/button';
      export const Login = ({ login }) => (
        <Form onSubmit={login} schema={loginSchema}>
          {({ register }) => { return <div><input {...register('email')} /><Button type="submit">Log in</Button></div>; }}
        </Form>
      );`,
  };

  it('makes one tool per place the form is used, with that place\'s fields', async () => {
    const r = await analyze(app);
    expect(names(r)).toEqual(['edit_note', 'log_in']);
    expect(tool(r, 'log_in')).toMatchObject({ kind: 'submit', component: 'Login' });
    expect(tool(r, 'log_in').inputSchema).toMatchObject({ required: ['email', 'remember'], properties: { email: { type: 'string' }, remember: { type: 'boolean' } } });
    // edit form: its values are filled in already, so none has to be given
    expect(Object.keys(tool(r, 'edit_note').inputSchema.properties!)).toEqual(['title', 'text']);
    expect(tool(r, 'edit_note').inputSchema.required ?? []).toEqual([]);
    expect(r.coverage.uncovered).toEqual([]);
  });

  it('carries each id through the shared component to its <form>', async () => {
    const r = await analyze(app);
    expect(r.out('src/Login.tsx')).toMatch(/<Form data-fd-id="fd-\w+" onSubmit/);
    const shared = r.out('src/ui/form.tsx');
    expect(shared).toContain('({ "data-fd-id": __fdId, "data-fd-key": __fdKey, onSubmit');
    expect(shared).toContain('<form data-fd-id={__fdId} data-fd-key={__fdKey} onSubmit');
  });

  it('lets an edit form keep the record values it falls back from', async () => {
    const r = await analyze({ ...app, 'src/EditNote.tsx': app['src/EditNote.tsx'].replace('title: note.title, text: note.text', "title: note?.title ?? '', text: ''") });
    const schema = tool(r, 'edit_note').inputSchema;
    expect(schema.required).toEqual(['text']);
    expect(schema.properties!.title!.description).toContain('Leave out to keep');
  });

  it('still asks the user when the submit button names a risky action', async () => {
    const r = await analyze({ ...app, 'src/EditNote.tsx': app['src/EditNote.tsx'].replace('>Submit<', '>Send<') });
    expect(r.manifest.actions.find((a) => a.component === 'EditNote')?.guardrails.confirm).toBe(true);
  });

  it('works when the shared component takes `props` or spreads the rest', async () => {
    const usage = { 'src/schemas.ts': schemas, 'src/Login.tsx': app['src/Login.tsx'], 'src/ui/button.tsx': BUTTON };
    const props = await analyze({
      ...usage,
      'src/ui/form.tsx': `
        import { zodResolver } from '@hookform/resolvers/zod';
        import { useForm } from 'react-hook-form';
        export function Form(props) {
          const { handleSubmit, ...form } = useForm({ resolver: zodResolver(props.schema) });
          return <form onSubmit={handleSubmit(props.onSubmit)}>{props.children(form)}</form>;
        }`,
    });
    expect(names(props)).toEqual(['log_in']);
    expect(props.out('src/ui/form.tsx')).toContain('<form data-fd-id={props["data-fd-id"]} data-fd-key={props["data-fd-key"]} onSubmit');
    const rest = await analyze({ ...usage, 'src/ui/form.tsx': FORM.replace('id, schema }', 'schema, ...rest }').replace('id={id}', '{...rest}') });
    expect(names(rest)).toEqual(['log_in']);
    expect(rest.out('src/ui/form.tsx')).not.toContain('__fdId');
  });
});
