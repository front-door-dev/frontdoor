# @front-door/vue

## 0.2.0

### Minor Changes

- cf0e84f: Add adapters for Vue 3 and Nuxt.

  - `@front-door/vue`: a Vite plugin that reads Vue Router routes, single-file components with `<script setup>`, component kits, and VeeValidate forms with Zod or Valibot schemas, and `createFrontdoor()` to register the tools.
  - `@front-door/nuxt`: a module that does both for Nuxt, including `pages/`, `layouts/`, auto-imports and server rendering.
  - `@front-door/adapter-kit/vite` is the plugin factory they share.

### Patch Changes

- cf0e77f: New package `@front-door/sveltekit`: a Vite plugin that compiles SvelteKit routes, Svelte 5 components, form actions and Superforms into WebMCP tools, and `<FrontdoorProvider>` to register them.

  The helpers it shares with the Vue adapter moved to `@front-door/adapter-kit`. The Vite plugin of both now tags components before other plugins run, wherever it is in the list.

- 83151ad: Fixes from running the conformance suite on Vue 3 and Nuxt.

  - Zod 3 schemas built by a function (`toTypedSchema(makeSchema(arg))`) are read, also when the function is auto-imported.
  - Links inside `<nav>` give a destination its name before other links to it do.
  - Auto-imported components keep their name, so a `Dialog` is recognized as one.
  - Nuxt pages with an optional parameter (`shop/[[category]].vue`) also count as the page without it, and layouts are named after their role.
  - Generic arrow functions with a trailing comma no longer stop a file from being read.

- Updated dependencies [36b6923]
- Updated dependencies [e82a7f0]
- Updated dependencies [1085a77]
- Updated dependencies [4415d68]
- Updated dependencies [fc0c030]
- Updated dependencies [47f6ab8]
- Updated dependencies [cf0e77f]
- Updated dependencies [0260161]
- Updated dependencies [cf0e84f]
- Updated dependencies [83151ad]
  - @front-door/adapter-kit@0.2.0
  - @front-door/core@0.2.0
