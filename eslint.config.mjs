// Lint rules for packages/core and apps/worker. apps/web has its own config (Next.js rules).
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/src/generated/**', 'apps/web/**'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-console': 'error',
    },
  },
  {
    // AGENT.md §4: reads in one transaction run one after another with inOrder (db/scope.ts). Promise.all
    // over a transaction queues on its single connection, and pg refuses that from pg 9 on.
    files: ['packages/core/src/**/*.ts'],
    // The rights engine still has three such reads; changing it waits for Rishi's yes (AGENT.md §9).
    ignores: ['packages/core/src/platform/rights/engine/authorize.ts', 'packages/core/src/platform/rights/engine/load.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.object.name='Promise'][callee.property.name=/^(all|allSettled)$/]",
          message: 'Inside a transaction, run reads one after another with inOrder from db/scope.ts (AGENT.md §4).',
        },
      ],
    },
  },
);
