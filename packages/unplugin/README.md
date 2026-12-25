# @front-door/unplugin

Bundler-agnostic Frontdoor build adapter powered by `unplugin` and `@front-door/compiler` for **Webpack 5**, **Rspack**, **Rsbuild**, **CRACO (legacy CRA)**, **esbuild**, **Rollup**, and **Vite**.

It runs static AST extraction across your React application, injects `data-fd-id` and `data-fd-key` attributes onto bound JSX elements, serves `virtual:frontdoor/manifest` to `<FrontdoorProvider>` (`@front-door/react`), and emits:

- `.well-known/ai-catalog.json`
- `.well-known/frontdoor/manifest.json`
- `frontdoor-coverage.json` (with `failOnUncovered: true` CI enforcement)

## Quick Start

### Webpack 5 (`webpack.config.js`)

```js
const frontdoor = require('@front-door/unplugin/webpack').default;

module.exports = {
  // ...
  plugins: [
    frontdoor({
      app: { name: 'My Storefront' },
      origin: 'https://shop.example.com',
      failOnUncovered: true,
    }),
  ],
};
```

### Rspack (`rspack.config.ts`)

```ts
import frontdoor from '@front-door/unplugin/rspack';

export default {
  plugins: [frontdoor({ failOnUncovered: true })],
};
```

### Rsbuild (`rsbuild.config.ts`)

```ts
import { defineConfig } from '@rsbuild/core';
import frontdoor from '@front-door/unplugin/rsbuild';

export default defineConfig({
  plugins: [frontdoor({ failOnUncovered: true })],
});
```

### CRACO / Create React App (`craco.config.js`)

```js
const frontdoorCraco = require('@front-door/unplugin/craco').default;

module.exports = {
  plugins: [frontdoorCraco({ failOnUncovered: true })],
};
```

### esbuild

```ts
import * as esbuild from 'esbuild';
import frontdoor from '@front-door/unplugin/esbuild';

await esbuild.build({
  entryPoints: ['src/index.tsx'],
  bundle: true,
  outdir: 'dist',
  plugins: [frontdoor({ failOnUncovered: true })],
});
```

### Development servers

The manifest is rebuilt with every change to a source file. In a Vite app, prefer `@front-door/vite`, which updates it without reloading the page.

### Client Types (`src/env.d.ts`)

```ts
/// <reference types="@front-door/unplugin/client" />
```
