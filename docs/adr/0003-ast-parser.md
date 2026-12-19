# ADR 0003: Babel for the @front-door/vite AST pipeline

Status: accepted

## Context

The Vite plugin reads React source before minification to find routes, forms
and actions. It needs a TS/TSX/JSX parser, a way to walk and transform the
tree, and cross-file symbol resolution (e.g. `routes` imported from
`./routes`, a Zod schema imported from `./schema`).

| Option | Speed | JS API for analysis | Transform + source maps | Install footprint |
| --- | --- | --- | --- | --- |
| Babel (`@babel/parser` + `@babel/traverse`) | good enough (ms per file) | mature, typed, scopes/bindings built in | yes, plus magic-string | pure JS |
| SWC | fastest | AST via JSON across the native boundary, weaker typings, no scope API | via plugins (Rust/WASM) | native binaries per platform |
| TypeScript compiler API | slow for full programs | best type info | awkward printer | large |
| oxc | very fast | young JS bindings | limited | native |

## Decision

Babel. It is what `@vitejs/plugin-react` already ships, so it adds nothing
new to a typical app's install. `@babel/traverse` gives scope and binding
analysis for free. Errors carry line and column for diagnostics.

We do our own light module graph (`src/ast/project.ts`) instead of the TS
program. It indexes imports, exports, star re-exports and top-level
declarations per file. Then it resolves symbols across files by following
those tables. Only relative imports are followed. Packages such as `zod` come
back as external symbols, which the extractors recognise by name.

Code is edited with magic-string (injected `data-fd-id` attributes) so source
maps stay accurate without re-printing the AST.

## Consequences

- No type checker. We infer from syntax: `z.object(...)` and `useForm({ resolver: zodResolver(x) })`.
  The Zod schema is also evaluated at build time when it can be.
- Path aliases (`@/x`) are not resolved yet; follow-up if a design partner needs it.
- If Babel becomes a bottleneck on very large apps, the extractor interface
  lets us swap parsers per file without changing the IR.
