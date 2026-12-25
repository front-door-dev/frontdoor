# @front-door/vite

Build-time compiler that makes a React + Vite app agent-ready. It reads your
source before minification and extracts:

- **Routes** from React Router (`createBrowserRouter`, `<Routes>`, nested, lazy, cross-file).
- **Forms** from React Hook Form + `zodResolver(schema)`; the schema becomes the tool's JSON Schema input.
- **Actions** from `onClick` / `onSubmit` on interactive elements, named from their accessible labels.
  This includes component-kit wrappers that spread their props onto a native element
  (`<Button onClick>` from `<button {...props}>`), and `onChange` controls (checkboxes, radios,
  ranges, selects), which become typed `input` tools. Path aliases from `resolve.alias` and tsconfig
  `paths` (`@/components/...`) are followed.
  List items get a `key` input.
- **Links** (`<Link>` / `<NavLink>` from React Router, and in-app `<a href="/…">`) become `navigate`
  tools such as `go_to_my_trips`, with the destination in `target`. Every link to the same place is
  one tool, so an agent can reach any page from wherever the link is shown.

It then publishes them as:

- `/.well-known/ai-catalog.json` (agent discovery)
- `/.well-known/frontdoor/manifest.json`
- `virtual:frontdoor/manifest` (consumed by `@front-door/react`)
- `data-fd-id` / `data-fd-key` attributes on the bound DOM elements

## Usage

Add the client types once (e.g. in `src/vite-env.d.ts`):

```ts
/// <reference types="@front-door/vite/client" />
```


```ts
// vite.config.ts
import react from '@vitejs/plugin-react';
import { frontdoor } from '@front-door/vite';

export default {
  plugins: [frontdoor({ app: { name: 'SkyBook', description: 'Book flights' }, origin: 'https://skybook.example' }), react()],
};
```

| Option | Default | |
| --- | --- | --- |
| `app` | package.json name | name / description for the catalog |
| `srcDirs` | `['src']` | directories to analyze |
| `origin` | — | absolute URLs in ai-catalog.json |
| `representativeQueries` | action descriptions | example requests for discovery |
| `strict` | `false` | fail the build on extraction errors |

### Guardrails

- `data-frontdoor-confirm="Charge the card?"`: the agent must get human confirmation first.
- `data-frontdoor-ignore`: the element and its subtree are never exposed.
- `data-frontdoor-tool="name"`: always expose this element's handler as a tool with that name, overriding the heuristics. Use it for a clickable the compiler can't name or doesn't pick up.

### Dev server

The catalog and manifest are served live. Edits re-run extraction and push a
`frontdoor:update` HMR event with the new manifest. `@front-door/react`
re-registers tools without a page reload.
