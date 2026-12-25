# @front-door/vite

## 0.2.0

### Minor Changes

- c4da3d8: Role-less clickables and helper-spread fields become tools.

  - A `<div onClick>` or `<span onClick>` with no interactive role is now a click tool when it has a readable label (text, `aria-label`, `title`) or is one item of a keyed list. Swatches and size tiles rendered from `colors.map(...)` become `choose_color` / `choose_size`, keyed by option. Wrappers and backdrops that contain real controls, unlabelled one-offs and `stopPropagation` handlers are still skipped.
  - New `data-frontdoor-tool="name"` marker forces a tool with that name.
  - Handlers spread from a helper defined in the same file (`<TextField {...field('city')} />` where `field` returns `{ value, onChange }`) are now seen, so those fields get `set_*` tools.

- e0f2381: Compile typed input schemas for plain `useState` + `onSubmit` forms and `role="search"` typeahead forms, skip duplicate auto-guards on dialog openers, apply RHF `defaultValues` to schemas + fill popover steppers, disambiguate generic tool names with component context, and emit `frontdoor-coverage.json` with `failOnUncovered`.

### Patch Changes

- d1a8537: Extract the framework-neutral React and JSX compiler core into `@front-door/compiler` (including `applyInjections`, Next.js App Router route scanning, `next/link`, and `<form action={fn}>` extraction), leaving `@front-door/vite` as a thin Vite plugin adapter.
- Updated dependencies [4415d68]
- Updated dependencies [aa28c4d]
- Updated dependencies [d1a8537]
- Updated dependencies [fc0c030]
- Updated dependencies [47f6ab8]
  - @front-door/compiler@0.2.0
  - @front-door/core@0.2.0

## 0.1.0

### Minor Changes

- f26c9f0: Links become `navigate` tools. React Router `<Link>` / `<NavLink>` and in-app `<a href="/…">` are extracted as tools such as `go_to_my_trips`, with the destination in a new optional `target` field on the action. Every link to the same place shares one tool, so an agent can reach any page from wherever the link is shown. List keys now also reach the DOM when the mapped element is a component that doesn't pass props on (`<Card key={trip.id}>`).
- a473003: First alpha. `@front-door/vite` compiles React Router routes, React Hook Form + Zod forms and
  interactive handlers into the Frontdoor manifest, emits `/.well-known/ai-catalog.json` and
  tags elements with `data-fd-id`. `@front-door/react` registers them as WebMCP tools as
  components mount, executes them deterministically with confirm/ignore guardrails, returns
  compact state diffs, and exposes a headless `window.__frontdoor` bridge.

### Patch Changes

- 5f9e165: The shipped manifest, and the copy inside the JS bundle, no longer contain absolute paths from the build machine. Source locations are now relative to the project root (`src/pages/Checkout.tsx`). Build diagnostics printed in the terminal still show full paths.
- Updated dependencies [a719b0a]
- Updated dependencies [f26c9f0]
  - @front-door/core@0.1.0
