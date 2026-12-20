# @front-door/vite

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
