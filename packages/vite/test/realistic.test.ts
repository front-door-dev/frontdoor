import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { validateManifest } from '@front-door/core';
import { Project } from '../src/ast/project';
import { collectSourceFiles } from '../src/files';
import { extractActions } from '../src/extract/actions';
import { analyzeProject } from '../src/analyze';

/**
 * A fixture written the way product teams write apps: a component kit (<Button>,
 * <Checkbox>), routes wrapped in helpers and auth guards, a schema factory,
 * filter controls driven by onChange, and list cards with dynamic text.
 */
const REALISTIC = fileURLToPath(new URL('./fixtures/realistic', import.meta.url)).replaceAll('\\', '/');

async function actionsByName() {
  const p = new Project(REALISTIC);
  await p.load(await collectSourceFiles(REALISTIC, {}));
  const r = await extractActions(p);
  return { r, a: Object.fromEntries(r.actions.map((x) => [x.action.name, x.action])) };
}

describe('realistic app', () => {
  it('emits a valid manifest even when a form schema is built by a factory', async () => {
    const { manifest, diagnostics } = await analyzeProject(REALISTIC, { app: { name: 'Realistic' } });
    expect(validateManifest(manifest).errors).toEqual([]);
    expect(diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    const travelers = manifest.actions.find((x) => x.name === 'continue_to_seats');
    expect(travelers?.inputSchema).toMatchObject({ type: 'object', properties: { email: { type: 'string' }, travelers: { type: 'array' } } });
  });

  it('sees clicks through component-kit wrappers that forward props', async () => {
    const { a, r } = await actionsByName();
    expect(a.search_flights).toMatchObject({ kind: 'submit', routeId: 'route:/', inputSchema: { required: expect.arrayContaining(['from', 'to', 'depart']) } });
    expect(a.reset_all).toMatchObject({ kind: 'click', routeId: 'route:/', component: 'SearchPage' });
    expect(a.select).toMatchObject({ kind: 'click', routeId: 'route:/', inputSchema: { required: ['key'] } });
    expect(a.sign_out).toMatchObject({ kind: 'click', routeId: 'route:/trips' });
    // the binding id is injected on the component usage; the kit spreads it onto the DOM button
    const sel = r.injections.filter((i) => i.file.endsWith('SearchPage.tsx')).map((i) => i.attr);
    expect(sel).toContain(`data-fd-id="${a.select!.bindingId}"`);
    // the kit's own <button {...props}> is not an action by itself
    expect(Object.values(a).some((x) => x.component === 'Button')).toBe(false);
  });

  it('turns onChange controls into typed input tools', async () => {
    const { a } = await actionsByName();
    expect(a.choose_stops).toMatchObject({ kind: 'input', inputSchema: { properties: { key: { enum: ['any', '0', '1'] } }, required: ['key'] } });
    expect(a.toggle_airline).toMatchObject({
      kind: 'input',
      inputSchema: { properties: { checked: { type: 'boolean' }, key: { enum: ['LY', 'UA'] } }, required: ['checked', 'key'] },
    });
    expect(a.toggle_airline!.inputSchema.properties!.key!.description).toMatch(/Key of the list item/);
    expect(a.set_maximum_price).toMatchObject({ kind: 'input', inputSchema: { properties: { value: { type: 'number', minimum: 0, maximum: 2000 } }, required: ['value'] } });
    expect(a.set_sort_by).toMatchObject({ kind: 'input', inputSchema: { properties: { value: { type: 'string', enum: ['best', 'cheapest'] } } } });
    // the typeahead input belongs to the form; it is filled through search_flights
    expect(Object.keys(a).filter((n) => /from|to$/.test(n) && n !== 'search_flights')).toEqual([]);
  });

  it('attributes actions to routes through wrappers like page(<X/>) and <RequireAuth>', async () => {
    const { a } = await actionsByName();
    expect(a.continue_to_seats).toMatchObject({ routeId: 'route:/checkout/:offerId' });
    expect(a.pay).toMatchObject({ routeId: 'route:/checkout/:offerId' });
    expect(a.cancel_trip).toMatchObject({ routeId: 'route:/trips' });
  });

  it('names tools from what users read', async () => {
    const { a } = await actionsByName();
    // template aria-labels keyed by the prop they depend on
    expect(a.decrease).toMatchObject({ inputSchema: { properties: { key: { enum: ['adults'] } } } });
    expect(a.increase).toBeDefined();
    // the idle state of a toggle, not the expanded one
    expect(a.flight_details).toBeDefined();
    expect(a.hide_details).toBeUndefined();
    // list cards whose text is all data are named after the list
    expect(a.select_deal).toMatchObject({ inputSchema: { properties: { key: { enum: ['ATH', 'LIS'] } } } });
    expect(a.from).toBeUndefined();
  });

  it('guards risky actions by default, with an explicit opt-out', async () => {
    const { a } = await actionsByName();
    expect(a.pay!.guardrails.confirm).toBe(true);
    expect(a.cancel_trip!.guardrails.confirm).toBe(true);
    expect(a.delete_draft!.guardrails.confirm).toBe(false);
    expect(a.sign_out!.guardrails.confirm).toBe(false);
    expect(a.search_flights!.guardrails.confirm).toBe(false);
    expect(a.reset_all!.guardrails.confirm).toBe(false);
  });
});

describe('list keys carried into item components', () => {
  it('keys actions inside <Card item={x} /> rendered from items.map', async () => {
    const p = new Project('/app');
    p.addSource(
      '/app/src/Card.tsx',
      `export function Card({ offer, onSelect }: { offer: { id: string }; onSelect: (o: unknown) => void }) {
         return <div><button onClick={() => onSelect(offer)}>Select</button></div>;
       }`,
    );
    p.addSource(
      '/app/src/List.tsx',
      `import { Card } from './Card';
       export function List({ offers, pick }: { offers: { id: string }[]; pick: (o: unknown) => void }) {
         return <ul>{offers.map((o) => <Card key={o.id} offer={o} onSelect={pick} />)}</ul>;
       }`,
    );
    const r = await extractActions(p);
    expect(r.actions[0]!.action.inputSchema.properties!.key!.description).toMatch(/Key of the list item/);
    expect(r.injections.map((i) => i.attr)).toContain('data-fd-key={String(offer.id)}');
    expect(r.injections.find((i) => i.attr === 'data-fd-key={String(offer.id)}')!.file).toBe('/app/src/Card.tsx');
  });
});

describe('payment-field guard', () => {
  it('steps back when the page already guards the money step explicitly', async () => {
    const p = new Project('/app');
    p.addSource(
      '/app/src/routes.tsx',
      `import { createBrowserRouter } from 'react-router';
       import { Checkout } from './Checkout';
       export const router = createBrowserRouter([{ path: '/checkout', element: <Checkout /> }]);`,
    );
    p.addSource(
      '/app/src/Checkout.tsx',
      `import { useForm } from 'react-hook-form';
       import { zodResolver } from '@hookform/resolvers/zod';
       import { z } from 'zod';
       const card = z.object({ cardNumber: z.string(), cvc: z.string() });
       export function Checkout({ confirm }: { confirm: () => void }) {
         const { register, handleSubmit } = useForm({ resolver: zodResolver(card) });
         return <>
           <form onSubmit={handleSubmit(() => undefined)}><input {...register('cardNumber')} /><button>Review booking</button></form>
           <button data-frontdoor-confirm="Pay now?" onClick={confirm}>Confirm</button>
         </>;
       }`,
    );
    const a = Object.fromEntries((await extractActions(p)).actions.map((x) => [x.action.name, x]));
    expect(a.review_booking!.action.guardrails.confirm).toBe(false);
    expect(a.confirm!.action.guardrails).toEqual({ confirm: true, confirmMessage: 'Pay now?' });
  });
});

describe('router links', () => {
  it('turns router links into navigate tools, one per destination', async () => {
    const { a, r } = await actionsByName();
    // the logo and the "Home" NavLink both lead to /: one tool, named after the NavLink
    expect(a.go_to_home).toMatchObject({ kind: 'navigate', target: '/', description: 'Go to "Home" (/).', guardrails: { confirm: false } });
    expect(a.go_to_realistic).toBeUndefined();
    // the header NavLink and the user-menu link both lead to /trips
    expect(a.go_to_my_trips).toMatchObject({ kind: 'navigate', target: '/trips', inputSchema: { properties: {} } });
    expect(a.go_to_my_trips!.routeId).toBeUndefined(); // in the layout: every page
    expect(a.go_to_my_trips_2).toBeUndefined();
    const ids = r.injections.filter((i) => i.file.endsWith('Layout.tsx') && i.attr === `data-fd-id="${a.go_to_my_trips!.bindingId}"`);
    expect(ids).toHaveLength(2);
    // plain in-app anchors count too; external ones don't
    expect(a.go_to_help).toMatchObject({ kind: 'navigate', target: '/help' });
    expect(a.go_to_blog).toBeUndefined();
  });

  it('keys links rendered per list item and resolves their destination to a route', async () => {
    const { a, r } = await actionsByName();
    expect(a.go_to_details).toMatchObject({
      kind: 'navigate',
      routeId: 'route:/trips',
      target: '/trips/:ref',
      inputSchema: { required: ['key'], properties: { key: { enum: ['ABC123'] } } },
    });
    expect(a.go_to_details!.inputSchema.properties!.key).toMatchObject({ description: expect.stringContaining('Key of the list item') });
    // <Card key={t.ref}> doesn't pass props to the DOM, so the key goes on the link itself
    const link = r.injections.find((i) => i.file.endsWith('TripsPage.tsx') && i.attr === `data-fd-id="${a.go_to_details!.bindingId}"`)!;
    expect(r.injections).toContainEqual({ file: link.file, pos: link.pos, attr: 'data-fd-key={String(t.ref)}' });
  });

  it('never asks before navigating, whatever the link says', async () => {
    const p = new Project('/app');
    p.addSource(
      '/app/src/Nav.tsx',
      `import { Link } from 'react-router-dom';
       export function Nav() { return <Link to="/account/delete">Delete account</Link>; }`,
    );
    const a = Object.fromEntries((await extractActions(p)).actions.map((x) => [x.action.name, x]));
    expect(a.go_to_delete_account!.action).toMatchObject({ kind: 'navigate', target: '/account/delete', guardrails: { confirm: false } });
    expect(a.go_to_delete_account!.autoGuard).toBeUndefined();
  });
});
