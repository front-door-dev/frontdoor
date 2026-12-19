# @front-door/core

Framework-agnostic heart of [Frontdoor](../../README.md): the IR every adapter compiles to, and emitters for open agent standards.

- `validateManifest`, `compileWithAdapter` – IR + adapter contract
- `registerTools`, `toWebMcpTool`, `declarativeFormAttributes` – WebMCP (`document.modelContext.registerTool` with `AbortSignal`)
- `generateAiCatalog` – `/.well-known/ai-catalog.json` (Agentic Resource Discovery)
- `diffState`, `applyDiff`, `encodeDiff` – token-minimal state diffs
- `createBridgeHost` – JSON/Diff bridge for non-WebMCP agents ([spec](../../docs/protocol/bridge.md))

Zero dependencies, no framework imports.
