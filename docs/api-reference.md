# API reference

## `@front-door/vite`

### `frontdoor(options?: FrontdoorOptions): Plugin`

| Option | Default | |
| --- | --- | --- |
| `app` | `{ name: package.json name }` | `name`, `description`: shown in the manifest and ai-catalog |
| `srcDirs` | `['src']` | Directories to analyze |
| `origin` | — | Public origin for absolute URLs in `ai-catalog.json` |
| `representativeQueries` | — | Example requests (ai-catalog `representativeQueries`) |
| `strict` | `false` | Fail the build on extraction errors |
| `coverageReport` | `true` | Emit `frontdoor-coverage.json` (pass a file path to also write on disk, or `false` to disable) |
| `expectedMisses` | `[]` | File path or array of `{ file, element?, line?, reason }` for intentionally non-tool interactive elements |
| `failOnUncovered` | `false` | Fail the build when `frontdoor-coverage.json` contains unexplained uncovered interactive elements |

What it produces:

- The virtual module `virtual:frontdoor/manifest`: a default export (the manifest) and a `subscribe(fn)` export for live updates in dev.
- `/.well-known/ai-catalog.json` and `/.well-known/frontdoor/manifest.json`, as build assets and from the dev server.
- `data-fd-id` attributes on bound elements.

Add `/// <reference types="@front-door/vite/client" />` to get the module's types.

Also exported: `analyzeProject(root, options)` (the analysis without Vite), `collectSourceFiles`, `MANIFEST_MODULE_ID`, `FRONTDOOR_HMR_EVENT`.

## `@front-door/react`

### `<FrontdoorProvider>`

| Prop | Default | |
| --- | --- | --- |
| `manifest` | fetched from `manifestUrl` | The compiled manifest |
| `manifestUrl` | `/.well-known/frontdoor/manifest.json` | |
| `subscribe` | — | Live manifest updates (dev) |
| `register` | `true` | Register WebMCP tools |
| `bridge` | `true` | Expose `window.__frontdoor` |
| `confirm` | built-in dialog | `({ action, input, message }) => Promise<boolean>` |
| `modelContext` | `document.modelContext` | Override, or `null` for no WebMCP |
| `execute` | DOM executor | Custom executor |
| `onError` | — | Errors are reported here, never thrown into the app |

### `useFrontdoor()`

Returns `{ status: 'disabled' | 'loading' | 'ready' | 'error', manifest?, error?, tools: string[] }`.

### Markup attributes

| Attribute | Effect |
| --- | --- |
| `data-frontdoor-confirm="message"` | The human must approve before the tool runs. Uses WebMCP `requestUserInteraction` when available, otherwise the dialog. |
| `data-frontdoor-confirm={false}` | Opts out of the automatic guard (pay/delete/send/cancel labels, danger styling, payment fields). |
| `data-frontdoor-ignore` | The element and its subtree are invisible to agents. |
| `data-frontdoor-tool="name"` | Forces a tool for this element's handler, with this name. |
| `data-frontdoor-state="name"` | Adds this element's text to `frontdoor_state` as `data.state.name`. |

### Tool results

Each result is `{ ok, action, url, title, diff }` (plus `expected` / `redirected` when navigation lands on a different route such as `/login`, `expected` / `pending` when the page had not changed yet, and `unfilled` / `unfilledHints` if any input had no direct form field). A failed form returns
`ok: false, errors: [{ field, message }]`.

Two built-in read-only tools are registered automatically:
- `frontdoor_state`: returns the route, available tools, headings, messages, list items (with keys and card/row text, 20 per tool, the rest counted in `more`), disabled tools and form errors.
- `frontdoor_read`: returns clean readable prose (`{ section?, maxChars? }`) from the active dialog, `<main>`, or `<article>` for policies, descriptions, and detail views.

### Lower-level exports

- `createExecutor({ confirm, settle })`, `resolveElement`, `waitForSettle`, `ActionError`
- `LifecycleManager`, `matchRoute`
- `StateTracker({ manifest, maxItems = 20, maxText = 140 })`: `snapshot()`, `current()`, `diff()`
- `installBridge({ window, manifest, tracker, execute })`
- `domConfirm`, `maskValue`, `isIgnored`

## `@front-door/core`

- **IR types:** `FrontdoorManifest`, `RouteIR`, `ActionIR`, `Guardrails`, `StateNode`, `StateDiff`, `JsonSchema`. Also `validateManifest`, `manifestJsonSchema`, `isValidToolName`, `IR_VERSION`.
- **WebMCP:** `registerTools(actions, execute, { modelContext, signal })`, `toWebMcpTool`, `toToolResult`, `getModelContext`, `declarativeFormAttributes`.
- **Discovery:** `generateAiCatalog(manifest, options)`, `validateAiCatalog`, `AI_CATALOG_PATH`, `MANIFEST_PATH`.
- **Diffs:** `diffState`, `applyDiff`, `encodeDiff`, `estimateTokens`.
- **Bridge:** `createBridgeHost`, `parseBridgeMessage`, `BRIDGE_VERSION`, `BRIDGE_ERRORS` (protocol: [bridge.md](protocol/bridge.md)).
- **Input:** `validateInput(schema, input): string[]`.
- **Adapters:** the `FrameworkAdapter` contract for other frameworks ([ADR 0002](adr/0002-framework-adapter-contract.md)).
