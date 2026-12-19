# Emitters

Emitters turn the IR into standards that agents already understand. All of them live in `@front-door/core` and have no framework dependency.

| Emitter | Output | Used by |
| --- | --- | --- |
| `registerTools` / `toWebMcpTool` | `document.modelContext.registerTool({ name, description, inputSchema, execute }, { signal })` | Browsers with WebMCP and agent extensions |
| `generateAiCatalog` | `/.well-known/ai-catalog.json` | Agents discovering what a site can do |
| `createBridgeHost` | JSON request/response over `window.__frontdoor` or `postMessage` | Playwright, agent harnesses, browsers without WebMCP |
| `declarativeFormAttributes` | `toolname` / `tooldescription` attributes for WebMCP's declarative forms | Pages that support the declarative API |

Each WebMCP tool is registered with an `AbortSignal`. When the route or element goes away, the
signal aborts and the browser drops the tool. Agents only see what is actually actionable right now.
