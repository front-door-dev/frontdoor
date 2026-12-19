# Frontdoor

**FastAPI for the agentic web.** Frontdoor compiles your existing React app into
[WebMCP](https://github.com/webmachinelearning/webmcp) tools that AI agents can call directly.
You don't write hooks, tool definitions or a separate API.

```
SkyBook (sample app) · 3 booking tasks · same model, loop and prompt
frontdoor        ██ 24,459 tokens
accessibility    ██████████████████████ 331,655   (13.6×)
raw HTML         ███████████████████████████████████████████████ 690,027   (28.2×)
```

<sub>Scripted, reproducible run (`pnpm bench`), tokens estimated. See [docs/benchmark](docs/benchmark/report.md).</sub>

> **Status: pre-release (0.1.0-alpha).** The packages are not on npm yet. Try them from this repo.

## Why

Agents drive websites today by reading HTML or accessibility trees and clicking around.
That costs a lot of tokens, breaks easily, and has no guardrails. WebMCP lets a page hand
the agent typed tools instead, but someone has to write and maintain those tools.

Frontdoor writes them for you at build time:

- **Routes** come from React Router.
- **Forms** come from React Hook Form + Zod. Your schema becomes the tool's input schema, and the
  app's own validation errors go back to the agent.
- **Buttons and list items** become tools named from their accessible labels; list items take a `key`.
- **Tool lifecycle:** each tool is registered while its route and element are on screen, and its
  `AbortSignal` fires on unmount.
- **Results include state diffs:** every result carries a compact diff of what changed, so the agent
  never has to re-read the page.
- **Guardrails:** actions that pay, delete, send or cancel ask the human first by default.
  `data-frontdoor-confirm` adds or words a prompt (`={false}` opts out), and `data-frontdoor-ignore`
  hides an element from agents.

## Quickstart (3 steps)

**1. Install**

```bash
pnpm add @front-door/react && pnpm add -D @front-door/vite
```

**2. Add the plugin**

```ts
// vite.config.ts
import { frontdoor } from '@front-door/vite';
export default defineConfig({
  plugins: [frontdoor({ app: { name: 'SkyBook' } }), react()],
});
```

**3. Wrap your app**

```tsx
// main.tsx
import manifest, { subscribe } from 'virtual:frontdoor/manifest';
import { FrontdoorProvider } from '@front-door/react';

root.render(
  <FrontdoorProvider manifest={manifest} subscribe={subscribe}>
    <RouterProvider router={router} />
  </FrontdoorProvider>,
);
```

Optionally, mark actions that need a human:

```tsx
<button onClick={pay} data-frontdoor-confirm="Pay for this booking?">Confirm and pay</button>
```

That's the whole integration. In the sample app it was
+12/−3 lines. Your build now also serves
`/.well-known/ai-catalog.json` for agent discovery.

## Packages

| Package | What it does |
| --- | --- |
| [`@front-door/core`](packages/core) | Framework-agnostic manifest IR, WebMCP and ai-catalog emitters, state diffs, the JSON bridge protocol |
| [`@front-door/vite`](packages/vite/README.md) | Build-time compiler for React + Vite (routes, RHF + Zod forms, handlers) |
| [`@front-door/react`](packages/react/README.md) | Runtime: `<FrontdoorProvider>`, tool lifecycle, executor, guardrails, `window.__frontdoor` bridge |
| [`@front-door/bench`](bench) | Agent benchmark: a Claude agent loop, Frontdoor vs scraping hosts |

## Agents without WebMCP

Until browsers ship WebMCP, the same tools are available through `window.__frontdoor`
(for example from Playwright) and `postMessage`. See [docs/protocol/bridge.md](docs/protocol/bridge.md).

## Develop

```bash
pnpm install
pnpm test        # unit tests, all packages
pnpm e2e         # Playwright: human and agent flows on the sample app
pnpm bench       # benchmark report → docs/benchmark/
pnpm --filter sample-flights dev
```

More: [API reference](docs/api-reference.md) · [Architecture decisions](docs/adr) ·
[Contributing](CONTRIBUTING.md)

## License

MIT
