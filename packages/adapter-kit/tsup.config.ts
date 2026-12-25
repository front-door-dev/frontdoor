import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/runtime/index.ts', 'compiler/index': 'src/compiler/index.ts', 'vite/index': 'src/vite/index.ts' },
  format: 'esm',
  dts: true,
  clean: true,
  sourcemap: true,
  tsconfig: 'tsconfig.build.json',
});
