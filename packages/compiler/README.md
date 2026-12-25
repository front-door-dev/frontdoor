# `@front-door/compiler`

Framework-neutral React and JSX compiler core for Frontdoor.

Parses project module graphs (`Project`), resolves `tsconfig.json` and bundler import aliases, extracts routes (React Router and Next.js App Router), forms (React Hook Form + Zod, plain `useState` + `onSubmit`, and `<form action={fn}>`), interactive actions, guardrails, and interactive coverage reports (`frontdoor-coverage.json`), and injects `data-fd-id` / `data-fd-key` bindings with high-resolution source maps (`applyInjections`).

Used under the hood by [`@front-door/vite`](../vite/README.md).
