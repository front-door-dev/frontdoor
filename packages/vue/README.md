# @front-door/vue

Compile a Vue 3 app's routes, single-file components and forms into typed WebMCP tools. The app's own code does not change.

Using Nuxt? Install [`@front-door/nuxt`](../nuxt) instead.

## Setup

```bash
npm install @front-door/vue
```

Add the Vite plugin:

```ts
import vue from '@vitejs/plugin-vue';
import { frontdoor } from '@front-door/vue/vite';

export default defineConfig({
  plugins: [vue(), frontdoor({ origin: 'https://example.com' })],
});
```

Then install the runtime with the app, after the router:

```ts
import { createFrontdoor } from '@front-door/vue';
import manifest, { subscribe } from 'virtual:frontdoor/manifest';

createApp(App).use(router).use(createFrontdoor({ manifest, subscribe })).mount('#app');
```

For the types of the virtual module, add `/// <reference types="@front-door/vue/client" />` to a `.d.ts` file
in `src`.

The build publishes `/.well-known/ai-catalog.json`, `/.well-known/frontdoor/manifest.json` and
`frontdoor-coverage.json` with the app.

## Plugin options

| Option | Default | |
| --- | --- | --- |
| `origin` | | Public origin, for absolute URLs in the catalog |
| `app` | from `package.json` | Name and description shown to agents |
| `srcDirs` | `['src']` | Folders to read, relative to the Vite root |
| `failOnUncovered` | `false` | Fail the build when an interactive element gets no tool |
| `expectedMisses` | | Elements left out on purpose: a list, or a JSON file |
| `coverageReport` | `true` | `false` to leave the report out, or a path to also write it to |
| `strict` | `false` | Fail the build on analysis errors |

## Runtime

`createFrontdoor()` registers a WebMCP tool for every action the user can take right now, plus
`frontdoor_state` and `frontdoor_read`, and exposes `window.__frontdoor` for agents without WebMCP. It does
nothing during server rendering.

| Option | Default | |
| --- | --- | --- |
| `manifest` | fetched from `/.well-known` | The compiled manifest |
| `subscribe` | | Applies manifest changes in dev without a reload |
| `router` | the one installed with `app.use(router)` | Awaited after navigations |
| `after` | | A promise to wait for before starting, such as hydration |
| `confirm` | built-in dialog | How to ask the user before a guarded action |
| `register` | `true` | Register WebMCP tools |
| `bridge` | `true` | Expose `window.__frontdoor` |
| `onError` | logs to the console | Manifest and registration errors |

`useFrontdoor()` returns reactive `status`, `tools` and `error`.

## What is read

- **Routes** from `createRouter({ routes })`: nested and lazy routes, redirects, named routes and param patterns.
- **Templates**: `@click` and `@submit`, `v-for` with `:key`, `v-if` chains, `v-model`, `<RouterLink>`, slots,
  `defineProps`, `defineEmits` and `defineModel`, and your own component kit.
- **Forms**: VeeValidate (`useForm`, `defineField`, `useField`, `<Form>`, `<Field>`) with a Zod or Valibot schema, and
  plain forms from their controls.

Components written with the Options API get tools from their template, but what `data` and `methods` say about them is
not used. Pug templates are not read.

To change what agents see, add `data-frontdoor-ignore` to hide an element or `data-frontdoor-confirm` to ask
the user first.

## Requirements

Vue 3.4 or later and Vite 6 or later.
