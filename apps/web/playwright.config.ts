// End-to-end flows on a phone viewport (foundation plan: Playwright for each flow, mobile first).
// Runs against the test database with its own server on port 3918, started and stopped by
// scripts/e2e.mjs. Usage: pnpm e2e (builds first). Not part of `pnpm test`: it rebuilds the test database.
import { defineConfig, devices } from '@playwright/test';

const ORIGIN = process.env.E2E_BASE_URL ?? 'http://localhost:3918';

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  workers: 1,
  // A stalled run must fail, not hang: five minutes for the whole suite, 30 s per test.
  // Review 06, F-26: five minutes left little margin on a loaded machine (one slow flow stopped the rest).
  globalTimeout: 10 * 60_000,
  timeout: 30_000,
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  use: { ...devices['iPhone 13'], browserName: 'chromium', baseURL: ORIGIN, locale: 'de-DE', trace: 'retain-on-failure' },
});
