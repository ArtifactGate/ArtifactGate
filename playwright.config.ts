import { defineConfig, devices } from '@playwright/test';

/** Smoke test of the built app in a real browser: `pnpm build && pnpm e2e`. Server: scripts/e2e-server.mts. */
const PORT = 3100;
export default defineConfig({
  testDir: 'e2e',
  globalTeardown: './e2e/global-teardown.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0, // a retry would hide a flaky step
  timeout: 60_000,
  reporter: 'list',
  use: { baseURL: `http://localhost:${PORT}`, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'pnpm tsx scripts/e2e-server.mts',
    url: `http://localhost:${PORT}/healthz`,
    timeout: 120_000,
    reuseExistingServer: false,
    stdout: 'pipe',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 }, // lets the script stop the server and clean up
  },
});
