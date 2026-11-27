// Pure unit tests (no database): tests/unit. The full suite (vitest.config.ts) runs them too.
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
    include: ['tests/unit/**/*.test.ts'],
  },
});
