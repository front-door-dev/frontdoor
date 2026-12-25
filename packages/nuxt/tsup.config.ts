import { defineConfig } from 'tsup';

// The configs run in parallel, so the build script empties dist: `clean` in one would delete files of another.
export default defineConfig([
  { entry: { module: 'src/module.ts' }, format: 'esm', dts: true, clean: false, sourcemap: true, tsconfig: 'tsconfig.build.json' },
  // Nuxt adds this file to the app's own bundle, where `#app` and the manifest exist.
  { entry: { 'runtime/plugin.client': 'src/runtime/plugin.client.ts' }, format: 'esm', bundle: true, external: [/^#/, /^virtual:/, /^@front-door\//], tsconfig: 'tsconfig.build.json' },
]);
