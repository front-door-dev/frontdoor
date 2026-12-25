import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts', vite: 'src/vite.ts', 'compiler/index': 'src/compiler/index.ts' },
  format: 'esm',
  dts: true,
  clean: true,
  sourcemap: true,
  tsconfig: 'tsconfig.build.json',
});
