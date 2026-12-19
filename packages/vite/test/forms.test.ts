import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { Project } from '../src/ast/project';
import { collectSourceFiles } from '../src/files';
import { extractForms } from '../src/extract/forms';
import { staticZodToJsonSchema } from '../src/extract/zod-static';
import { MINI } from './helpers';

const SAMPLE = fileURLToPath(new URL('../../../apps/sample-flights', import.meta.url)).replaceAll('\\', '/');

async function load(root: string) {
  const p = new Project(root);
  await p.load(await collectSourceFiles(root, {}));
  return p;
}

function staticOf(code: string, name = 'schema') {
  const p = new Project('/app');
  p.addSource('/app/src/s.ts', code);
  const sym = p.resolveBinding('/app/src/s.ts', name);
  if (!sym?.node) throw new Error('no schema');
  return staticZodToJsonSchema(p, sym.file, sym.node);
}

describe('staticZodToJsonSchema (fallback compiler)', () => {
  it('compiles objects, primitives, checks, optional/default and descriptions', () => {
    const { schema, warnings } = staticOf(`import { z } from 'zod';
      export const schema = z.object({
        name: z.string().trim().min(1, 'Required').max(40).describe('Full name'),
        email: z.string().email(),
        email4: z.email({ error: 'bad' }),
        site: z.url().optional(),
        age: z.number().int().positive(),
        pax: z.coerce.number().int().min(1).max(9).default(1),
        vip: z.boolean().optional(),
        code: z.string().regex(/^[A-Z]{3}$/),
        when: z.string().refine((v) => v.length > 0),
      });`);
    expect(warnings).toEqual([]);
    expect(schema).toEqual({
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 40, description: 'Full name' },
        email: { type: 'string', format: 'email' },
        email4: { type: 'string', format: 'email' },
        site: { type: 'string', format: 'uri' },
        age: { type: 'integer', exclusiveMinimum: 0 },
        pax: { type: 'integer', minimum: 1, maximum: 9, default: 1 },
        vip: { type: 'boolean' },
        code: { type: 'string', pattern: '^[A-Z]{3}$' },
        when: { type: 'string' },
      },
      required: ['name', 'email', 'email4', 'age', 'code', 'when'],
      additionalProperties: false,
    });
  });

  it('compiles enums (inline and const arrays), literals, arrays, nullable, unions and nested objects', () => {
    const { schema } = staticOf(`import { z } from 'zod';
      const SORTS = ['price', 'duration'] as const;
      const item = z.object({ id: z.string() });
      export const schema = z.object({
        sort: z.enum(SORTS),
        stops: z.enum(['any', '0', '1']),
        kind: z.literal('x'),
        tags: z.array(z.string()).min(1),
        items: item.array(),
        note: z.string().nullable(),
        either: z.union([z.string(), z.number()]),
      }).describe('Thing');`);
    expect(schema).toMatchObject({
      description: 'Thing',
      properties: {
        sort: { type: 'string', enum: ['price', 'duration'] },
        stops: { type: 'string', enum: ['any', '0', '1'] },
        kind: { const: 'x' },
        tags: { type: 'array', items: { type: 'string' }, minItems: 1 },
        items: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
        note: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        either: { anyOf: [{ type: 'string' }, { type: 'number' }] },
      },
    });
  });

  it('degrades unknown constructs to {} with a warning instead of failing', () => {
    const { schema, warnings } = staticOf(`import { z } from 'zod';
      import { magic } from 'somewhere';
      export const schema = z.object({ a: magic(), b: z.string() });`);
    expect(schema).toMatchObject({ properties: { a: {}, b: { type: 'string' } } });
    expect(warnings[0]).toMatch(/a: could not/);
  });
});

describe('extractForms (React Hook Form + zodResolver)', () => {
  it('finds forms, their component, fields and submit handler, evaluating cross-file schemas', async () => {
    const forms = await extractForms(await load(MINI));
    expect(forms).toHaveLength(1);
    const f = forms[0]!;
    expect(f).toMatchObject({ component: 'HomePage', schemaName: 'findSchema', schemaSource: 'evaluated', fields: ['query'], handleSubmit: 'handleSubmit' });
    expect(f.file.endsWith('pages/HomePage.tsx')).toBe(true);
    expect(f.submitHandler?.type).toBe('Identifier');
    expect(f.schema).toMatchObject({
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 2, description: 'What to look for' },
        category: { type: 'string', enum: ['shoes', 'hats'], description: 'Product category' },
        maxPrice: { type: 'integer', exclusiveMinimum: 0 },
      },
      required: ['query', 'category'],
    });
    expect(f.schema).not.toHaveProperty('$schema');
  });

  it('extracts all three SkyBook forms', async () => {
    const forms = await extractForms(await load(SAMPLE));
    const by = Object.fromEntries(forms.map((f) => [f.component, f]));
    expect(Object.keys(by).sort()).toEqual(['CheckoutPage', 'FiltersPanel', 'SearchPage']);
    expect(by.SearchPage!.schema).toMatchObject({
      properties: { from: { enum: expect.arrayContaining(['TLV', 'JFK']) }, passengers: { type: 'integer', minimum: 1, maximum: 9 } },
    });
    const checkout = by.CheckoutPage!.schema as { properties: Record<string, { description?: string }>; required: string[] };
    expect(checkout.required).toEqual(['firstName', 'lastName', 'dateOfBirth', 'email', 'phone', 'cardholder', 'cardNumber', 'expiry', 'cvc']);
    expect(checkout.properties.cardNumber!.description).toBe('Payment card number');
    expect(by.FiltersPanel!.submitHandler?.type).toBe('ArrowFunctionExpression');
  });

  it('falls back to the static compiler when a schema cannot be evaluated', async () => {
    const p = new Project('/nowhere');
    p.addSource(
      '/nowhere/src/F.tsx',
      `import { useForm } from 'react-hook-form'; import { zodResolver } from '@hookform/resolvers/zod'; import { z } from 'zod';
       const s = z.object({ q: z.string().min(1) });
       export function F() { const { handleSubmit: hs, register } = useForm({ resolver: zodResolver(s) });
         return <form onSubmit={hs(go)}><input {...register('q')} /></form>; function go() {} }`,
    );
    const [f] = await extractForms(p);
    expect(f).toMatchObject({ component: 'F', schemaSource: 'static', handleSubmit: 'hs', fields: ['q'], schema: { properties: { q: { type: 'string', minLength: 1 } } } });
  });
});
