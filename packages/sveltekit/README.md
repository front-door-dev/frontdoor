# @front-door/sveltekit

Compile a SvelteKit app's routes, components and form actions into typed WebMCP tools. The app's own code does not change.

## Setup

```bash
npm install @front-door/sveltekit
```

Add the Vite plugin:

```ts
import { sveltekit } from '@sveltejs/kit/vite';
import { frontdoor } from '@front-door/sveltekit/vite';

export default defineConfig({
  plugins: [frontdoor({ origin: 'https://example.com' }), sveltekit()],
});
```

Then put the provider around the root layout, `src/routes/+layout.svelte`:

```svelte
<script>
  import { FrontdoorProvider } from '@front-door/sveltekit';
  import manifest, { subscribe } from 'virtual:frontdoor/manifest';

  let { children } = $props();
</script>

<FrontdoorProvider {manifest} {subscribe}>{@render children()}</FrontdoorProvider>
```

For the types of the virtual module, add `/// <reference types="@front-door/sveltekit/client" />` to `src/app.d.ts`.

The build publishes `/.well-known/ai-catalog.json`, `/.well-known/frontdoor/manifest.json` and
`frontdoor-coverage.json` with the app's static files, whichever adapter deploys it.

## Plugin options

| Option | Default | |
| --- | --- | --- |
| `origin` | | Public origin, for absolute URLs in the catalog |
| `app` | from `package.json` | Name and description shown to agents |
| `srcDirs` | `['src']` | Folders to read, relative to the Vite root |
| `routesDir` | `src/routes` | Set it when `kit.files.routes` is set |
| `failOnUncovered` | `false` | Fail the build when an interactive element gets no tool |
| `expectedMisses` | | Elements left out on purpose: a list, or a JSON file |
| `coverageReport` | `true` | `false` to leave the report out, or a path to also write it to |
| `strict` | `false` | Fail the build on analysis errors |

## Provider

`<FrontdoorProvider>` registers a WebMCP tool for every action the user can take right now, plus
`frontdoor_state` and `frontdoor_read`, and exposes `window.__frontdoor` for agents without WebMCP. It starts
once the page has hydrated and does nothing on the server.

| Prop | Default | |
| --- | --- | --- |
| `manifest` | fetched from `/.well-known` | The compiled manifest |
| `subscribe` | | Applies manifest changes in dev without a reload |
| `confirm` | built-in dialog | How to ask the user before a guarded action |
| `register` | `true` | Register WebMCP tools |
| `bridge` | `true` | Expose `window.__frontdoor` |
| `onError` | logs to the console | Manifest and registration errors |

`useFrontdoor()` returns reactive `status`, `tools` and `error` to components inside the provider.

## What is read

- **Routes** from `src/routes`: nested layouts, groups, parameters with matchers, optional and rest parameters, and
  `+page@` resets. A page's `<title>` names its route.
- **Markup**: `onclick` and other event attributes, `{#each}` with keys, `{#if}` chains, `bind:value`,
  `bind:checked` and `bind:group`, `<a>` links with `resolve()` or `base`, snippets, callback props, and stores.
- **Forms**: Superforms with a Zod or Valibot schema, from `validators` or from `load`; form actions, with the schema the
  action checks its data with, or else from the controls; and forms with your own `onsubmit`.

Your own button and field components get tools where they are used if they pass their remaining props on to the
element: `let { children, ...rest } = $props()` and `<button {...rest}>`.

Components in the syntax of Svelte 4 (`export let`, `on:click`) are read too. Remote functions (`form()` from
`$app/server`) and markup that needs a preprocessor, such as Pug, are not.

To change what agents see, add `data-frontdoor-ignore` to hide an element or `data-frontdoor-confirm` to ask
the user first.

## Requirements

SvelteKit 2.12 or later, Svelte 5 and Vite 6 or later.
