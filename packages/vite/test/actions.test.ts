import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { Project } from '../src/ast/project';
import { collectSourceFiles } from '../src/files';
import { extractActions } from '../src/extract/actions';
import { MINI } from './helpers';

const SAMPLE = fileURLToPath(new URL('../../../apps/sample-flights', import.meta.url)).replaceAll('\\', '/');

async function load(root: string) {
  const p = new Project(root);
  await p.load(await collectSourceFiles(root, {}));
  return p;
}

const byName = (r: Awaited<ReturnType<typeof extractActions>>) => Object.fromEntries(r.actions.map((a) => [a.action.name, a.action]));

describe('extractActions', () => {
  it('turns forms and interactive handlers into typed actions (mini app)', async () => {
    const result = await extractActions(await load(MINI));
    const a = byName(result);
    expect(Object.keys(a).sort()).toEqual(['cancel_order', 'find_products', 'go_to_home', 'open_item', 'pay_now', 'set_cat']);

    expect(a.find_products).toMatchObject({
      id: 'action:find_products',
      kind: 'submit',
      routeId: 'route:/',
      component: 'HomePage',
      inputSchema: { type: 'object', properties: { query: { type: 'string' }, category: { enum: ['shoes', 'hats'] } }, required: ['query', 'category'] },
      guardrails: { confirm: false },
    });
    expect(a.find_products!.description).toMatch(/Find products/);

    expect(a.pay_now).toMatchObject({ kind: 'click', routeId: 'route:/pay/:orderId', guardrails: { confirm: true, confirmMessage: 'Charge the card?' } });
    expect(a.pay_now!.inputSchema).toEqual({ type: 'object', properties: {}, additionalProperties: false });
    // no attribute, but "Cancel order" has consequences: guarded by default
    expect(a.cancel_order).toMatchObject({ kind: 'click', guardrails: { confirm: true } });

    // list items: key param, enum when the mapped array is static
    expect(a.set_cat).toMatchObject({ routeId: 'route:/products', inputSchema: { properties: { key: { type: 'string', enum: ['shoes', 'hats'] } }, required: ['key'] } });
    expect(a.open_item).toMatchObject({ component: 'ItemCard', routeId: 'route:/products', inputSchema: { properties: { key: { enum: ['Boots', 'Sneakers', 'Beanie'] } }, required: ['key'] } });
  });

  it('assigns unique, stable binding ids and records DOM injections', async () => {
    const r1 = await extractActions(await load(MINI));
    const r2 = await extractActions(await load(MINI));
    const ids = r1.actions.map((a) => a.action.bindingId);
    expect(new Set(ids).size).toBe(ids.length);
    ids.forEach((id) => expect(id).toMatch(/^fd-[0-9a-z]{4,8}$/));
    expect(r2.actions.map((a) => a.action.bindingId)).toEqual(ids);

    const attrs = r1.injections.map((i) => i.attr);
    for (const id of ids) expect(attrs).toContain(`data-fd-id="${id}"`);
    expect(attrs).toContain('data-fd-key={String(name)}');
    expect(attrs).toContain('data-fd-key={String(c.id)}');
    const li = r1.injections.find((i) => i.attr === 'data-fd-key={String(name)}')!;
    expect(li.file.endsWith('pages/ListPage.tsx')).toBe(true);
  });

  it('skips data-frontdoor-ignore, non-interactive wrappers and stopPropagation handlers', async () => {
    const p = new Project('/app');
    p.addSource(
      '/app/src/App.tsx',
      `import { Link } from 'react-router';
       export function App({ close, save }: { close: () => void; save: () => void }) {
         return <div onClick={close}>
           <div role="dialog" onClick={(e) => e.stopPropagation()}>
             <Link to="/">Home</Link>
             <button data-frontdoor-ignore onClick={save}>Secret</button>
             <section data-frontdoor-ignore><button onClick={save}>Also secret</button></section>
             <div role="button" onClick={save}>Save draft</div>
             <button onClick={save} title="Upload file"><svg /></button>
           </div>
         </div>;
       }`,
    );
    const r = await extractActions(p);
    expect(r.actions.map((a) => a.action.name)).toEqual(['go_to_home', 'save_draft', 'upload_file']);
    expect(r.actions[0]!.action).toMatchObject({ kind: 'navigate', target: '/' });
    expect(r.actions[1]!.action.routeId).toBeUndefined();
  });

  it('dedupes names and falls back to handler names', async () => {
    const p = new Project('/app');
    p.addSource(
      '/app/src/A.tsx',
      `export function A({ onRefresh }: { onRefresh: () => void }) {
         return <><button onClick={onRefresh}>{'Go'}</button><button onClick={() => onRefresh()}>Go</button><button onClick={onRefresh}>{x}</button></>;
       }`,
    );
    expect((await extractActions(p)).actions.map((a) => a.action.name)).toEqual(['go', 'go_2', 'refresh']);
  });

  it('extracts the SkyBook flows', async () => {
    const a = byName(await extractActions(await load(SAMPLE)));
    expect(Object.keys(a).sort()).toEqual([
      'apply_filters', 'clear_filters', 'close', 'confirm_and_pay', 'continue_to_checkout', 'edit_details', 'go_to_sky_book', 'review_booking', 'search_flights', 'set_fare', 'view_details',
    ]);
    expect(a.search_flights).toMatchObject({ kind: 'submit', routeId: 'route:/' });
    expect(a.apply_filters).toMatchObject({ kind: 'submit', routeId: 'route:/results', component: 'FiltersPanel' });
    expect(a.view_details).toMatchObject({ routeId: 'route:/results', inputSchema: { required: ['key'] } });
    expect(a.set_fare!.inputSchema.properties!.key).toMatchObject({ enum: ['basic', 'standard', 'flex'] });
    expect(a.review_booking).toMatchObject({ routeId: 'route:/checkout/:flightId', inputSchema: { required: expect.arrayContaining(['cardNumber']) } });
    expect(a.confirm_and_pay).toMatchObject({ kind: 'click', routeId: 'route:/checkout/:flightId' });
  });
});
