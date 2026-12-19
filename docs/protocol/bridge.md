# Frontdoor JSON/Diff Bridge — v1

Fallback protocol for agents that don't speak WebMCP (headless browsers, server-side agents). Same tools as WebMCP, same IR; every call answers with a compact **state diff** rather than a page dump.

Transport-agnostic: the in-browser host is exposed as `window.__frontdoor.handle(msg)` by `@front-door/react`; the same messages can travel over `postMessage`, a CDP binding or HTTP. Discovery: the `urn:frontdoor:<host>:bridge` entry in `/.well-known/ai-catalog.json` points at `/.well-known/frontdoor/manifest.json`.

## Envelope
Every message has `v: 1` and an `id` (number or string). Responses carry either `result` or `error` (`{ code, message }`, JSON-RPC codes: `-32700` parse, `-32600` invalid request, `-32601` unknown method, `-32602` invalid params).

## Methods
### `tools/list`
```json
{"v":1,"id":1,"method":"tools/list"}
→ {"v":1,"id":1,"result":{"tools":[{"name":"book_flight","description":"…","inputSchema":{…},"confirm":true}]}}
```
Only tools available on the current route/mounted components are listed. `confirm: true` = a human must approve before it runs.

### `tools/call`
```json
{"v":1,"id":2,"method":"tools/call","params":{"name":"search_flights","arguments":{"origin":"TLV"}}}
→ {"v":1,"id":2,"result":{"content":"…","diff":[["~","/route/path","/results"],["~","/data/results",12]]}}
```
Tool failures (e.g. Zod validation) are results with `"isError": true`, never protocol errors, so the agent can correct its input.

### `state/get`
Full `StateNode` `{ route, tools, data }`. Use once to sync, then rely on diffs.

## Diff ops
`["+", path, value]` add · `["-", path]` remove · `["~", path, value]` replace. Paths are RFC 6901 JSON Pointers into the `StateNode`.

## Browser transports (`@front-door/react`)

`<FrontdoorProvider>` installs the host in the page (disable with `bridge={false}`).

### `window.__frontdoor`

```js
// e.g. from Playwright: page.evaluate(...)
await window.__frontdoor.handle({ v: 1, id: 1, method: 'tools/list' }); // raw protocol (object or JSON string)
await window.__frontdoor.listTools();                    // → BridgeTool[]
await window.__frontdoor.getState();                     // → StateNode
await window.__frontdoor.callTool('search_flights', {}); // → { content, isError?, diff }
window.__frontdoor.manifest();                           // compiled manifest
```

Tool availability is the same as WebMCP: route active and element mounted.
Confirm-gated tools still require the human (built-in dialog or the
provider's `confirm`). The bridge never bypasses guardrails.

### `postMessage` (extensions, same-window scripts)

Post `{ __frontdoor: <BridgeRequest> }` to the window. The response arrives as
`{ __frontdoor_response: <BridgeResponse> }`.
