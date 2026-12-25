# Support Matrix

Frontdoor claims support for a stack or UI pattern only when it is verified in CI against unmodified applications with build-time coverage checks enabled (`failOnUncovered: true`).

## Stack Support

| Framework & Bundler | Packages | Status | Notes |
| --- | --- | --- | --- |
| **React 18 / 19 + Vite 6 / 7** | `@front-door/vite` + `@front-door/react` | **Supported** | Verified across 3 unmodified conformance apps (17 end-to-end tasks, 178 interactive elements, 0 uncovered misses) |
| **Next.js 15 / 16 (App Router)** | `@front-door/next` + `@front-door/react` | **Supported** | Verified on Next.js 15 across 3 App Router conformance apps with Server Components & Server Actions (17/17 tasks, 178 interactive elements, 0 uncovered misses). On Next.js 16 with Turbopack, checked with a small app only |
| **Next.js (Pages Router)** | `@front-door/next` + `@front-door/react` | **Supported** | `pages/` & `src/pages/` routes, `_app` layout attribution, `next/link`, and `next/router` interactions |
| **React + Webpack 5 / Rsbuild (Rspack)** | `@front-door/unplugin` + `@front-door/react` | **Supported** | Verified with one Webpack 5 app and one Rsbuild app, see [Ecosystem suite](#react-ecosystem-suite). |
| **React + CRACO / Create React App, esbuild, plain Rspack** | `@front-door/unplugin` + `@front-door/react` | **Package tests** | The builds are covered by the tests of `@front-door/unplugin`; the CRACO preset is only checked for how it extends the Webpack config |
| **React Router v7 Framework Mode** | `@front-door/vite` + `@front-door/react` | **Supported** | Verified with one server-rendered app, see [Ecosystem suite](#react-ecosystem-suite). Reads `app/routes.ts` (`index` / `route` / `layout` / `prefix`), `<Form>`, `<fetcher.Form>` and the schema an `action` / `clientAction` checks its data with |
| **Remix v2** | `@front-door/vite` + `@front-door/react` | **Package tests** | Flat-file `app/routes/*.tsx` conventions; there is no conformance app for it yet |
| **React + TanStack Router** | `@front-door/vite` / `@front-door/unplugin` + `@front-door/react` | **Supported** | File-based routes are verified with one app, see [Ecosystem suite](#react-ecosystem-suite); code-based routes (`createRoute`) by package tests. Reads `$param`, `_layout`, `(group)` and `$` segments, `<Link to params>`, and `validateSearch` schemas |
| **Framework-neutral React AST core** | `@front-door/compiler` | **Supported** | Powers `@front-door/vite`, `@front-door/next`, `@front-door/unplugin`, and custom bundler integrations (`analyzeProject`, `applyInjections`) |
| **Angular 21 (Angular CLI)** | `@front-door/angular` | **Supported** | Verified across the same 3 conformance apps written in idiomatic Angular (17 end-to-end tasks, 176 interactive elements, 0 uncovered misses). See [Supported Angular Patterns](#supported-angular-patterns) |
| **Vue 3.5 + Vite 7** | `@front-door/vue` | **Supported** | Verified across the same 3 conformance apps written in idiomatic Vue (17 end-to-end tasks, 176 interactive elements, 0 uncovered misses). See [Supported Vue and Nuxt Patterns](#supported-vue-and-nuxt-patterns) |
| **Nuxt 4 (Vite builder)** | `@front-door/nuxt` | **Supported** | Verified across the same 3 conformance apps written as Nuxt apps with `ssr: false` (17 end-to-end tasks, 176 interactive elements, 0 uncovered misses). Server rendering is covered by package tests only |
| **SvelteKit 2 + Svelte 5 (Vite 7)** | `@front-door/sveltekit` | **Supported** | Verified across the same 3 conformance apps written as SvelteKit apps with `ssr = false` (17 end-to-end tasks, 177 interactive elements, 0 uncovered misses). Server rendering is covered by package tests only. See [Supported SvelteKit Patterns](#supported-sveltekit-patterns) |

---

## Supported React & Next.js Patterns

### Routing & Navigation

| Pattern | React + Vite | Next.js (`@front-door/next`) | How Frontdoor handles it |
| --- | --- | --- | --- |
| React Router v6 / v7 (`createBrowserRouter`, `createHashRouter`, `<Routes>/<Route>`) | **Supported** | — | Extracts static, dynamic (`:id`), catch-all (`*`), and nested layout routes |
| React Router v7 Framework Mode (`app/routes.ts`) | **Supported** | — | Extracts `index`, `route`, `layout`, and `prefix` entries |
| Remix v2 (`app/routes/*.tsx`) | **Package tests** | — | Flat-file names: `_index`, `orders.$id`, `orders_.export`, `_auth.account`, and `docs.$`, with nested layouts |
| TanStack Router (`createFileRoute` / `createLazyFileRoute`, `createRootRoute` / `createRoute`) | **Supported** (code-based: package tests) | — | Normalizes `$param` → `:param`, `$` → `*`, and drops `_layout` and `(group)` segments; merges `validateSearch` schemas as optional query parameters on `navigate` tools |
| Next.js App Router (`app/` & `src/app/` layouts, `(groups)`, `[param]`, `[...slug]`, `@slots`) | — | **Supported** | Walks ancestor `layout.tsx` chains, strips route groups, ignores `loading`/`error`/`@slot` files, reads `metadata` |
| Next.js Pages Router (`pages/` & `src/pages/`, `_app`, `[param]`, `[[...slug]]`) | — | **Supported** | Extracts page hierarchy with `_app` as global layout wrapper; ignores `api/*` and `_document` |
| `React.lazy()` + `<Suspense>` & RSC flight streaming | **Supported** | **Supported** | Resolves lazy modules statically; runtime waits for Suspense skeletons, `aria-busy`, and in-flight RSC `fetch` calls |
| Auth-guarded wrapper components (`<RequireAuth>`) | **Supported** | **Supported** | Sees through wrapper elements to attribute actions to the underlying route; reports `expected` and `redirected` URLs |
| `<Link to>`, `<NavLink to>`, `next/link` `<Link href>`, and internal `<a href="/...">` | **Supported** | **Supported** | Emits `navigate` tools (prioritizing `<nav>` links over brand logos, deduping identical destinations, keying per-item list links) |
| Paths kept in a shared object (`path: paths.app.orders.path`, `to={paths.app.order.getHref(id)}`) | **Supported** | **Package tests** | Follows constants, nested `as const` objects, enums and one-line path helpers across files. Link menus built at run time (`items.map((i) => <NavLink to={i.to}>)`) become one tool keyed by item |

### Forms & Validation

| Pattern | React + Vite | Next.js (`@front-door/next`) | How Frontdoor handles it |
| --- | --- | --- | --- |
| **React Hook Form + Zod (`zodResolver`)** | **Supported** | **Supported** | Evaluates or statically compiles cross-file Zod schemas and schema factories (`makeSchema(arg)`) into JSON Schema |
| **Next.js Server Actions (`<form action={fn}>`, `useActionState`, `.bind()`)** | **Supported** (React 19) | **Supported** | Traces `useActionState(serverFn, init)` and `.bind()` to the `'use server'` function, compiles its Zod `.parse`/`.safeParse` or form controls into JSON Schema, waits for pending transitions, and captures `useActionState` `role="alert"` errors |
| **`useForm({ defaultValues })` & JSX `defaultValue` prefills** | **Supported** | **Supported** | Static defaults populate JSON Schema `default` and mark fields optional; dynamic edit-record prefills (`defaultValue={user.role}`) are marked optional automatically |
| **One form component shared by the app (`<Form schema={…} onSubmit={…}>`)** | **Supported** | **Package tests** | Each place the component is used is its own tool, with that place's schema and values. A submit button outside the form (`form="id"`) names it; behind a generic label such as "Submit", the form's `id` does |
| **Field arrays (`useFieldArray`)** | **Supported** | **Supported** | Nested arrays of objects flatten automatically to dot-indexed names (`travelers.0.firstName`) |
| **`Controller` comboboxes & typeaheads** | **Supported** | **Supported** | Runtime types into the labelled `[role="combobox"]` input, waits for `[role="option"]` items, and clicks the best match |
| **Plain controlled forms (`useState` + `onSubmit`, no form library)** | **Supported** | **Supported** | Infers typed JSON Schema from native and component-kit `<input>`, `<select>`, `<textarea>`, radio groups, checkboxes, `.map()` option lists, and HTML constraints |
| **Search typeahead forms (`<form role="search">`)** | **Supported** | **Supported** | Named `search` automatically with typed search query parameter and free-text submission |
| **Valibot, ArkType & Standard Schema v1 (`valibotResolver`, `arktypeResolver`, `standardSchemaResolver`)** | **Supported** (Standard Schema: package tests) | **Package tests** | Build-time `~standard.jsonSchema` / `toJsonSchema()` evaluator plus static Valibot (`v.object`, `v.pipe`, `v.picklist`, `v.variant`, `v.optional`) and ArkType (`type({...})`, DSL bounds/defaults/unions) AST compilers |
| **Formik + Yup (`<Formik>`, `<Form>`, `<Field>`, `useFormik`, `yupResolver`)** | **Supported** (`useFormik`; the rest: package tests) | **Package tests** | Compiles `yup.object` / `.shape()` constraints (optional-by-default unless `.required()`, `.oneOf`, `.email`, `.min`/`.max`, `.matches`, `.default`) merged with `initialValues` |
| **TanStack Form (`useForm`, `<form.Field>`, `validators`)** | **Supported** | **Package tests** | Extracts `defaultValues`, form-level `validators` (`onSubmit`/`onChange`/`onBlur`), and field-level `<form.Field name="..." validators={...}>` schemas |
| **Remix / React Router `<Form>` & `<fetcher.Form>` (`useFetcher`)** | **Supported** | — | Compiles Zod, Valibot, ArkType, or Yup schemas parsed inside exported route `action` / `clientAction` functions and merges with JSX controls. Hidden fields are left to the page |

### Interactive Controls, Lists & Component Kits

| Pattern | Status | How Frontdoor handles it |
| --- | --- | --- |
| **In-house component kits (`<Button>`, `<TextField>`, `<SelectField>`, `<Checkbox>`)** | **Supported** | Automatically detects components that spread props (`{...props}`) onto a single native interactive element and injects `data-fd-id` at usage sites |
| **shadcn/ui-style kits (`const Comp = asChild ? Slot : 'button'`), styled router links** | **Supported** | The component is seen as the element it renders by default; with `asChild`, the child is the action |
| **Pop-up triggers from Radix UI, Base UI and Vaul (`<DialogTrigger asChild>`, `<ConfirmDialog trigger={<Button/>}>`)** | **Supported** | Become `open_*` tools and never ask for confirmation, since they only show the pop-up; the button inside it does. Tooltip, hover card, context menu, select and tabs triggers are left out |
| **Table columns and render callbacks (`cell: ({ row }) => …`, `renderItem`)** | **Supported** | Keyed by the item id the cell uses (`row.original.id`), also inside pop-ups that are rendered outside the row |
| **List items & table rows (`items.map(...)`, derived `.filter/.map` chains)** | **Supported** | Injects `data-fd-key` (carrying keys into child item/row components even when props aren't spread onto the wrapper), extracts static `enum` keys when known, and includes full card/row text in `frontdoor_state` |
| **Standalone `onChange` controls** | **Supported** | Checkboxes (`toggle_*`), radios (`choose_*`), selects, number/range sliders, and standalone comboboxes (`set_*`) |
| **Role-less clickable elements (`<div onClick>` swatches & size tiles)** | **Supported** | Exposed when labelled (`title`, `aria-label`, static text) or keyed inside a `.map()` list; unlabelled non-list wrappers are ignored and flagged in `frontdoor-coverage.json` |
| **Radix UI / shadcn/ui** | **Supported** | `Select`, `Checkbox`, `Switch`, `RadioGroup`, `Tabs`, `Slider`, `DropdownMenu` and `AlertDialog`, used directly or through local shadcn-style wrappers |
| **MUI** | **Supported** | `Select`, `Tabs`, `Slider`, `Switch` and `TextField` (also with `select`) |
| **Headless UI, React Aria Components** | **Supported** | Headless UI `Listbox` and `Switch`; React Aria `Select`, `Tabs` and `Switch`. Their other controls are recognized but not verified in a conformance app |
| **Opaque third-party portal widgets that neither match known UI kits nor forward `data-*` props** | **Workaround** | Flagged in `frontdoor-coverage.json`; wrap in a thin prop-forwarding component or list in `expectedMisses` |

### Reading Page State, Guardrails & Build Coverage

| Capability | Status | Details |
| --- | --- | --- |
| `frontdoor_state` (`window.__frontdoor.getState()`) | **Supported** | Compact structured snapshot of current route, live tools, headings, alert/status messages, keyed list/row items (with shared-row text deduplication), disabled tools, and form errors |
| `frontdoor_read` (`window.__frontdoor.read({ section?, maxChars? })`) | **Supported** | Read-only prose extractor for policies, product descriptions, modals, and tables (prioritizes open `[role="dialog"]`, `<main>`, `<article>`, excluding nav/footer noise) |
| Automatic & explicit human confirmation guardrails | **Supported** | Auto-guards payment forms and destructive/financial actions (`pay`, `refund`, `cancel`, `delete`, `deactivate`); skips double-guarding opener buttons that only open the app's own confirm dialog; responsive down to 320px viewports |
| Build coverage report (`frontdoor-coverage.json`) | **Supported** | Lists covered, `data-frontdoor-ignore`d, `expectedMisses`, and uncovered interactive elements; `failOnUncovered: true` enforces 100% coverage in CI |

---

## Supported Angular Patterns

Reading page state, guardrails and build coverage work as described above. What differs is how the app is read:

| Pattern | Status | How Frontdoor handles it |
| --- | --- | --- |
| Angular CLI builds (`@angular/build`) and `ng serve` | **Supported** | `@front-door/angular:application` and `:dev-server` wrap the CLI builders and tag templates in memory; no source file changes |
| Angular Router: `provideRouter`, `RouterModule.forRoot`, nested routes, `loadComponent` / `loadChildren`, guards, redirects | **Supported** | Extracts the route tree; the runtime waits for guards and lazy pages before it reports a result |
| Inline and external templates; `@if` / `@for` / `@switch`, `*ngIf` / `*ngFor` with `trackBy` | **Supported** | `track` expressions become list keys, also when the row is a component or an attribute-selector component (`<tr appRow>`) |
| Signals, `input()` / `output()` / `model()`, and decorator-based inputs and outputs | **Supported** | Handlers are followed through component outputs |
| Reactive Forms: `FormBuilder`, `FormGroup`, nested groups, `FormArray`, built-in `Validators` | **Supported** | Become a typed input schema with required fields, formats, limits and defaults. Custom validators run in the app and their messages are returned to the agent |
| Template-driven forms (`ngModel`) and plain signal forms | **Supported** | Schema from the native controls and their HTML constraints |
| Custom controls (`ControlValueAccessor`), component kits (`<app-button>`, `button[appButton]`) | **Supported** | A component wrapping one native control stands for that control |
| Angular Material: input, select, autocomplete, checkbox, slide toggle, radio, dialog | **Supported** | Filled and read through their accessible controls; covered by package tests rather than a conformance app |
| Component members inherited from a base class | **Not yet** | Declare inputs and outputs on the component itself |
| Server-side rendering | **Untested** | `provideFrontdoor()` does nothing on the server; there is no conformance app for it yet |
| Webpack-based builders (`@angular-devkit/build-angular`), Signal Forms | **Not yet** | |

---

## Supported Vue and Nuxt Patterns

Reading page state, guardrails and build coverage work as described above. What differs is how the app is read:

| Pattern | Status | How Frontdoor handles it |
| --- | --- | --- |
| Vue Router: `createRouter({ routes })`, nested and lazy routes, redirects, named routes, navigation guards | **Supported** | Extracts the route tree; the runtime waits for guards and lazy pages before it reports a result |
| Nuxt `pages/` (dynamic, optional and catch-all segments), `layouts/`, `definePageMeta`, `<NuxtLink>` | **Supported** | Read from what Nuxt itself resolves |
| Nuxt auto-imports: components, composables, utils | **Supported** | Followed to their source files |
| Single-file components with `<script setup>` or `setup()`; `v-for` with `:key`, `v-if` chains, slots, `<Teleport>` | **Supported** | `:key` expressions become list keys, also when the row is a component |
| `defineProps`, `defineEmits`, `defineModel`, `ref` / `reactive` / `computed` | **Supported** | Handlers are followed through emitted events and `v-model` |
| VeeValidate with Zod 3 or Valibot (`toTypedSchema`), including schema factories and `useFieldArray` | **Supported** | Become a typed input schema with required fields, formats, limits and defaults. Refinements run in the app and their messages are returned to the agent |
| Plain forms (`v-model` + `@submit`) | **Supported** | Schema from the native controls and their HTML constraints |
| Component kits (`<Button>`, `<TextField>`) through attribute fallthrough or `v-bind="$attrs"` | **Supported** | A component wrapping one native control stands for that control |
| Nuxt server rendering | **Package tests** | Templates are tagged alike for server and client, and tools start after hydration; there is no conformance app for it yet |
| Options API components | **Partial** | Tools come from the template; what `data` and `methods` say is not used |
| Pug templates, Nuxt with webpack or Rspack | **Not yet** | |

---

## Supported SvelteKit Patterns

Reading page state, guardrails and build coverage work as described above. What differs is how the app is read:

| Pattern | Status | How Frontdoor handles it |
| --- | --- | --- |
| `src/routes`: nested layouts, `(groups)`, `[param]`, `[[optional]]` and `[...rest]` segments, redirects in `load` | **Supported** | Extracts the route tree; the runtime waits for `load` functions before it reports a result |
| Svelte 5 components: `$props`, `$state`, `$derived`, `$bindable`, snippets, callback props | **Supported** | Handlers are followed through callback props and `bind:` |
| `{#each}` with keys, `{#if}` chains, `bind:value` / `bind:checked` / `bind:group`, function bindings | **Supported** | `{#each}` keys become list keys, also when the row is a component |
| Superforms with Zod or Valibot, on the client or from `load`, including nested data and arrays | **Supported** | Become a typed input schema with required fields, formats, limits and defaults. Refinements run in the app and their messages are returned to the agent |
| Plain forms (`onsubmit`) | **Supported** | Schema from the native controls and their HTML constraints |
| Form actions (`method="POST"`, `use:enhance`, `formaction`) | **Package tests** | Schema from the one the action checks its data with, or else from the controls |
| Component kits (`<Button>`, `<TextField>`) that spread their remaining props on the control | **Supported** | A component wrapping one native control stands for that control |
| Server rendering | **Package tests** | Templates are tagged alike for server and client, and tools start after hydration; there is no conformance app for it yet |
| Svelte 4 syntax (`export let`, `on:click`, `createEventDispatcher`) | **Package tests** | |
| Component kits that don't pass their remaining props on | **Partial** | The control is a tool where it is defined, not where it is used |
| Remote functions (`form()` from `$app/server`), Pug and other markup preprocessors, `kit.paths.base` in route paths | **Not yet** | |

---

## Conformance & Benchmark Numbers

### React + Vite Conformance Suite (3 Unmodified Apps)

Every app below adds Frontdoor using only `frontdoor()` in `vite.config.ts` and `<FrontdoorProvider>` in `main.tsx` (zero `data-frontdoor-*` attributes in application source), builds with `failOnUncovered: true`, and runs end-to-end tasks in Chromium strictly through generated tools:

| App | Domain & UI Patterns | Tasks Passed | Interactive Coverage | Tool Calls (Errors) | Human Approvals | Est. Payload Tokens |
| --- | --- | --- | --- | --- | --- | --- |
| **Wayfare** | Multi-step flight booking: RHF + Zod schema factory, `Controller` airport typeahead, popover steppers, seat map, auth redirect, trip cancellation modal, fare rules | **7 / 7 (100%)** | **68 covered, 0 uncovered** | 41 (0) | 4 / 4 exact | 9,216 (~1,317 / task) |
| **Tidewear Shop** | E-commerce catalogue: search typeahead, role-less `<div onClick>` colour/size swatches, Facet filters, bag steppers, plain `useState` checkout with helper-spread fields | **5 / 5 (100%)** | **69 covered, 0 uncovered** | 48 (0) | 2 / 2 exact | 9,037 (~1,807 / task) |
| **Northstar Admin** | Back-office SaaS: sortable/filterable/paginated tables, RHF + Zod edit modal (`useFieldArray`), bulk select + confirm dialog, order refund dialog, inline cell rename, ticket pagination | **5 / 5 (100%)** | **41 covered, 0 uncovered** | 27 (0) | 2 / 2 exact | 5,113 (~1,023 / task) |
| **Total** | | **17 / 17 (100%)** | **178 covered, 0 uncovered** | **116 (0)** | **8 / 8 exact** | **23,366** |

### Next.js 15 App Router Conformance Suite (3 Apps — Server Components + Server Actions)

Every app below wraps `next.config.mjs` with `withFrontdoor(..., { failOnUncovered: true })`, mounts `<FrontdoorProvider>` from `@front-door/next/client` once in `app/providers.tsx` (zero `data-frontdoor-*` attributes in application source), uses React Server Components for routes/content and `'use server'` Server Actions (`useActionState`) for checkout and record editing, and passes the identical 17 end-to-end tasks in Chromium against `next start`:

| App | Domain & Next.js App Router Patterns | Tasks Passed | Interactive Coverage | Tool Calls (Errors) | Human Approvals | Est. Payload Tokens |
| --- | --- | --- | --- | --- | --- | --- |
| **Wayfare (Next.js)** | App Router layouts, Server Component fare-rules (`frontdoor_read`), `next/link`, `next/navigation`, RHF + Zod multi-step booking, auth redirect | **7 / 7 (100%)** | **68 covered, 0 uncovered** | 41 (0) | 4 / 4 exact | 9,043 (~1,292 / task) |
| **Tidewear Shop (Next.js)** | App Router dynamic segments (`[category]`, `[slug]`, `[id]`), Server Component help docs, `'use server'` + `useActionState` checkout form with Zod validation | **5 / 5 (100%)** | **69 covered, 0 uncovered** | 48 (0) | 2 / 2 exact | 9,050 (~1,810 / task) |
| **Northstar Admin (Next.js)** | App Router `(dashboard)` route group, `'use server'` + `useActionState` user edit modal with dynamic record prefills, bulk actions, inline cell edit | **5 / 5 (100%)** | **41 covered, 0 uncovered** | 27 (0) | 2 / 2 exact | 5,172 (~1,034 / task) |
| **Total** | | **17 / 17 (100%)** | **178 covered, 0 uncovered** | **116 (0)** | **8 / 8 exact** | **23,265** |

### React Ecosystem Suite

Three smaller apps cover the libraries and bundlers the apps above don't use. Each has tasks of its own, runs in Chromium against the real libraries, and builds with `failOnUncovered: true`. The errors are deliberate: the tasks also check that a value the app can't take is refused rather than reported as done.

| App | Stack | Tasks Passed | Interactive Coverage | Tool Calls (Expected Errors) | Human Approvals |
| --- | --- | --- | --- | --- | --- |
| **Relay** | Rsbuild 2, TanStack Router (file-based) and TanStack Form, Valibot, shadcn-style Radix UI | **6 / 6 (100%)** | **20 covered, 0 uncovered** | 20 (4) | 1 / 1 exact |
| **Depot** | React Router 7 framework mode with server rendering, Zod and Valibot in route actions | **3 / 3 (100%)** | **9 covered, 0 uncovered** | 11 (2) | 2 / 2 exact |
| **Atlas** | Webpack 5, Formik + Yup, React Hook Form + ArkType, MUI, Headless UI, React Aria Components | **5 / 5 (100%)** | **16 covered, 0 uncovered** | 16 (3) | 0 / 0 exact |

### Angular Conformance Suite

The same three apps, rewritten with standalone components, signals, Reactive Forms and Angular Router, run the same tasks with the same tool calls. Frontdoor is added with the two builders in `angular.json` and `provideFrontdoor()` in `main.ts`:

| App | Tasks Passed | Interactive Coverage | Tool Calls (Errors) | Human Approvals | Est. Payload Tokens |
| --- | --- | --- | --- | --- | --- |
| **Wayfare** | **7 / 7 (100%)** | **67 covered, 0 uncovered** | 41 (0) | 4 / 4 exact | 9,093 |
| **Tidewear Shop** | **5 / 5 (100%)** | **68 covered, 0 uncovered** | 48 (0) | 2 / 2 exact | 8,675 |
| **Northstar Admin** | **5 / 5 (100%)** | **41 covered, 0 uncovered** | 27 (0) | 2 / 2 exact | 5,109 |
| **Total** | **17 / 17 (100%)** | **176 covered, 0 uncovered** | **116 (0)** | **8 / 8 exact** | **22,877** |

### Vue 3 Conformance Suite

The same three apps, rewritten with `<script setup>`, Vue Router, TanStack Query and VeeValidate. Frontdoor is added with `frontdoor()` in `vite.config.ts` and `createFrontdoor()` in `main.ts`:

| App | Tasks Passed | Interactive Coverage | Tool Calls (Errors) | Human Approvals | Est. Payload Tokens |
| --- | --- | --- | --- | --- | --- |
| **Wayfare** | **7 / 7 (100%)** | **67 covered, 0 uncovered** | 41 (0) | 4 / 4 exact | 9,063 |
| **Tidewear Shop** | **5 / 5 (100%)** | **68 covered, 0 uncovered** | 48 (0) | 2 / 2 exact | 9,032 |
| **Northstar Admin** | **5 / 5 (100%)** | **41 covered, 0 uncovered** | 27 (0) | 2 / 2 exact | 5,109 |
| **Total** | **17 / 17 (100%)** | **176 covered, 0 uncovered** | **116 (0)** | **8 / 8 exact** | **23,204** |

### Nuxt Conformance Suite

The same three apps with file-based pages, layouts and auto-imports. Frontdoor is added with one line in `modules`. They run with `ssr: false`, because their mock backend is a service worker:

| App | Tasks Passed | Interactive Coverage | Tool Calls (Errors) | Human Approvals | Est. Payload Tokens |
| --- | --- | --- | --- | --- | --- |
| **Wayfare** | **7 / 7 (100%)** | **67 covered, 0 uncovered** | 41 (0) | 4 / 4 exact | 9,008 |
| **Tidewear Shop** | **5 / 5 (100%)** | **68 covered, 0 uncovered** | 48 (0) | 2 / 2 exact | 8,954 |
| **Northstar Admin** | **5 / 5 (100%)** | **41 covered, 0 uncovered** | 27 (0) | 2 / 2 exact | 5,109 |
| **Total** | **17 / 17 (100%)** | **176 covered, 0 uncovered** | **116 (0)** | **8 / 8 exact** | **23,071** |

### SvelteKit Conformance Suite

The same three apps with runes, file-based routes, TanStack Query and Superforms. Frontdoor is added with `frontdoor()` in `vite.config.ts` and `<FrontdoorProvider>` in the root layout. They run with `ssr = false`, because their mock backend is a service worker:

| App | Tasks Passed | Interactive Coverage | Tool Calls (Errors) | Human Approvals | Est. Payload Tokens |
| --- | --- | --- | --- | --- | --- |
| **Wayfare** | **7 / 7 (100%)** | **68 covered, 0 uncovered** | 41 (0) | 4 / 4 exact | 9,142 |
| **Tidewear Shop** | **5 / 5 (100%)** | **68 covered, 0 uncovered** | 48 (0) | 2 / 2 exact | 9,142 |
| **Northstar Admin** | **5 / 5 (100%)** | **41 covered, 0 uncovered** | 27 (0) | 2 / 2 exact | 5,188 |
| **Total** | **17 / 17 (100%)** | **177 covered, 0 uncovered** | **116 (0)** | **8 / 8 exact** | **23,472** |

### Token Cost vs Scraping Baselines (`@front-door/bench`, SkyBook)

Measured across 3 booking tasks with the same agent loop and prompt (`pnpm bench`, scripted reproducible run, tokens estimated at `chars / 4`):

| Host Observation Mode | Median Total Tokens (3 Tasks) | Relative Cost | Median Turns | Task Success |
| --- | --- | --- | --- | --- |
| **Frontdoor typed tools + state diffs** | **25,374** | **1.0×** | **9** | **100%** |
| **Accessibility tree (`ariaSnapshot`)** | 331,655 | **13.1×** | 24 | 100% |
| **Cleaned HTML** | 692,000 | **27.3×** | 24 | 100% |
