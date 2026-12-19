# ADR 0002: Framework adapter contract

Status: accepted

## Context
Frontdoor starts with React + Vite but must later support Next.js, Vue, Angular, Shopify and WordPress without forking the standards output.

## Decision
`@front-door/core` owns everything that is the same for every stack:
- the IR (`FrontdoorManifest`, `RouteIR`, `ActionIR`, `Guardrails`, `StateNode`, `StateDiff`)
- validation, merging (`compileWithAdapter`) and diagnostics
- emitters: WebMCP tool definitions, `/.well-known/ai-catalog.json`, JSON/diff bridge, state diffing

An adapter has two halves:
1. **Compile-time** (`FrameworkAdapter`): `test(file)` + `extract(file, ctx)` returns IR fragments. No emitting, no validation. Example: `@front-door/vite` (React Router + RHF/Zod + JSX handlers).
2. **Runtime** (framework package, e.g. `@front-door/react`): scopes tool registration to the framework's lifecycle (mount/unmount, navigation) and resolves `bindingId` → element via `data-fd-id`. It uses core's emitters to talk WebMCP.

## How future adapters fit
| Stack | Compile-time source | Runtime lifecycle hook |
|---|---|---|
| Next.js | App Router `app/**/page.tsx`, server actions, RHF/Zod | client provider in root layout |
| Vue | `vue-router` routes, `<form @submit>`, VeeValidate/Zod | plugin + `onMounted`/`onUnmounted` |
| Angular | `Routes` arrays, Reactive Forms validators | injectable service + `ngOnDestroy` |
| Shopify | Liquid templates, theme app extension forms | theme app embed script |
| WordPress | block markup, `wp_ajax` / REST forms | enqueued script |

A test (`packages/core/test/adapter.test.ts`) implements a toy plain-HTML adapter to keep the contract honest.

## Consequences
Core stays dependency-free and framework-free (enforced by a test that bans framework imports in `packages/core/src`).
