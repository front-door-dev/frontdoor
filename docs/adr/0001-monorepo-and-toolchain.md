# ADR 0001: Monorepo layout and toolchain

Status: accepted

## Decision
- pnpm workspaces + Turborepo 2. Packages: `packages/core`, `packages/vite`, `packages/react`, `apps/sample-flights`, `bench`.
- TypeScript 5.9 (strict, `noUncheckedIndexedAccess`), solution-style root `tsconfig.json` with project references; each package typechecks with `tsc --noEmit`, builds ESM + `.d.ts` with tsup.
- Vitest 3 for unit tests, Playwright for e2e, ESLint 9 flat config + typescript-eslint, Changesets (core/vite/react versioned together).
- Pinned to the majors whose APIs are well established: Vite 7, React Router 7, MSW 2, Babel 7, Zod 4. TypeScript 7 (native) is skipped for now because the Babel/TS tooling here relies on the JS compiler API.

## Consequences
Upgrading to Vite 8 / React Router 8 / Babel 8 is a follow-up once the PoC is proven.
