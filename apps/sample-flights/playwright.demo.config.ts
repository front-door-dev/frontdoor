import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

/** `pnpm demo:record`: raw footage for the split-screen demo video. */
export default defineConfig({
  ...base,
  testDir: './demo',
  outputDir: '../../demo-out/raw',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 5 * 60_000,
  reporter: 'list',
  use: { ...base.use, video: { mode: 'on', size: { width: 960, height: 1080 } } },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 960, height: 1080 } } }],
});
