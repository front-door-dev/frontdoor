import { defineConfig } from 'tsup';

// The configs run in parallel, so the build script empties dist: `clean` in one would delete files of another.
export default defineConfig([
  {
    entry: {
      index: 'src/index.ts',
      server: 'src/server.ts',
    },
    format: ['esm'],
    dts: true,
    clean: false,
    sourcemap: true,
    tsconfig: 'tsconfig.build.json',
    external: ['next', 'next/navigation', 'react', 'react-dom'],
  },
  {
    entry: {
      index: 'src/index.ts',
      server: 'src/server.ts',
    },
    format: ['cjs'],
    dts: false,
    clean: false,
    sourcemap: true,
    tsconfig: 'tsconfig.build.json',
    noExternal: ['@front-door/compiler', '@front-door/core', 'magic-string'],
    external: ['next', 'next/navigation', 'react', 'react-dom', '@babel/generator', '@babel/parser', '@babel/traverse', '@babel/types', 'esbuild'],
  },
  {
    entry: {
      client: 'src/client.tsx',
    },
    format: ['esm'],
    dts: true,
    clean: false,
    sourcemap: true,
    tsconfig: 'tsconfig.build.json',
    banner: {
      js: "'use client';",
    },
    external: ['next', 'next/navigation', 'react', 'react-dom'],
  },
  {
    entry: {
      loader: 'src/loader.ts',
    },
    format: ['cjs'],
    dts: false,
    clean: false,
    sourcemap: true,
    tsconfig: 'tsconfig.build.json',
    noExternal: ['@front-door/compiler', '@front-door/core', 'magic-string'],
    external: ['@babel/generator', '@babel/parser', '@babel/traverse', '@babel/types', 'esbuild'],
    outExtension: () => ({ js: '.cjs' }),
  },
]);
