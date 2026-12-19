# What is Frontdoor?

Frontdoor makes a React app usable by AI agents without hand-written integration code.

```
your source ──@front-door/vite──▶ manifest (IR) ──emitters──▶ WebMCP tools · ai-catalog.json · bridge
                                                   ▲
                                @front-door/react ──┘ runs the tools in the live page
```

1. **At build time** the compiler reads your routes, forms and event handlers and writes a
   framework-neutral **manifest**: routes, actions, input schemas and guardrails.
2. **At run time** the provider registers each action as a tool while its page and element
   are on screen. It runs each call through your real UI, so your validation, state and
   analytics still apply, and returns the result plus a diff of what changed.
3. **Agents** reach the tools via WebMCP (`document.modelContext`), find the app via
   `/.well-known/ai-catalog.json`, or use the `window.__frontdoor` bridge today.

Next: [The manifest IR](ir.md)
