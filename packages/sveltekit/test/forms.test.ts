import { expect, test } from 'vitest';
import { analyze, page, PAGE } from './helpers';

const SCHEMA = `import { z } from 'zod'; export const signup = z.object({ email: z.email(), age: z.number().min(18), address: z.object({ city: z.string().min(1) }) });`;

test('Superforms with a client validator', async () => {
  const r = await analyze({
    ...page(
      `<form method="POST" use:enhance><input name="email" bind:value={$form.email} /><input type="number" bind:value={$form.age} /><input bind:value={$form.address.city} /><button>Sign up</button></form>`,
      `import { superForm } from 'sveltekit-superforms'; import { zod4Client } from 'sveltekit-superforms/adapters'; import { signup } from '$lib/schema';
let { data } = $props(); const { form, errors, enhance } = superForm(data.form, { validators: zod4Client(signup) });`,
    ),
    'lib/schema.ts': SCHEMA,
  });
  expect(r.errors).toEqual([]);
  expect(r.names).toEqual(['sign_up']);
  expect(r.tool('sign_up')?.inputSchema).toMatchObject({ required: ['email', 'age', 'address'], properties: { email: { format: 'email' }, age: { minimum: 18 }, address: { properties: { city: { type: 'string' } } } } });
  expect(r.tagged(PAGE)).toContain('data-fd-field="address.city"');
});

test('Superforms with the schema on the server only', async () => {
  const r = await analyze({
    ...page(
      `<form method="POST" action="?/register" use:enhance>{#each $values.tags as _, i}<input bind:value={$values.tags[i].name} />{/each}<button>Register</button></form>`,
      `import { superForm } from 'sveltekit-superforms'; let { data } = $props(); const form = superForm(data.register); const { form: values, enhance } = form;`,
    ),
    'routes/+page.server.ts': `import { superValidate } from 'sveltekit-superforms'; import { zod4 } from 'sveltekit-superforms/adapters'; import { z } from 'zod';
const login = z.object({ user: z.string() }); const register = z.object({ tags: z.array(z.object({ name: z.string().max(9) })) });
export const load = async () => { const other = await superValidate(zod4(login)); return { login: other, register: await superValidate(zod4(register)) }; };`,
  });
  expect(r.errors).toEqual([]);
  expect(r.tool('register')?.inputSchema.properties).toMatchObject({ tags: { items: { properties: { name: { maxLength: 9 } } } } });
  expect(r.tagged(PAGE)).toContain('data-fd-field={`tags.${i}.name`}');
});

test('form actions: named, checked by a schema, on another page, and with a second button', async () => {
  const r = await analyze({
    ...page(
      `<form method="POST" action="?/add" use:enhance><input name="title" required /><button>Add item</button><button formaction="?/clearAll">Clear all</button></form>
<form method="POST" action="/login"><input name="user" /><input name="password" type="password" /><button>Log in</button></form>
<form action="/search" role="search"><input name="q" type="search" /></form>`,
      `import { enhance } from '$app/forms';`,
    ),
    'routes/login/+page.svelte': `<p>Login</p>`,
    'routes/login/+page.server.ts': `import * as v from 'valibot'; const schema = v.object({ user: v.pipe(v.string(), v.minLength(3)), password: v.string() });
export const actions = { default: async ({ request }) => { const data = v.safeParse(schema, Object.fromEntries(await request.formData())); } };`,
  });
  expect(r.errors).toEqual([]);
  expect(r.names).toEqual(['add_item', 'clear_all', 'log_in', 'search']);
  expect(r.tool('add_item')?.inputSchema).toMatchObject({ properties: { title: { type: 'string' } }, required: ['title'] });
  expect(r.tool('log_in')?.inputSchema).toMatchObject({ properties: { user: { minLength: 3 } }, required: ['user', 'password'] });
  expect(r.tool('search')?.inputSchema.required).toEqual(['q']);
});

test('Superforms in the browser: a schema built in the component, and starting values', async () => {
  const r = await analyze({
    ...page(
      `<form method="POST" use:enhance><input bind:value={$form.plan} /><input type="number" bind:value={$form.seats} /><input type="checkbox" bind:checked={$form.accept} /><button>Save changes</button></form>`,
      `import { defaults, superForm } from 'sveltekit-superforms'; import { zod4, zod4Client } from 'sveltekit-superforms/adapters'; import { build } from '$lib/schema';
let { user } = $props(); const schema = build(2); const initial = { plan: user.plan, accept: false as true };
const { form, enhance } = superForm(defaults(initial, zod4(schema)), { SPA: true, validators: zod4Client(schema) });`,
    ),
    'lib/schema.ts': `import { z } from 'zod'; export const build = (min: number) => z.object({ plan: z.string().min(1), seats: z.number().min(min), accept: z.literal(true) });`,
  });
  expect(r.errors).toEqual([]);
  // The plan is filled in already. The box has to be ticked.
  expect(r.tool('save_changes')?.inputSchema).toMatchObject({ required: ['seats', 'accept'], properties: { plan: { minLength: 1 } } });
});
