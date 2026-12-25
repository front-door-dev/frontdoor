import { copyFile } from 'node:fs/promises';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts', context: 'src/context.ts', vite: 'src/vite.ts', 'compiler/index': 'src/compiler/index.ts' },
  format: 'esm',
  dts: true,
  clean: true,
  sourcemap: true,
  tsconfig: 'tsconfig.build.json',
  // The app's own Svelte version compiles the component.
  external: [/\.svelte$/],
  async onSuccess() {
    for (const file of ['FrontdoorProvider.svelte', 'FrontdoorProvider.svelte.d.ts']) await copyFile(`src/${file}`, `dist/${file}`);
  },
});
