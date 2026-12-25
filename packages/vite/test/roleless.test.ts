import { describe, expect, it } from 'vitest';
import { Project } from '../src/ast/project';
import { extractActions } from '../src/extract/actions';

async function actionsOf(files: Record<string, string>) {
  const p = new Project('/app');
  for (const [f, code] of Object.entries(files)) p.addSource(`/app/src/${f}`, code);
  const r = await extractActions(p);
  return { r, byName: Object.fromEntries(r.actions.map((a) => [a.action.name, a.action])), names: r.actions.map((a) => a.action.name) };
}

describe('role-less clickables', () => {
  it('turns keyed swatches and size tiles into choose_<list> tools', async () => {
    const { byName, r } = await actionsOf({
      'Picker.tsx': `export function Picker({ product, onColor, onSize }: any) {
        return <div>
          {product.colors.map((c) => (
            <div key={c.name} title={c.name} onClick={() => onColor(c.name)} className="swatch"><div style={{ background: c.hex }} /></div>
          ))}
          {product.sizes.map((s) => {
            const soldOut = product.soldOut.includes(s);
            return <div key={s} onClick={() => !soldOut && onSize(s)}>{s}</div>;
          })}
        </div>;
      }`,
    });
    expect(byName.choose_color).toMatchObject({ kind: 'click', inputSchema: { required: ['key'] } });
    expect(byName.choose_size).toMatchObject({ kind: 'click', inputSchema: { required: ['key'] } });
    expect(byName.choose_size!.description).toMatch(/^Choose a size/);
    const attrs = r.injections.map((i) => i.attr);
    expect(attrs).toContain('data-fd-key={String(c.name)}');
    expect(attrs).toContain('data-fd-key={String(s)}');
  });

  it('takes a labelled role-less clickable, named by its text, title or aria-label', async () => {
    const { names } = await actionsOf({
      'A.tsx': `export function A({ toggle, more, zoom }: any) {
        return <>
          <span onClick={toggle}>Show filters</span>
          <div aria-label="Zoom image" onClick={zoom}><img src="x.png" /></div>
          <li title="Load more" onClick={more} />
        </>;
      }`,
    });
    expect(names).toEqual(['show_filters', 'zoom_image', 'load_more']);
  });

  it('skips wrappers, backdrops, unlabelled one-offs and event plumbing', async () => {
    const { names } = await actionsOf({
      'B.tsx': `export function B({ close, open, items, pick }: any) {
        return <div onClick={close}>
          <div className="backdrop" onClick={close} />
          <div onClick={(e) => e.stopPropagation()}>Panel</div>
          <div onClick={open}>{items.length}</div>
          {items.map((it) => <div key={it.id} onClick={() => pick(it.id)}><button onClick={() => pick(it.id)}>Pick</button></div>)}
        </div>;
      }`,
    });
    // only the real button inside the card; the card itself and the outer wrapper contain it
    expect(names).toEqual(['pick']);
  });

  it('data-frontdoor-tool forces and names a tool', async () => {
    const { byName, names } = await actionsOf({
      'C.tsx': `export function C({ flip }: any) {
        return <>
          <div data-frontdoor-tool="flip_card" onClick={flip} />
          <button data-frontdoor-tool="rotate" onClick={flip}>Turn</button>
        </>;
      }`,
    });
    expect(names).toEqual(['flip_card', 'rotate']);
    expect(byName.flip_card).toMatchObject({ kind: 'click' });
  });
});

describe('props spread from a local helper', () => {
  it('sees onChange returned by a field helper', async () => {
    const { byName } = await actionsOf({
      'ui.tsx': `export const TextField = ({ label, ...props }: any) => <label>{label}<input {...props} /></label>;`,
      'Checkout.tsx': `import { useState } from 'react';
        import { TextField } from './ui';
        export function Checkout() {
          const [address, setAddress] = useState({ city: '', phone: '' });
          const field = (k: 'city' | 'phone') => ({
            value: address[k],
            onChange: (e: any) => setAddress({ ...address, [k]: e.target.value }),
          });
          function other(k: string) { return { value: k, onChange: (e: any) => setAddress({ ...address, [k]: e.target.value }) }; }
          return <form>
            <TextField label="City" {...field('city')} />
            <TextField label="Phone" type="tel" {...field('phone')} />
            <TextField label="Notes" {...other('notes')} />
          </form>;
        }`,
    });
    expect(byName.set_city).toMatchObject({ kind: 'input', inputSchema: { properties: { value: { type: 'string' } }, required: ['value'] } });
    expect(byName.set_phone).toMatchObject({ kind: 'input' });
    expect(byName.set_notes).toMatchObject({ kind: 'input' });
  });

  it('leaves imported spreads (register) and prop spreads alone', async () => {
    const { names } = await actionsOf({
      'D.tsx': `import { useForm } from 'react-hook-form';
        export function D(props: any) {
          const { register } = useForm();
          return <div><input {...register('email')} /><input {...props} /></div>;
        }`,
    });
    expect(names).toEqual([]);
  });
});
