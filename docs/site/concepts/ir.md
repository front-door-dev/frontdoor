# The manifest IR

The manifest is the contract between the compilers and the emitters (`@front-door/core`, `IR_VERSION` `0.1`).
It is plain JSON, served at `/.well-known/frontdoor/manifest.json`.

```jsonc
{
  "irVersion": "0.1",
  "app": { "name": "SkyBook", "description": "Search, compare and book flights." },
  "routes": [{ "id": "results", "path": "/results", "params": [] }],
  "actions": [{
    "id": "…",
    "name": "apply_filters",
    "kind": "submit",
    "routeId": "results",
    "bindingId": "…",              // matches data-fd-id on the element
    "description": "Apply filters",
    "inputSchema": { "type": "object", "properties": { "maxStops": { "type": "string", "enum": ["any", "0", "1"] } } },
    "guardrails": { "confirm": false }
  }]
}
```

- **Routes** come from the router. Actions belong to the route they render on.
- **Actions** have a `kind` (`click`, `submit`, `navigate`, `input`), a tool-safe `name`, a description built from
  accessible labels, and a JSON Schema input. For forms, that schema comes from your Zod schema.
  `navigate` actions (from links) also carry a `target`: the path they lead to, as a route pattern
  when it varies (`/trips/:reference`). Together these give an agent a map of how pages connect.
- **Guardrails** (`confirm`, `confirmMessage`, `ignore`) come from markup attributes. See [Guardrails](guardrails.md).

`validateManifest()` checks a manifest against `manifestJsonSchema`. Both compilers and runtime validate it.
