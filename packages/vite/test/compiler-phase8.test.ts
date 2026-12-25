import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/ast/project';
import { analyzeProject } from '../src/analyze';
import { extractActions } from '../src/extract/actions';
import { extractForms } from '../src/extract/forms';
import { frontdoor, COVERAGE_REPORT_FILENAME } from '../src/plugin';

describe('plain forms and search typeahead extraction', () => {
  it('builds typed input schemas for plain useState + onSubmit forms including kit fields', async () => {
    const p = new Project('/app');
    p.addSource(
      '/app/src/Field.tsx',
      `import type { InputHTMLAttributes, SelectHTMLAttributes } from 'react';
       export function TextField({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
         return <label>{label}<input {...props} /></label>;
       }
       export function SelectField({ label, options, ...props }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; options: { value: string; label: string }[] }) {
         return <label>{label}<select {...props}>{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>;
       }`,
    );
    p.addSource(
      '/app/src/Checkout.tsx',
      `import { useState, type FormEvent } from 'react';
       import { TextField, SelectField } from './Field';
       const COUNTRIES = ['Israel', 'France'].map((c) => ({ value: c, label: c }));
       export function Checkout() {
         const [email, setEmail] = useState('');
         const [country, setCountry] = useState('Israel');
         const onSubmit = (e: FormEvent) => { e.preventDefault(); };
         return (
           <form onSubmit={onSubmit}>
             <TextField label="Email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
             <TextField label="Full name" required minLength={2} maxLength={80} />
             <TextField label="Address line 2 (optional)" />
             <SelectField label="Country" options={COUNTRIES} value={country} onChange={(e) => setCountry(e.target.value)} />
             <input type="number" name="guests" min={1} max={10} step="1" required />
             <input type="checkbox" name="giftWrap" />
             <button type="submit">Place order</button>
           </form>
         );
       }`,
    );

    const r = await extractActions(p);
    const place = r.actions.find((a) => a.action.name === 'place_order')!.action;
    expect(place.kind).toBe('submit');
    expect(place.guardrails.confirm).toBe(true);
    expect(place.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        email: { type: 'string', format: 'email', description: 'Email' },
        fullName: { type: 'string', minLength: 2, maxLength: 80, description: 'Full name' },
        addressLine2: { type: 'string', description: 'Address line 2 (optional)' },
        country: { type: 'string', enum: ['Israel', 'France'], description: 'Country' },
        guests: { type: 'integer', minimum: 1, maximum: 10 },
        giftWrap: { type: 'boolean' },
      },
      required: ['email', 'fullName', 'guests'],
    });
  });

  it('names role="search" typeahead forms "search" with query input instead of prevent_default', async () => {
    const p = new Project('/app');
    p.addSource(
      '/app/src/SearchBox.tsx',
      `import { useState } from 'react';
       export function SearchBox({ navigate }: { navigate: (u: string) => void }) {
         const [text, setText] = useState('');
         const [open, setOpen] = useState(false);
         return (
           <form
             role="search"
             onSubmit={(e) => {
               e.preventDefault();
               if (text.trim()) navigate('/search?q=' + text);
             }}
           >
             <input
               type="search"
               role="combobox"
               aria-label="Search products"
               value={text}
               onChange={(e) => {
                 setText(e.target.value);
                 setOpen(true);
               }}
             />
           </form>
         );
       }`,
    );

    const r = await extractActions(p);
    const names = r.actions.map((a) => a.action.name);
    expect(names).toEqual(['search']);
    expect(names).not.toContain('prevent_default');
    expect(r.actions[0]!.action.inputSchema).toEqual({
      type: 'object',
      properties: {
        searchProducts: { type: 'string', description: 'Search products' },
      },
      required: ['searchProducts'],
      additionalProperties: false,
    });
  });
});

describe('guardrail opener deduplication, RHF defaultValues, and tool naming', () => {
  it('does not auto-guard a state opener when the dialog it opens already has a guarded confirm button', async () => {
    const p = new Project('/app');
    p.addSource(
      '/app/src/CancelDialog.tsx',
      `export function CancelDialog({ open, onConfirm }: { open: boolean; onConfirm: () => void }) {
         if (!open) return null;
         return <div role="dialog"><button onClick={onConfirm}>Yes, cancel trip</button></div>;
       }`,
    );
    p.addSource(
      '/app/src/TripPage.tsx',
      `import { useState } from 'react';
       import { CancelDialog } from './CancelDialog';
       export function TripPage({ apiCancel }: { apiCancel: () => void }) {
         const [cancelling, setCancelling] = useState(false);
         return (
           <div>
             <button onClick={() => setCancelling(true)}>Cancel trip</button>
             <button data-frontdoor-confirm="Explicit?" onClick={() => setCancelling(true)}>Explicit opener</button>
             <CancelDialog open={cancelling} onConfirm={apiCancel} />
           </div>
         );
       }`,
    );

    const byName = Object.fromEntries((await extractActions(p)).actions.map((a) => [a.action.name, a.action]));
    expect(byName.cancel_trip!.guardrails.confirm).toBe(false);
    expect(byName.yes_cancel_trip!.guardrails.confirm).toBe(true);
    expect(byName.explicit_opener!.guardrails).toEqual({ confirm: true, confirmMessage: 'Explicit?' });
  });

  it('marks RHF fields with non-empty defaultValues optional with default set', async () => {
    const p = new Project('/app');
    p.addSource(
      '/app/src/SearchForm.tsx',
      `import { useForm } from 'react-hook-form';
       import { zodResolver } from '@hookform/resolvers/zod';
       import { z } from 'zod';
       const schema = z.object({
         from: z.string().min(3),
         to: z.string().min(3),
         adults: z.number().int().min(1),
         children: z.number().int().min(0),
         cabin: z.enum(['economy', 'business']),
       });
       const defaults = () => ({ from: '', to: '', adults: 1, children: 0, cabin: 'economy' as const });
       export function SearchForm() {
         const { register, handleSubmit } = useForm({ resolver: zodResolver(schema), defaultValues: { ...defaults() } });
         return <form onSubmit={handleSubmit(() => {})}><input {...register('from')} /><input {...register('to')} /><button type="submit">Search</button></form>;
       }`,
    );

    const [form] = await extractForms(p);
    expect(form!.schema).toMatchObject({
      properties: {
        from: { type: 'string', minLength: 3 },
        to: { type: 'string', minLength: 3 },
        adults: { type: 'integer', minimum: 1, default: 1 },
        children: { type: 'integer', minimum: 0, default: 0 },
        cabin: { type: 'string', enum: ['economy', 'business'], default: 'economy' },
      },
      required: ['from', 'to'],
    });
  });

  it('gives clear context names instead of _2, set_open, continue_with, and no_seat_yet', async () => {
    const p = new Project('/app');
    p.addSource(
      '/app/src/UserMenu.tsx',
      `import { useState } from 'react';
       export function UserMenu({ name }: { name: string }) {
         const [open, setOpen] = useState(false);
         return <div><button aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{name}</button></div>;
       }`,
    );
    p.addSource(
      '/app/src/TravelersPicker.tsx',
      `import { useState } from 'react';
       export function TravelersPicker({ summary }: { summary: string }) {
         const [open, setOpen] = useState(false);
         return (
           <div>
             <button aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{summary}</button>
             {open && <div role="dialog" aria-label="Travelers and cabin" />}
           </div>
         );
       }`,
    );
    p.addSource(
      '/app/src/FareDialog.tsx',
      `export function FareDialog({ fares, pick }: { fares: { family: string; name: string }[]; pick: (f: unknown) => void }) {
         return <div>{fares.map((f) => <div key={f.family}><button onClick={() => pick(f)}>Continue with {f.name}</button></div>)}</div>;
       }`,
    );
    p.addSource(
      '/app/src/SeatsStep.tsx',
      `import { useState } from 'react';
       export function SeatsStep({ travelers, onBack }: { travelers: { firstName: string }[]; onBack: () => void }) {
         const [who, setWho] = useState(0);
         const seated = travelers.map((t, i) => ({ t, i }));
         return (
           <div>
             {seated.map(({ t, i }) => (
               <button key={i} onClick={() => setWho(i)}>
                 <div>{t.firstName}</div>
                 <div>No seat yet</div>
               </button>
             ))}
             <button onClick={onBack}>Back</button>
           </div>
         );
       }`,
    );
    p.addSource(
      '/app/src/PaymentStep.tsx',
      `export function PaymentStep({ onBack }: { onBack: () => void }) {
         return <button onClick={onBack}>Back</button>;
       }`,
    );

    const names = (await extractActions(p)).actions.map((a) => a.action.name).sort();
    expect(names).toEqual([
      'back_from_payment',
      'back_from_seats',
      'choose_fare',
      'choose_traveler',
      'open_travelers_and_cabin',
      'open_user_menu',
    ]);
  });
});

describe('coverage report and failOnUncovered', () => {
  it('reports uncovered interactive elements, honors expectedMisses and data-frontdoor-ignore, and emits frontdoor-coverage.json', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fd-cov-'));
    try {
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'cov-app', type: 'module' }));
      await writeFile(join(dir, 'index.html'), '<!doctype html><script type="module" src="/src/main.tsx"></script>');
      await writeFile(
        join(dir, 'expected-misses.json'),
        JSON.stringify([{ file: 'src/main.tsx', element: 'div', reason: 'decorative canvas click' }]),
      );
      await mkdirSafe(join(dir, 'src'));
      await writeFile(
        join(dir, 'src/main.tsx'),
        `import manifest from 'virtual:frontdoor/manifest';
         export function App({ go }: { go: () => void }) {
           return (
             <div>
               <button onClick={go}>Save</button>
               <button data-frontdoor-ignore onClick={go}>Debug</button>
               <div onClick={go}><svg /></div>
               <button>Dead button</button>
             </div>
           );
         }
         console.log(manifest.app.name);`,
      );

      const res = await analyzeProject(dir.replaceAll('\\', '/'), { expectedMisses: 'expected-misses.json' });
      expect(res.coverage.covered).toBe(1);
      expect(res.coverage.ignored).toBe(1);
      expect(res.coverage.expectedMisses).toBe(1);
      expect(res.coverage.uncovered).toEqual([
        expect.objectContaining({ file: 'src/main.tsx', element: 'button', reason: expect.stringContaining('without onClick') }),
      ]);

      await expect(
        build({
          root: dir,
          logLevel: 'silent',
          plugins: [frontdoor({ expectedMisses: 'expected-misses.json', failOnUncovered: true })],
        }),
      ).rejects.toThrow(/Coverage check failed/);

      await writeFile(
        join(dir, 'expected-misses.json'),
        JSON.stringify([
          { file: 'src/main.tsx', element: 'div', reason: 'decorative canvas click' },
          { file: 'src/main.tsx', element: 'button', reason: 'placeholder button' },
        ]),
      );

      await build({
        root: dir,
        logLevel: 'silent',
        plugins: [frontdoor({ expectedMisses: 'expected-misses.json', failOnUncovered: true })],
      });
      const emitted = JSON.parse(await readFile(join(dir, 'dist', COVERAGE_REPORT_FILENAME), 'utf8'));
      expect(emitted).toEqual({ covered: 1, ignored: 1, expectedMisses: 2, uncovered: [] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

async function mkdirSafe(p: string) {
  const { mkdir } = await import('node:fs/promises');
  await mkdir(p, { recursive: true });
}
