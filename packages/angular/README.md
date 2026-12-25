# @front-door/angular

Compile an Angular app's routes, templates and forms into typed WebMCP tools. The app's own code does not change.

## Setup

```bash
npm install @front-door/angular
```

Swap the two builders in `angular.json`. They accept every option of the builders they wrap.

```json
{
  "architect": {
    "build": {
      "builder": "@front-door/angular:application",
      "options": { "frontdoor": { "origin": "https://example.com" } }
    },
    "serve": { "builder": "@front-door/angular:dev-server" }
  }
}
```

Then start the runtime with the app:

```ts
import { provideFrontdoor } from '@front-door/angular';
import manifest from 'virtual:frontdoor/manifest';

bootstrapApplication(App, {
  providers: [provideRouter(routes), provideFrontdoor({ manifest })],
});
```

For the types of the virtual module, add `/// <reference types="@front-door/angular/client" />` to a `.d.ts` file
in `src`.

The build publishes `/.well-known/ai-catalog.json`, `/.well-known/frontdoor/manifest.json` and
`frontdoor-coverage.json` with the app.

## Builder options

| Option | Default | |
| --- | --- | --- |
| `origin` | | Public origin, for absolute URLs in the catalog |
| `app` | from `package.json` | Name and description shown to agents |
| `srcDirs` | the project's `sourceRoot` | Folders to read, relative to the project |
| `failOnUncovered` | `false` | Fail `ng build` when an interactive element gets no tool |
| `expectedMisses` | | Elements left out on purpose: a list, or a JSON file |
| `coverageReport` | `true` | `false` to leave the report out, or a path to also write it to |
| `strict` | `false` | Fail the build on analysis errors |

## Runtime

`provideFrontdoor()` registers a WebMCP tool for every action the user can take right now, plus
`frontdoor_state` and `frontdoor_read`, and exposes `window.__frontdoor` for agents without WebMCP. It does
nothing during server rendering.

| Option | Default | |
| --- | --- | --- |
| `manifest` | fetched from `/.well-known` | The compiled manifest |
| `confirm` | built-in dialog | How to ask the user before a guarded action |
| `register` | `true` | Register WebMCP tools |
| `bridge` | `true` | Expose `window.__frontdoor` |
| `onError` | logs to the console | Manifest and registration errors |

`inject(FRONTDOOR)` gives `status`, `tools` and `error` as signals.

Reactive forms, `ngModel`, and Angular Material's input, select, autocomplete, checkbox, slide toggle, radio
group and dialog work as they are. A `mat-select` or `mat-autocomplete` option is chosen by its visible text.

To change what agents see, add `data-frontdoor-ignore` to hide an element or `data-frontdoor-confirm` to ask
the user first.

## How it works

The builder hands Angular's AOT compiler tagged copies of your templates. Files on disk are never written.
This needs the compiler to run in the main process, so the builder sets `NG_BUILD_PARALLEL_TS=0`; large
projects build somewhat slower.

## Requirements

Angular 21 with the `application` builder. The webpack-based `browser` builder is not supported.
