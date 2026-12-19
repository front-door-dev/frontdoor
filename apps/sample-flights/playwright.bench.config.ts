import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/** `pnpm bench`: the agent benchmark (one worker, so timings don't interfere). */
export default defineConfig({
  ...base,
  testDir: './bench',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60 * 60_000,
  reporter: 'list',
});
