# @front-door/nuxt

Compile a Nuxt app's pages, components and forms into typed WebMCP tools. The app's own code does not change.

## Setup

```bash
npm install @front-door/nuxt
```

```ts
export default defineNuxtConfig({
  modules: ['@front-door/nuxt'],
  frontdoor: { origin: 'https://example.com' },
});
```

That is all. The module tags templates for the server and the client alike, starts the runtime once the page has
hydrated, and publishes `/.well-known/ai-catalog.json`, `/.well-known/frontdoor/manifest.json` and
`frontdoor-coverage.json` as public files. In dev they are served live.

It reads what Nuxt adds to a Vue app: file-based `pages/` with nested and dynamic routes, `layouts/`, auto-imported
components, composables and utils, `<NuxtLink>`, and `title` and `layout` from `definePageMeta()`.

The `frontdoor` options are the plugin options of [`@front-door/vue`](../vue#plugin-options). `srcDirs` defaults to
Nuxt's source folder. `useFrontdoor()` can be imported from `@front-door/vue`.

## Requirements

Nuxt 4 with its Vite builder.
