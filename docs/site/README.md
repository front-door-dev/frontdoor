# Docs site: information architecture

Draft structure for the public docs site. It's plain Markdown for now, so any static generator
(VitePress, Starlight, Docusaurus) can render it. Pages marked ✅ exist in this repo, ✏️ are
drafted here, and ⬜ still need writing.

```
Get started
  ├─ What is Frontdoor?            ✏️ concepts/overview.md
  ├─ Quickstart (3 steps)          ✅ README.md#quickstart-3-steps
  └─ Try the sample (SkyBook)      ⬜ apps/sample-flights walkthrough
Concepts
  ├─ The manifest IR               ✏️ concepts/ir.md
  ├─ Emitters: WebMCP, ai-catalog  ✏️ concepts/emitters.md
  ├─ Tool lifecycle & state diffs  ✏️ concepts/runtime.md
  ├─ Guardrails                    ✏️ concepts/guardrails.md
  └─ Framework adapters            ✏️ concepts/adapters.md
Guides
  ├─ Forms with React Hook Form + Zod   ⬜
  ├─ Lists and keyed actions            ⬜
  ├─ Requiring human approval           ⬜ (see guardrails)
  ├─ Testing agent flows with Playwright ⬜ (pattern: apps/sample-flights/e2e/agent.spec.ts)
  └─ Measuring tokens with @front-door/bench ✅ docs/benchmark/report.md
Reference
  ├─ API reference                 ✅ docs/api-reference.md
  ├─ Bridge protocol               ✅ docs/protocol/bridge.md
  ├─ Manifest JSON Schema          ⬜ generated from manifestJsonSchema
  └─ Architecture decisions        ✅ docs/adr/
Project
  ├─ Roadmap                       ⬜ public GitHub Projects board
  ├─ Contributing                  ✅ CONTRIBUTING.md
  └─ Security                      ✅ SECURITY.md
```

## Principles

- **Every page opens with what the reader can do after reading it.**
- **Code first:** each concept page shows the source a developer writes, then what Frontdoor generates from it.
- **Sample-backed examples:** snippets come from SkyBook, so CI proves they work.
- **Be honest about status:** native WebMCP is still behind flags in browsers, so the pages say what runs today (the bridge) and what is coming.
