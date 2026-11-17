# Elisapart portal

Hotel operations portal (PWA) for Elisapart. Next.js web app and API, a background worker, and `@elisapart/core` with all domain code. Rules for working in the code: `AGENT.md`.

## Setup

Needs Node 24 (see `.nvmrc`) and PostgreSQL 16 running locally.

```sh
npm install -g --allow-scripts=pnpm pnpm@12   # corepack can't run pnpm 12
pnpm install
cp .env.example .env.development   # fill in passwords; database elisapart_dev
cp .env.example .env.test          # same, database elisapart_test
pnpm db:setup-local      # creates the roles elisapart_owner / elisapart_app and both databases
pnpm db:migrate          # migrations and job queues on the dev database
pnpm check               # typecheck, lint, tests
```

Run the web app with `pnpm dev` and the worker with `pnpm dev:worker`.
