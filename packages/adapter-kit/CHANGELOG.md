# @front-door/adapter-kit

## 0.2.0

### Minor Changes

- 36b6923: Add the build half of the Angular adapter.

  - `@front-door/angular:application` and `@front-door/angular:dev-server` wrap the Angular CLI builders. They tag inline and external templates in memory, serve `virtual:frontdoor/manifest`, and publish `/.well-known/*` and `frontdoor-coverage.json`.
  - Reads standalone and `NgModule` routes, lazy `loadComponent` / `loadChildren`, `@for` / `@if` / `@switch` and `*ngFor` / `*ngIf`, `routerLink`, signals, inputs and outputs, reactive and template-driven forms with their validators, in-house component kits, and Angular Material controls.
  - `@front-door/adapter-kit` holds the part shared by template-based frameworks: templates are lowered to a virtual JSX module, analyzed by `@front-door/compiler`, and the results are mapped back.

- e82a7f0: Angular passes the same conformance suite as React: three full apps and 17 tasks, with every interactive element covered.

  - Components and directives are matched by Angular's own selector rules, including attribute selectors such as `tr[appRow]` and `button[appButton]`.
  - List keys are added everywhere a component is listed, not only at its first use.
  - Class members named like a generated setter (`setAddress()`) or a reserved word (`delete()`, `return`), and SVG elements, no longer stop a file from being analyzed. A file that still can't be analyzed now fails `failOnUncovered`.
  - A form array is required only when its items need input, and swapping two fields no longer makes them optional.

- 1085a77: Add the Angular runtime.

  - `provideFrontdoor({ manifest })` registers tools, `frontdoor_state`, `frontdoor_read` and `window.__frontdoor`, waits for `Router` navigations to finish, and cleans up with the application. `inject(FRONTDOOR)` exposes status, tools and errors as signals.
  - Fills and reads Angular Material controls: input, select, autocomplete, checkbox, slide toggle, radio group and dialog.
  - `startFrontdoor()` in `@front-door/adapter-kit` is the framework-free runtime behind it. Besides `fetch`, it waits for `XMLHttpRequest`, which `HttpClient` uses.

- cf0e84f: Add adapters for Vue 3 and Nuxt.

  - `@front-door/vue`: a Vite plugin that reads Vue Router routes, single-file components with `<script setup>`, component kits, and VeeValidate forms with Zod or Valibot schemas, and `createFrontdoor()` to register the tools.
  - `@front-door/nuxt`: a module that does both for Nuxt, including `pages/`, `layouts/`, auto-imports and server rendering.
  - `@front-door/adapter-kit/vite` is the plugin factory they share.

### Patch Changes

- 4415d68: Support patterns found in most production React apps, with no changes to the app: route paths and links kept in a shared `paths` object, shadcn/ui-style components (`asChild ? Slot : 'button'`), one form component shared by every form (one tool per usage), pop-up triggers from Radix UI, Base UI and Vaul (`open_*` tools), and row actions in table column callbacks.

  The React runtime waits for routers that load data before they change the page and for XMLHttpRequest calls (axios), reports `pending` instead of a redirect when the page has not changed yet, and opens menus that listen for pointerdown. The built-in approval dialog can now be answered while the app has a modal pop-up open.

- fc0c030: - `frontdoor_state` and the bridge list the tools of the most specific route: `/issues/new` is no longer taken for `/issues/:id` when that comes first in the manifest.
  - Setting a slider to a value between two of its steps is an error instead of a silent rounding.
- cf0e77f: New package `@front-door/sveltekit`: a Vite plugin that compiles SvelteKit routes, Svelte 5 components, form actions and Superforms into WebMCP tools, and `<FrontdoorProvider>` to register them.

  The helpers it shares with the Vue adapter moved to `@front-door/adapter-kit`. The Vite plugin of both now tags components before other plugins run, wherever it is in the list.

- 0260161: Fixes from running the conformance suite on SvelteKit.

  - Callback props such as `onrefund` and `onchange` are followed like `onRefund` and `onChange`, so a row button that only opens the page's own confirm dialog no longer asks for approval twice, and tools are not named `onchange_…`.
  - Superforms: a schema kept in a constant of the component (`const schema = buildSchema(1)`) is read, and the values given to `defaults()` make their fields optional.

- 83151ad: Fixes from running the conformance suite on Vue 3 and Nuxt.

  - Zod 3 schemas built by a function (`toTypedSchema(makeSchema(arg))`) are read, also when the function is auto-imported.
  - Links inside `<nav>` give a destination its name before other links to it do.
  - Auto-imported components keep their name, so a `Dialog` is recognized as one.
  - Nuxt pages with an optional parameter (`shop/[[category]].vue`) also count as the page without it, and layouts are named after their role.
  - Generic arrow functions with a trailing comma no longer stop a file from being read.

- Updated dependencies [4415d68]
- Updated dependencies [aa28c4d]
- Updated dependencies [d1a8537]
- Updated dependencies [fc0c030]
- Updated dependencies [47f6ab8]
  - @front-door/compiler@0.2.0
  - @front-door/core@0.2.0
