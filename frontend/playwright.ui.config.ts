import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e/ui',
  outputDir: '../tmp/document-images/browser-results',
  workers: 1,
  retries: 0,
  use: { baseURL: 'http://127.0.0.1:5240', headless: true },
  webServer: { command: 'npm run dev -- --host 127.0.0.1 --port 5240 --strictPort',
    url: 'http://127.0.0.1:5240', reuseExistingServer: false },
});
