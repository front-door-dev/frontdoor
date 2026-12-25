import { expect, test } from 'vitest';
import { analyze, page } from './helpers';

test('v-for keys, v-if chains and interpolation', async () => {
  const r = await analyze(
    page(
      `<li v-for="(row, i) in rows" :key="row.id">{{ row.name }} <button @click="remove(row.id)">Remove</button></li>
<button v-if="rows.length === 0" @click="reload">Reload</button>
<!-- tabs -->
<button v-else-if="tab === 'a'" @click="tab = 'b'">Show billing</button>
<button v-else @click="tab = 'a'">Show account</button>`,
      `const rows = ref<{ id: string; name: string }[]>([]); const tab = ref('a'); function remove(id: string) {} const reload = () => {};`,
    ),
  );
  expect(r.errors).toEqual([]);
  expect(r.names).toEqual(['reload', 'remove', 'show_account', 'show_billing']);
  expect(r.tagged('Page.vue')).toContain(':data-fd-key="String(row.id)"');
  expect(r.coverage.uncovered).toEqual([]);
});

test('template v-for, constant lists and Object iteration', async () => {
  const r = await analyze(
    page(
      `<template v-for="t in tabs" :key="t.id"><button @click="tab = t.id">{{ t.label }}</button></template>
<button v-for="(label, code) in cabins" :key="code" @click="cabin = code">{{ label }}</button>`,
      `const tabs = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]; const tab = ref('a'); const cabins = { eco: 'Economy' }; const cabin = ref('eco');`,
    ),
  );
  expect(r.names).toEqual(['choose_tab', 'set_cabin']);
  expect(r.tool('choose_tab')?.inputSchema.properties?.key).toMatchObject({ enum: ['a', 'b'] });
  expect(r.tagged('Page.vue')).toContain(':data-fd-key="String(code)"');
});

test('router links: paths, templates and named routes', async () => {
  const r = await analyze({
    'router.ts': `import { createRouter } from 'vue-router';
export default createRouter({ history: h, routes: [
  { path: '/', component: () => import('./Layout.vue'), children: [
    { path: '', component: () => import('./Home.vue') },
    { path: 'trips/:reference(\\\\w+)', name: 'trip', component: () => import('@/Trip.vue') },
    { path: ':rest(.*)*', component: () => import('./Missing.vue') },
  ] },
] });`,
    'Layout.vue': `<template><RouterLink to="/">Home</RouterLink><RouterView /></template>`,
    'Home.vue': `<script setup>const trips = ref([])</script>
<template><router-link v-for="t in trips" :key="t.ref" :to="{ name: 'trip', params: { reference: t.ref } }">View trip</router-link>
<RouterLink :to="{ path: '/help', query: { a: 1 } }">Help</RouterLink></template>`,
    'Trip.vue': `<template><RouterLink :to="\`/trips/\${id}\`">Again</RouterLink></template>`,
    'Missing.vue': `<template><p>Nothing here</p></template>`,
  });
  expect(r.errors).toEqual([]);
  expect(r.manifest.routes.map((x) => x.path)).toEqual(['/', '/trips/:reference', '/*']);
  expect(r.tool('go_to_view_trip')?.target).toBe('/trips/:reference');
  expect(r.tool('go_to_help')?.target).toBe('/help');
  expect(r.tagged('Home.vue')).toMatch(/<router-link data-fd-id="fd-\w+" :data-fd-key="String\(t\.ref\)"/);
});

test('kit components are tagged where they are used', async () => {
  const r = await analyze({
    ...page(
      `<AppButton @click="save">Save changes</AppButton><IconButton @click="close">Close panel</IconButton><text-field label="Coupon" v-model="coupon" />`,
      `import AppButton from '@/AppButton.vue'; import IconButton from './IconButton.vue'; import TextField from './TextField.vue';
const coupon = ref(''); function save() {} function close() {}`,
    ),
    'AppButton.vue': `<script setup lang="ts">withDefaults(defineProps<{ type?: 'button' | 'submit' }>(), { type: 'button' })</script><template><button :type="type"><slot /></button></template>`,
    'IconButton.vue': `<script setup>import AppButton from './AppButton.vue'</script><template><AppButton class="icon"><slot /></AppButton></template>`,
    'TextField.vue': `<script setup lang="ts">defineProps<{ label: string }>(); const model = defineModel<string>()</script><template><label>{{ label }} <input v-model="model" /></label></template>`,
  });
  expect(r.errors).toEqual([]);
  expect(r.names).toEqual(['close_panel', 'save_changes', 'set_coupon']);
  expect(r.tagged('Page.vue')).toMatch(/<text-field data-fd-id=/);
  expect(r.tagged('AppButton.vue')).not.toContain('data-fd-id');
  expect(r.coverage.uncovered).toEqual([]);
});

test('emits, props and list keys across components', async () => {
  const r = await analyze({
    ...page(`<OrderCard v-for="o in orders" :key="o.id" :order="o" @refund="target = $event" /><ConfirmDialog v-if="target" @confirm="refund" @close="target = null" /><button @click="reload">Reload</button>`, `import OrderCard from './OrderCard.vue'; import ConfirmDialog from './ConfirmDialog.vue';
const orders = ref([]); const target = ref(null); async function refund() {} function reload() {}`),
    'OrderCard.vue': `<script setup lang="ts">import type { CardProps } from './types'; const props = defineProps<CardProps>(); const emit = defineEmits<{ refund: [o: unknown] }>(); const total = computed(() => props.order.total);</script>
<template><li>{{ total }}<button @click="emit('refund', props.order)">Refund</button></li></template>`,
    'types.ts': `export interface CardProps { order: { id: string; total: number } }`,
    'ConfirmDialog.vue': `<template><div role="dialog"><button @click="$emit('confirm')">Yes, refund order</button><button @click="$emit('close')">Keep it</button></div></template>`,
  });
  expect(r.errors).toEqual([]);
  expect(r.tagged('OrderCard.vue')).toContain(':data-fd-key="String(order.id)"');
  // Opening the app's own confirm dialog doesn't ask; confirming does.
  expect(r.tool('refund')?.guardrails.confirm).toBe(false);
  expect(r.tool('yes_refund_order')?.guardrails.confirm).toBe(true);
});

test('setter and prop names that clash, generics, reserved words', async () => {
  const r = await analyze({
    ...page(`<button @click="setCity('Rome')">Use Rome</button><button @click="city = ''">Clear city</button><Panel v-model:open="open" />`, `import Panel from './Panel.vue'; const city = ref(''); const open = ref(false); const setCity = (c: string) => { city.value = c; }; const first = <T>(x: T[]) => x[0]; let n = 0; const add = () => { n++ };`),
    'Panel.vue': `<script setup lang="ts">const props = defineProps<{ open: boolean; default?: string }>(); const emit = defineEmits(['update:open']); const open = ref(props.open);</script><template><button @click="emit('update:open', !open)">Toggle panel</button><button v-if="props.default" @click="open = true">Use default</button></template>`,
  });
  expect(r.errors).toEqual([]);
  expect(r.names).toEqual(['clear_city', 'toggle_panel', 'use_default', 'use_rome']);
});

test('defineComponent with setup(), and Options API', async () => {
  const r = await analyze({
    ...page(`<Counter /><Old />`, `import Counter from './Counter.vue'; import Old from './Old.vue';`),
    'Counter.vue': `<script lang="ts">import { defineComponent, ref } from 'vue'; export default defineComponent({ props: { start: Number }, setup(props, { emit }) { const n = ref(props.start); const reset = () => { n.value = 0; }; return { n, reset }; } });</script><template><button @click="reset">Reset counter</button></template>`,
    'Old.vue': `<script>export default { data: () => ({ q: '' }), methods: { go() {} } }</script><template><button @click="go">Go now</button></template>`,
  });
  expect(r.names).toEqual(['go_now', 'reset_counter']);
  expect(r.errors).toEqual([expect.stringContaining('Options API')]);
});

test('components and values that need no import', async () => {
  const files = {
    ...page(`<BaseButton @click="add">Add to cart</BaseButton><p>{{ count }}</p>`, `const { count, add } = useCart();`),
    'base/Button.vue': `<template><button><slot /></button></template>`,
    'useCart.ts': `import { ref } from 'vue'; export const useCart = () => { const count = ref(0); const add = () => { count.value++; }; return { count, add }; };`,
  };
  const r = await analyze(files, {}, (root) => ({ components: new Map([['BaseButton', `${root}/src/base/Button.vue`]]), autoImports: new Map([['useCart', { file: `${root}/src/useCart`, name: 'useCart' }]]) }));
  expect(r.coverage.uncovered).toEqual([]);
  expect(r.names).toEqual(['add_to_cart']);
});
