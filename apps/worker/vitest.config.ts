import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: { LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'silent', MAIL_TRANSPORT: 'memory' },
    include: ['tests/**/*.test.ts'],
    testTimeout: 20_000,
  },
});
