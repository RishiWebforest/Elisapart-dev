import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./', import.meta.url)) } },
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
    // One shared test database, as in core: files run one after another. In parallel, a test that
    // changes all open sessions (the identity check in access-routes) breaks another file's sign-in.
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
