# @front-door/angular

## 0.2.0

### Minor Changes

- 36b6923: Add the build half of the Angular adapter.

  - `@front-door/angular:application` and `@front-door/angular:dev-server` wrap the Angular CLI builders. They tag inline and external templates in memory, serve `virtual:frontdoor/manifest`, and publish `/.well-known/*` and `frontdoor-coverage.json`.
  - Reads standalone and `NgModule` routes, lazy `loadComponent` / `loadChildren`, `@for` / `@if` / `@switch` and `*ngFor` / `*ngIf`, `routerLink`, signals, inputs and outputs, reactive and template-driven forms with their validators, in-house component kits, and Angular Material controls.
  - `@front-door/adapter-kit` holds the part shared by template-based frameworks: templates are lowered to a virtual JSX module, analyzed by `@front-door/compiler`, and the results are mapped back.

- e82a7f0: Angular passes the same conformance suite as React: three full apps and 17 tasks, with every interactive element covered.

  - Components and directives are matched by Angular's own selector rules, including attribute selectors such as `tr[appRow]` and `button[appButton]`.
  - List keys are added everywhere a component is listed, not only at its first use.
  - Class members named like a generated setter (`setAddress()`) or a reserved word (`delete()`, `return`), and SVG elements, no longer stop a file from being analyzed. A file that still can't be analyzed now fails `failOnUncovered`.
  - A form array is required only when its items need input, and swapping two fields no longer makes them optional.

- 1085a77: Add the Angular runtime.

  - `provideFrontdoor({ manifest })` registers tools, `frontdoor_state`, `frontdoor_read` and `window.__frontdoor`, waits for `Router` navigations to finish, and cleans up with the application. `inject(FRONTDOOR)` exposes status, tools and errors as signals.
  - Fills and reads Angular Material controls: input, select, autocomplete, checkbox, slide toggle, radio group and dialog.
  - `startFrontdoor()` in `@front-door/adapter-kit` is the framework-free runtime behind it. Besides `fetch`, it waits for `XMLHttpRequest`, which `HttpClient` uses.

### Patch Changes

- Updated dependencies [36b6923]
- Updated dependencies [e82a7f0]
- Updated dependencies [1085a77]
- Updated dependencies [4415d68]
- Updated dependencies [aa28c4d]
- Updated dependencies [d1a8537]
- Updated dependencies [fc0c030]
- Updated dependencies [fc0c030]
- Updated dependencies [47f6ab8]
- Updated dependencies [cf0e77f]
- Updated dependencies [0260161]
- Updated dependencies [cf0e84f]
- Updated dependencies [83151ad]
  - @front-door/adapter-kit@0.2.0
  - @front-door/compiler@0.2.0
  - @front-door/core@0.2.0
