import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: {
      LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'silent',
      MAIL_TRANSPORT: 'memory',
      PUSH_TRANSPORT: 'memory',
      FILES_STORAGE: 'memory',
      FILES_SCANNER: 'memory',
    },
    include: ['tests/**/*.test.ts'],
    // Each file starts with empty job queues, so no file runs what another left behind.
    setupFiles: ['tests/each-file.ts'],
    globalSetup: ['tests/global-setup.ts'],
    // One shared test database: files run one after another.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
