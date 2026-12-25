# @front-door/adapter-kit

Shared building blocks for Frontdoor's template-based framework adapters. Use an adapter such as
`@front-door/angular` instead; this package has no stable API of its own.

`@front-door/adapter-kit/compiler` turns a framework's template tree into a virtual JSX module, runs
`@front-door/compiler` on it, and maps tools, coverage and `data-fd-*` attributes back to the original file.

`@front-door/adapter-kit` is the framework-free browser runtime: `startFrontdoor()` registers tools as elements
appear, runs actions against the live page, and reports page state.
