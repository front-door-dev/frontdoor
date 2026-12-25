# Frontdoor

[![CI](https://github.com/front-door-dev/frontdoor/actions/workflows/ci.yml/badge.svg)](https://github.com/front-door-dev/frontdoor/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@front-door/core)](https://www.npmjs.com/package/@front-door/core)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**FastAPI for the agentic web.** Frontdoor compiles your existing React, Next.js, Vue, Nuxt, Angular, or SvelteKit app into
[WebMCP](https://github.com/webmachinelearning/webmcp) tools that AI agents can call directly.
You don't write hooks, tool definitions or a separate API.

![Side-by-side demo: accessibility-tree scraping agent vs Frontdoor typed tools with human payment approval](docs/benchmark/demo.gif)

```
SkyBook (sample app) · 3 booking tasks · same model, loop and prompt
frontdoor        ██ 25,374 tokens
accessibility    ██████████████████████ 331,655   (13.1×)
raw HTML         ███████████████████████████████████████████████ 691,756   (27.3×)
```

<sub>Scripted, reproducible run (`pnpm bench`), tokens estimated. See [docs/benchmark](docs/benchmark/report.md).</sub>

> **Status: early (0.x).** It works in the apps listed in [`docs/support.md`](docs/support.md), and minor versions may still
> change the API.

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

This is for React on Vite. For another framework or bundler, follow the README of its [package](#packages).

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
| [`@front-door/compiler`](packages/compiler) | Framework-neutral React and JSX compiler core (routes, RHF + Zod and plain forms, actions, coverage report) |
| [`@front-door/vite`](packages/vite/README.md) | Vite build-time adapter over `@front-door/compiler` |
| [`@front-door/next`](packages/next/README.md) | Next.js adapter: build and provider |
| [`@front-door/unplugin`](packages/unplugin/README.md) | Build-time adapter for React on Webpack, Rspack, Rsbuild, esbuild and CRACO |
| [`@front-door/react`](packages/react/README.md) | Runtime: `<FrontdoorProvider>`, tool lifecycle, executor, `frontdoor_state` & `frontdoor_read`, guardrails, `window.__frontdoor` bridge |
| [`@front-door/vue`](packages/vue/README.md), [`@front-door/nuxt`](packages/nuxt/README.md) | Vue 3 and Nuxt adapters: build and runtime |
| [`@front-door/angular`](packages/angular/README.md) | Angular CLI adapter: build and runtime |
| [`@front-door/sveltekit`](packages/sveltekit/README.md) | SvelteKit adapter: build and runtime |
| [`@front-door/adapter-kit`](packages/adapter-kit/README.md) | What the Vue, Nuxt, Angular and SvelteKit adapters share |
| [`@front-door/bench`](bench) | Agent benchmark: a Claude agent loop, Frontdoor vs scraping hosts |

See [`docs/support.md`](docs/support.md) for the full support matrix and conformance numbers, and [`docs/api-reference.md`](docs/api-reference.md) for plugin and provider options.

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
