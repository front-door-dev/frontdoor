# @front-door/sveltekit

## 0.2.0

### Minor Changes

- cf0e77f: New package `@front-door/sveltekit`: a Vite plugin that compiles SvelteKit routes, Svelte 5 components, form actions and Superforms into WebMCP tools, and `<FrontdoorProvider>` to register them.

  The helpers it shares with the Vue adapter moved to `@front-door/adapter-kit`. The Vite plugin of both now tags components before other plugins run, wherever it is in the list.

### Patch Changes

- 0260161: Fixes from running the conformance suite on SvelteKit.

  - Callback props such as `onrefund` and `onchange` are followed like `onRefund` and `onChange`, so a row button that only opens the page's own confirm dialog no longer asks for approval twice, and tools are not named `onchange_…`.
  - Superforms: a schema kept in a constant of the component (`const schema = buildSchema(1)`) is read, and the values given to `defaults()` make their fields optional.

- Updated dependencies [36b6923]
- Updated dependencies [e82a7f0]
- Updated dependencies [1085a77]
- Updated dependencies [4415d68]
- Updated dependencies [fc0c030]
- Updated dependencies [47f6ab8]
- Updated dependencies [cf0e77f]
- Updated dependencies [0260161]
- Updated dependencies [cf0e84f]
- Updated dependencies [83151ad]
  - @front-door/adapter-kit@0.2.0
  - @front-door/core@0.2.0
