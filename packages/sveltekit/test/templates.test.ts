import { expect, test } from 'vitest';
import { analyze, page, PAGE } from './helpers';

test('each keys, if chains and state', async () => {
  const r = await analyze(
    page(
      `{#each rows as row, i (row.id)}<li>{row.name} <button onclick={() => remove(row.id)}>Remove</button></li>{:else}<p>None</p>{/each}
{#if rows.length === 0}<button onclick={reload}>Reload</button>
{:else if tab === 'a'}<button onclick={() => (tab = 'b')}>Show billing</button>
{:else}<button onclick={() => (tab = 'a')}>Show account</button>{/if}`,
      `let rows = $state<{ id: string; name: string }[]>([]); let tab = $state('a'); function remove(id: string) {} const reload = () => {};`,
    ),
  );
  expect(r.errors).toEqual([]);
  expect(r.names).toEqual(['reload', 'remove', 'show_account', 'show_billing']);
  expect(r.tagged(PAGE)).toContain('data-fd-key={String(row.id)}');
  expect(r.coverage.uncovered).toEqual([]);
});

test('constant lists give their keys, and bindings make inputs', async () => {
  const r = await analyze(
    page(
      `{#each tabs as t (t.id)}<button onclick={() => (tab = t.id)}>{t.label}</button>{/each}
<label>Max price <input type="number" min="0" max="500" bind:value={max} /></label>
<label><input type="checkbox" bind:checked={() => filters.direct, (v) => (filters.direct = v)} /> Direct only</label>
<label>Sort <select bind:value={sort}><option value="price">Price</option><option value="time">Time</option></select></label>`,
      `const tabs = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]; let tab = $state('a'); let max = $state(100); let filters = $state({ direct: false }); let sort = $state('price');`,
    ),
  );
  expect(r.errors).toEqual([]);
  expect(r.names).toEqual(['choose_tab', 'set_max_price', 'set_sort', 'toggle_direct_only']);
  expect(r.tool('choose_tab')?.inputSchema.properties?.key).toMatchObject({ enum: ['a', 'b'] });
  expect(r.tool('set_max_price')?.inputSchema.properties?.value).toMatchObject({ type: 'number', maximum: 500 });
  expect(r.tool('set_sort')?.inputSchema.properties?.value).toMatchObject({ enum: ['price', 'time'] });
});

test('routes, layouts, titles and links', async () => {
  const r = await analyze({
    'routes/+layout.svelte': `<script>let { children } = $props();</script><nav><a href="/">Home</a><a href="/trips">Trips</a><a href="https://example.com">Blog</a></nav>{@render children()}`,
    'routes/+page.svelte': `<svelte:head><title>Welcome · Wayfare</title></svelte:head><h1>Hi</h1>`,
    'routes/(app)/+layout.svelte': `<script>let { children } = $props();</script><button onclick={() => location.reload()}>Refresh</button>{@render children()}`,
    'routes/(app)/trips/+page.svelte': `<script>import { resolve, base } from '$app/paths'; let { data } = $props();</script>
{#each data.trips as t (t.ref)}<a href={resolve('/(app)/trips/[reference=ref]', { reference: t.ref })}>View trip</a><a href="{base}/shop/{t.ref}">Shop for it</a>{/each}`,
    'routes/(app)/trips/[reference=ref]/+page.svelte': `<p>Trip</p>`,
    'routes/(app)/print/+page@.svelte': `<button onclick={() => print()}>Print page</button>`,
    'routes/shop/[[category]]/+page.svelte': `<p>Shop</p>`,
    'routes/[...rest]/+page.svelte': `<p>Nothing</p>`,
  });
  expect(r.errors).toEqual([]);
  expect(r.manifest.routes.map((x) => x.path)).toEqual(expect.arrayContaining(['/', '/*', '/print', '/shop', '/shop/:category', '/trips', '/trips/:reference']));
  expect(r.manifest.routes.find((x) => x.path === '/')?.title).toBe('Welcome');
  expect(r.tool('go_to_view_trip')?.target).toBe('/trips/:reference');
  expect(r.tool('go_to_shop_for_it')?.target).toBe('/shop/:category');
  expect(r.tool('go_to_trips')?.target).toBe('/trips');
  expect(r.names).not.toContain('go_to_blog');
  expect(r.tool('refresh')?.component).toBe('AppLayout');
  expect(r.tool('print_page')?.routeId).toBe('route:/print');
  expect(r.tagged('routes/(app)/trips/+page.svelte')).toMatch(/<a data-fd-id="fd-\w+" data-fd-key=\{String\(t\.ref\)\}/);
});

test('kit components are tagged where they are used, also through an index file', async () => {
  const r = await analyze({
    ...page(
      `<Button onclick={save}>Save changes</Button><IconButton onclick={close}>Close panel</IconButton><Button href="/help">Help</Button>
<TextField label="Coupon" bind:value={coupon} /><Card.Action onclick={share}>Share</Card.Action>`,
      `import { Button, TextField } from '$lib/ui'; import * as Card from '$lib/card'; import IconButton from '$lib/IconButton.svelte';
let coupon = $state(''); function save() {} function close() {} function share() {}`,
    ),
    'lib/ui/index.ts': `export { default as Button } from './button.svelte'; export { default as TextField } from './text-field.svelte';`,
    'lib/card/index.ts': `import Action from './action.svelte'; export { Action, Action as CardAction };`,
    'lib/card/action.svelte': `<script>let { children, ...rest } = $props();</script><button {...rest}>{@render children()}</button>`,
    'lib/ui/button.svelte': `<script lang="ts">import type { HTMLButtonAttributes } from 'svelte/elements'; let { href, type = 'button', ref = $bindable(null), children, ...restProps }: HTMLButtonAttributes & { href?: string } = $props();</script>
{#if href}<a bind:this={ref} {href} {...restProps}>{@render children?.()}</a>{:else}<button bind:this={ref} {type} {...restProps}>{@render children?.()}</button>{/if}`,
    'lib/IconButton.svelte': `<script>import { Button } from '$lib/ui'; let { children, ...rest } = $props();</script><Button class="icon" {...rest}>{@render children()}</Button>`,
    'lib/ui/text-field.svelte': `<script lang="ts">let { label, value = $bindable(''), ...rest }: { label: string; value?: string } = $props();</script><label>{label} <input bind:value {...rest} /></label>`,
  });
  expect(r.errors).toEqual([]);
  expect(r.names).toEqual(['close_panel', 'go_to_help', 'save_changes', 'set_coupon', 'share']);
  expect(r.tagged(PAGE)).toMatch(/<TextField data-fd-id=/);
  expect(r.tagged(PAGE)).toMatch(/<Card\.Action data-fd-id=/);
  expect(r.tagged('lib/ui/button.svelte')).not.toContain('data-fd-id');
  expect(r.coverage.uncovered).toEqual([]);
});

test('callback props, whole props and list keys across components', async () => {
  const r = await analyze({
    ...page(
      `{#each data.orders as order (order.id)}<OrderCard {order} onrefund={(o) => (target = o)} />{/each}
{#if target}<ConfirmDialog onconfirm={refund} onclose={() => (target = null)} />{/if}<button onclick={() => location.reload()}>Reload</button>`,
      `import OrderCard from '$lib/OrderCard.svelte'; import ConfirmDialog from '$lib/ConfirmDialog.svelte';
let { data } = $props(); let target = $state(null); async function refund() {}`,
    ),
    'lib/OrderCard.svelte': `<script lang="ts">import type { CardProps } from './types'; let props: CardProps = $props(); const total = $derived(props.order.total);</script>
<h3>{total}</h3><button onclick={() => props.onrefund(props.order)}>Refund</button>`,
    'lib/ConfirmDialog.svelte': `<script>let { onconfirm, onclose } = $props();</script><div role="dialog"><button onclick={onconfirm}>Confirm refund</button><button onclick={onclose}>Cancel</button></div>`,
  });
  expect(r.errors).toEqual([]);
  expect(r.names).toEqual(['cancel', 'confirm_refund', 'refund', 'reload']);
  expect(r.tagged('lib/OrderCard.svelte')).toContain('data-fd-key={String(props.order.id)}');
  expect(r.tool('confirm_refund')?.guardrails.confirm).toBe(true);
});

test('snippets are read once, with the key of the list they are rendered in', async () => {
  const r = await analyze({
    ...page(
      `{#snippet row(item)}<li>{item.name}<button onclick={() => (open = item.id)}>Edit</button></li>{/snippet}
{#snippet help()}<button onclick={() => (open = 'help')}>Get help</button>{/snippet}
{#each data.items as x (x.id)}{@render row(x)}{/each}
{@render help()}{#if open}{@render help()}{/if}
<Panel>{#snippet footer()}<button onclick={() => (open = null)}>Dismiss</button>{/snippet}</Panel>`,
      `import Panel from '$lib/Panel.svelte'; let { data } = $props(); let open = $state(null);`,
    ),
    'lib/Panel.svelte': `<script>let { footer } = $props();</script><section>{@render footer?.()}</section>`,
  });
  expect(r.errors).toEqual([]);
  expect(r.names).toEqual(['dismiss', 'edit', 'get_help']);
  expect(r.tagged(PAGE)).toMatch(/<button data-fd-id="fd-\w+" data-fd-key=\{String\(item\.id\)\}/);
});

test('components in the syntax of Svelte 4', async () => {
  const r = await analyze({
    ...page(`<Row on:pick={choose} on:pick label="x" /><button on:click|preventDefault={() => count++}>Add one</button><p>{doubled}</p>`, `import Row from '$lib/Row.svelte'; let count = 0; $: doubled = count * 2; function choose() {}`),
    'lib/Row.svelte': `<script>import { createEventDispatcher } from 'svelte'; export let label; const dispatch = createEventDispatcher();</script><slot /><button on:click={() => dispatch('pick', label)}>Pick row</button>`,
  });
  expect(r.errors).toEqual([]);
  expect(r.names).toEqual(['add_one', 'pick_row']);
});

test('ignored elements, and controls nothing is known about', async () => {
  const r = await analyze(page(`<button data-frontdoor-ignore onclick={() => {}}>Hidden</button><button>Does nothing</button>`));
  expect(r.names).toEqual([]);
  expect(r.coverage.uncovered).toMatchObject([{ element: 'button', line: 5 }]);
});

test('a row button that opens a confirm dialog through a callback prop asks once', async () => {
  const r = await analyze({
    ...page(
      `{#each orders as order (order.id)}<Row {order} onrefund={(value) => (target = value)} />{/each}
<Dialog open={!!target} onclose={() => (target = null)}><button onclick={() => refund(target)}>Confirm refund</button></Dialog>`,
      `import Row from '$lib/Row.svelte'; import Dialog from '$lib/Dialog.svelte'; let { data } = $props(); const orders = $derived(data.orders); let target = $state(null); const refund = (o) => fetch('/refund');`,
    ),
    'lib/Row.svelte': `<script>let { order, onrefund } = $props();</script><p>{order.id} <button onclick={() => onrefund(order)}>Refund order</button></p>`,
    'lib/Dialog.svelte': `<script>let { open, onclose, children } = $props();</script>{#if open}<div role="dialog"><button aria-label="Close" onclick={() => onclose()}>×</button>{@render children()}</div>{/if}`,
    'lib/Pages.svelte': `<script>let { count, onchange } = $props(); const go = (n) => onchange({ onchange: n });</script>{#each Array(count) as _, n (n)}<button onclick={() => onchange(n)}>{n}</button>{/each}<button onclick={() => go(1)}>First</button>`,
  });
  expect(r.errors).toEqual([]);
  expect(r.tool('refund_order')?.guardrails?.confirm).toBe(false);
  expect(r.tool('confirm_refund')?.guardrails?.confirm).toBe(true);
  expect(r.names.filter((n) => n.startsWith('onchange'))).toEqual([]);
});
