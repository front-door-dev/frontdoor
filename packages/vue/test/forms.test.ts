import { expect, test } from 'vitest';
import { inlineSchemaFactories } from '@front-door/adapter-kit/compiler';
import { analyze, page } from './helpers';

test('plain forms: v-model controls and constraints', async () => {
  const r = await analyze(
    page(
      `<form @submit.prevent="save"><label>City <input v-model="form.city" required /></label><label>Plan <select v-model="plan"><option value="free">Free</option><option value="pro">Pro</option></select></label>
<label><input type="radio" name="size" value="s" v-model="size" /> S</label><label><input type="radio" name="size" value="l" v-model="size" /> L</label><button>Save address</button></form>`,
      `const form = reactive({ city: '' }); const plan = ref('free'); const size = ref('s'); function save() {}`,
    ),
  );
  expect(r.errors).toEqual([]);
  expect(r.tool('save_address')).toMatchObject({ kind: 'submit', inputSchema: { required: ['city'], properties: { city: { type: 'string' }, plan: { enum: ['free', 'pro'] }, size: { enum: ['s', 'l'] } } } });
});

test('VeeValidate with a Zod schema from another file', async () => {
  const r = await analyze({
    ...page(
      `<form @submit="onSubmit"><input v-model="email" v-bind="emailAttrs" /><input type="number" v-model="seats" /><button type="submit">Create account</button></form>`,
      `import { useForm } from 'vee-validate'; import { toTypedSchema } from '@vee-validate/zod'; import { signup } from './schema';
const { handleSubmit, defineField, errors } = useForm({ validationSchema: toTypedSchema(signup), initialValues: { seats: 2 } });
const [email, emailAttrs] = defineField('email'); const [seats] = defineField('seats');
const onSubmit = handleSubmit(async (values) => { await send(values); });`,
    ),
    'schema.ts': `import { z } from 'zod'; export const signup = z.object({ email: z.email(), seats: z.number().min(1) });`,
  });
  expect(r.errors).toEqual([]);
  expect(r.tool('create_account')).toMatchObject({ kind: 'submit', inputSchema: { required: ['email'], properties: { email: { format: 'email' }, seats: { minimum: 1, default: 2 } } } });
  expect(r.names).toEqual(['create_account']);
  expect(r.tagged('Page.vue')).toContain('<input data-fd-field="email"');
});

test('VeeValidate with Valibot', async () => {
  const r = await analyze({
    ...page(
      `<form @submit="onSubmit"><input v-model="email" /><button type="submit">Join list</button></form>`,
      `import { toTypedSchema } from '@vee-validate/valibot'; import { schema } from './schema';
const { handleSubmit, defineField } = useForm({ validationSchema: schema }); const [email] = defineField('email'); const onSubmit = handleSubmit(() => {});`,
    ),
    'schema.ts': `import * as v from 'valibot'; import { toTypedSchema } from '@vee-validate/valibot';
export const schema = toTypedSchema(v.object({ email: v.pipe(v.string(), v.email('Bad'), v.maxLength(50)), plan: v.optional(v.picklist(['free', 'pro']), 'free'), tags: v.array(v.string()) }));`,
  });
  expect(r.tool('join_list')?.inputSchema).toMatchObject({ required: ['email', 'tags'], properties: { email: { format: 'email', maxLength: 50 }, plan: { enum: ['free', 'pro'], default: 'free' }, tags: { type: 'array' } } });
});

test('kit fields bound by name, and field arrays', async () => {
  const r = await analyze({
    ...page(
      `<form @submit="save"><div v-for="(t, i) in fields" :key="t.key"><TextField :name="\`travelers[\${i}].firstName\`" label="First name" /></div><TextField name="email" label="Email" /><button type="submit">Continue</button></form>`,
      `import TextField from './TextField.vue'; import { z } from 'zod';
const schema = z.object({ email: z.string().email(), travelers: z.array(z.object({ firstName: z.string().min(1) })) });
const { handleSubmit } = useForm({ validationSchema: toTypedSchema(schema) }); const { fields } = useFieldArray('travelers'); const save = handleSubmit(() => {});`,
    ),
    'TextField.vue': `<script setup lang="ts">const props = defineProps<{ name: string; label: string }>(); const { value, errorMessage } = useField<string>(() => props.name);</script><template><div><label :for="name">{{ label }}</label><input :id="name" v-model="value" /></div></template>`,
  });
  expect(r.errors).toEqual([]);
  expect(r.tool('continue')?.inputSchema.required).toEqual(['email', 'travelers']);
  const tagged = r.tagged('Page.vue');
  expect(tagged).toContain('<TextField data-fd-field="email"');
  expect(tagged).toContain(`:data-fd-field="String(\`travelers[\${i}].firstName\`).replace(/\\[(\\w+)\\]/g, '.$1')"`);
});

test('<Form> and <Field> components', async () => {
  const r = await analyze(
    page(
      `<Form :validation-schema="schema" @submit="save"><Field name="email" type="email" /><Field name="plan" as="select"><option value="a">A</option></Field><button>Send invite</button></Form>`,
      `import { Form, Field } from 'vee-validate'; import { z } from 'zod'; const schema = z.object({ email: z.string().email(), plan: z.enum(['a', 'b']) }); function save(values) {}`,
    ),
  );
  expect(r.errors).toEqual([]);
  expect(r.tool('send_invite')?.inputSchema).toMatchObject({ required: ['email', 'plan'], properties: { plan: { enum: ['a', 'b'] } } });
});

test('Zod 3 schema factories are read in place', () => {
  const inline = (schema: string, code = 'zodResolver(make(2))') => inlineSchemaFactories(code, () => ({ code: schema, name: 'make', from: '/app/schema.ts' }));
  expect(inline(`export function make(min = 1, max = 9) { return z.object({ min: z.number().min(min).max(max) }).refine((v) => check(v, min)); }`)).toEqual({
    code: 'zodResolver(z.object({ min: z.number().min(2).max(9) }).refine((v) => check(v, min)))',
    imports: ["import { z } from 'zod';"],
  });
  expect(inline(`export const item = z.object({}); export const make = () => z.array(item);`)).toEqual({ code: 'zodResolver(z.array(item))', imports: ["import { z } from 'zod';", 'import { item } from "/app/schema.ts";'] });
  // It depends on something private to its module.
  expect(inline(`const base = 1; export const make = () => z.number().min(base);`)).toEqual({ code: 'zodResolver(make(2))', imports: [] });
});
