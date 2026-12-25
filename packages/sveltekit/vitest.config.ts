import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Vitest can come with another copy of Vite's types.
  plugins: [svelte({ configFile: false, compilerOptions: { hmr: false } }) as never],
  // `$app/state` exists inside a SvelteKit app only.
  resolve: { conditions: ['browser'], alias: { '$app/state': new URL('./test/app-state.ts', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') } },
  test: { testTimeout: 90_000, hookTimeout: 90_000 },
});
