# @front-door/compiler

## 0.2.0

### Minor Changes

- 4415d68: Support patterns found in most production React apps, with no changes to the app: route paths and links kept in a shared `paths` object, shadcn/ui-style components (`asChild ? Slot : 'button'`), one form component shared by every form (one tool per usage), pop-up triggers from Radix UI, Base UI and Vaul (`open_*` tools), and row actions in table column callbacks.

  The React runtime waits for routers that load data before they change the page and for XMLHttpRequest calls (axios), reports `pending` instead of a redirect when the page has not changed yet, and opens menus that listen for pointerdown. The built-in approval dialog can now be answered while the app has a modal pop-up open.

- d1a8537: Extract the framework-neutral React and JSX compiler core into `@front-door/compiler` (including `applyInjections`, Next.js App Router route scanning, `next/link`, and `<form action={fn}>` extraction), leaving `@front-door/vite` as a thin Vite plugin adapter.
- fc0c030: Support the wider React ecosystem.

  - Routes from TanStack Router (file-based and code-based), React Router framework mode (`app/routes.ts`) and Remix flat files. `validateSearch` schemas become optional parameters of the navigation tools.
  - Form schemas from Formik with Yup, TanStack Form, Valibot, ArkType and Standard Schema, and from the schema a route `action` parses its data with. Hidden fields are left to the page.
  - Selects, switches, checkboxes, radio groups, tabs, sliders, menus and dialogs from Radix UI / shadcn, MUI, Headless UI and React Aria Components.
  - A control that belongs to a form library no longer gets a tool of its own next to the form's.

### Patch Changes

- aa28c4d: Support lazy named-export routes (`.then(m => ({ default: m.Page }))`), parent-dialog state opener props on table row components, pre-populated dynamic `defaultValues` optionality in edit modals, `<Suspense>`/skeleton settling in `waitForSettle`, empty-label table checkbox row resolution, and letter-digit camelCase field matching (`addressLine1`).
- Updated dependencies [47f6ab8]
  - @front-door/core@0.2.0
