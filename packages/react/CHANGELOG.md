# @front-door/react

## 0.1.0

### Minor Changes

- 92be0df: First alpha. `@front-door/vite` compiles React Router routes, React Hook Form + Zod forms and
  interactive handlers into the Frontdoor manifest, emits `/.well-known/ai-catalog.json` and
  tags elements with `data-fd-id`. `@front-door/react` registers them as WebMCP tools as
  components mount, executes them deterministically with confirm/ignore guardrails, returns
  compact state diffs, and exposes a headless `window.__frontdoor` bridge.

### Patch Changes

- Updated dependencies [92be0df]
  - @front-door/core@0.1.0
