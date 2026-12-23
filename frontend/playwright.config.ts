import { defineConfig } from '@playwright/test';

const baseURL = `http://127.0.0.1:${process.env.E2E_VITE_PORT ?? 5174}`;

export default defineConfig({
  testDir: './e2e',
  testIgnore: '**/ui/**', // Synthetic UI contracts run with playwright.ui.config.ts; this suite uses real PostgreSQL.
  outputDir: '../tmp/playwright-results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  reporter: [['list']],
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium' },
    },
  ],
  webServer: {
    command: 'node e2e/start-stack.mjs',
    url: baseURL,
    reuseExistingServer: process.env.E2E_REUSE_SERVER === '1',
    timeout: 60_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
