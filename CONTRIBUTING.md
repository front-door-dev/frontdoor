# Contributing to Frontdoor

Thanks for helping. Frontdoor is young, so issues that describe a real app it
fails on are the most useful thing you can send.

## Setup

Requires Node 20+ and pnpm 10.

```bash
pnpm install
pnpm build && pnpm test && pnpm typecheck && pnpm lint
pnpm e2e                         # Playwright, builds the sample app
pnpm --filter sample-flights dev # SkyBook at http://localhost:5173
```

## How we work

- **Tests first.** Write a failing test for the behavior, then make it pass. Unit tests
  use Vitest (jsdom for `@front-door/react`). End-to-end flows use Playwright against the
  built sample app.
- **Keep the sample honest.** SkyBook (`apps/sample-flights`) must work for people and
  for agents. If a change needs a hand-written hook in the app, the compiler should
  learn the pattern instead.
- **Benchmark changes that touch what agents see** (state, diffs, tool descriptions):
  run `pnpm bench` and commit the updated `docs/benchmark/`.
- **Changesets:** run `pnpm changeset` for any user-visible change to a published package.
- **Architecture changes** get a short ADR in `docs/adr/`.

## Pull requests

- One topic per PR, with tests. CI runs lint, typecheck, build, test and e2e.
- Describe what an agent or developer can now do that they couldn't before.

## Adding a framework adapter

Adapters implement `FrameworkAdapter` from `@front-door/core`
([ADR 0002](docs/adr/0002-framework-adapter-contract.md)). Open an issue first to agree on scope.

## Conduct

This project follows our [Code of Conduct](CODE_OF_CONDUCT.md).
