# @front-door/react

## 0.2.0

### Minor Changes

- 4415d68: Support patterns found in most production React apps, with no changes to the app: route paths and links kept in a shared `paths` object, shadcn/ui-style components (`asChild ? Slot : 'button'`), one form component shared by every form (one tool per usage), pop-up triggers from Radix UI, Base UI and Vaul (`open_*` tools), and row actions in table column callbacks.

  The React runtime waits for routers that load data before they change the page and for XMLHttpRequest calls (axios), reports `pending` instead of a redirect when the page has not changed yet, and opens menus that listen for pointerdown. The built-in approval dialog can now be answered while the app has a modal pop-up open.

- fc0c030: Support the wider React ecosystem.

  - Routes from TanStack Router (file-based and code-based), React Router framework mode (`app/routes.ts`) and Remix flat files. `validateSearch` schemas become optional parameters of the navigation tools.
  - Form schemas from Formik with Yup, TanStack Form, Valibot, ArkType and Standard Schema, and from the schema a route `action` parses its data with. Hidden fields are left to the page.
  - Selects, switches, checkboxes, radio groups, tabs, sliders, menus and dialogs from Radix UI / shadcn, MUI, Headless UI and React Aria Components.
  - A control that belongs to a form library no longer gets a tool of its own next to the form's.

- 47f6ab8: Add `frontdoor_read` built-in page reader tool, card/row context and checkbox labels in `frontdoor_state`, redirect reporting (`expected` / `redirected`), async post-action navigation settling, and narrow-screen mobile layout fixes for the confirmation dialog.
- e0f2381: Compile typed input schemas for plain `useState` + `onSubmit` forms and `role="search"` typeahead forms, skip duplicate auto-guards on dialog openers, apply RHF `defaultValues` to schemas + fill popover steppers, disambiguate generic tool names with component context, and emit `frontdoor-coverage.json` with `failOnUncovered`.

### Patch Changes

- aa28c4d: Support lazy named-export routes (`.then(m => ({ default: m.Page }))`), parent-dialog state opener props on table row components, pre-populated dynamic `defaultValues` optionality in edit modals, `<Suspense>`/skeleton settling in `waitForSettle`, empty-label table checkbox row resolution, and letter-digit camelCase field matching (`addressLine1`).
- fc0c030: - `frontdoor_state` and the bridge list the tools of the most specific route: `/issues/new` is no longer taken for `/issues/:id` when that comes first in the manifest.
  - Setting a slider to a value between two of its steps is an error instead of a silent rounding.
- fc0c030: Wait for the new page on slow devices. A tool that changes the page no longer reports back while the router is still loading it, before its code has arrived, or while React is still rendering it.
- Updated dependencies [47f6ab8]
  - @front-door/core@0.2.0

## 0.1.0

### Minor Changes

- a473003: First alpha. `@front-door/vite` compiles React Router routes, React Hook Form + Zod forms and
  interactive handlers into the Frontdoor manifest, emits `/.well-known/ai-catalog.json` and
  tags elements with `data-fd-id`. `@front-door/react` registers them as WebMCP tools as
  components mount, executes them deterministically with confirm/ignore guardrails, returns
  compact state diffs, and exposes a headless `window.__frontdoor` bridge.

### Patch Changes

- Updated dependencies [a719b0a]
- Updated dependencies [f26c9f0]
  - @front-door/core@0.1.0
