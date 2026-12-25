import { defineConfig } from 'tsup';

const entries = {
  index: 'src/index.ts',
  vite: 'src/vite.ts',
  webpack: 'src/webpack.ts',
  rspack: 'src/rspack.ts',
  rsbuild: 'src/rsbuild.ts',
  esbuild: 'src/esbuild.ts',
  craco: 'src/craco.ts',
};

// The configs run in parallel, so the build script empties dist: `clean` in one would delete files of another.
export default defineConfig([
  {
    entry: entries,
    format: ['esm'],
    dts: true,
    clean: false,
    sourcemap: true,
    tsconfig: 'tsconfig.build.json',
  },
  {
    entry: entries,
    format: ['cjs'],
    dts: false,
    clean: false,
    sourcemap: true,
    tsconfig: 'tsconfig.build.json',
    noExternal: ['@front-door/compiler', '@front-door/core', 'magic-string'],
    external: ['unplugin', '@babel/generator', '@babel/parser', '@babel/traverse', '@babel/types', 'esbuild'],
  },
]);
