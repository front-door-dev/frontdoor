# @front-door/react

Runtime SDK that turns a React app into a set of **WebMCP tools** for AI
agents, with no hand-written hooks. It pairs with `@front-door/vite`, which
compiles your routes, forms and buttons into a manifest at build time.

```tsx
import manifest, { subscribe } from 'virtual:frontdoor/manifest';
import { FrontdoorProvider } from '@front-door/react';

createRoot(root).render(
  <FrontdoorProvider manifest={manifest} subscribe={subscribe}>
    <RouterProvider router={router} />
  </FrontdoorProvider>,
);
```

With no `manifest` prop the provider fetches `/.well-known/frontdoor/manifest.json`.

## What it does

- **Lifecycle:** a tool is registered with `document.modelContext.registerTool()` while its
  route is active and its element is mounted. Its `AbortSignal` is aborted on navigation or unmount.
- **Executor:** validates input against the tool's JSON Schema, fills React Hook Form fields
  like a user would, submits or clicks, waits for the UI to settle, and reports the
  result, including the form's own validation errors.
- **Guardrails:**
  - `data-frontdoor-confirm="Charge the card?"` asks the human first. It uses WebMCP
    `requestUserInteraction` when the browser provides it, otherwise a built-in accessible
    dialog or your `confirm` prop.
  - `data-frontdoor-ignore` hides an element and its subtree.
- **State diffs:** every tool result includes a compact diff of the page state. The read-only
  `frontdoor_state` tool returns the full snapshot (route, tools, list items with keys,
  messages, disabled tools, errors).
- **Headless bridge:** `window.__frontdoor` (and `postMessage`) offers the same tools and diffs
  for agents without WebMCP, e.g. Playwright.

## Props

| Prop | Default | |
| --- | --- | --- |
| `manifest` | fetch `manifestUrl` | compiled manifest (`virtual:frontdoor/manifest`) |
| `manifestUrl` | `/.well-known/frontdoor/manifest.json` | |
| `subscribe` | — | live updates in dev (export of the virtual module) |
| `register` | `true` | register WebMCP tools |
| `bridge` | `true` | expose `window.__frontdoor` |
| `confirm` | built-in dialog | `({ action, input, message }) => Promise<boolean>` |
| `modelContext` | `document.modelContext` | override or polyfill; `null` = no WebMCP |
| `execute` | DOM executor | custom executor |
| `onError` | — | Frontdoor never throws into your app |

`useFrontdoor()` → `{ status, manifest, error, tools }`.
