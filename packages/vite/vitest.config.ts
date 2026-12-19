import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Integration tests run real `vite build` / dev servers; allow for CI and turbo contention.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
