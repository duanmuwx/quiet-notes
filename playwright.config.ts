import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './test/ui',
  fullyParallel: true,
  workers: 2,
  timeout: 15000,
  use: { baseURL: 'http://127.0.0.1:4317', browserName: 'chromium', headless: true, viewport: { width: 1200, height: 900 }, launchOptions: { executablePath: process.env.QUIET_NOTES_CHROMIUM || undefined } },
  webServer: { command: 'npm run preview', url: 'http://127.0.0.1:4317', reuseExistingServer: true },
  reporter: 'list'
});
