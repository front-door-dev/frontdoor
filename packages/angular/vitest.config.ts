import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The builder test runs a real `ng build`; allow for CI and turbo contention.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
