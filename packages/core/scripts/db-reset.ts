// Rebuilds the dev database from the migrations (and, from step 1a, the dev seed). Destroys its data.
// Refuses any database whose name doesn't contain "dev" or "test". Usage: pnpm db:reset
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { setupJobs } from '../src/platform/jobs';
import { seedCatalogue } from '../src/platform/rights/seed';
import { resetTestDatabase } from '../src/testing';

const ownerUrl = process.env.DATABASE_OWNER_URL;
if (!ownerUrl) throw new Error('DATABASE_OWNER_URL is not set');
const database = new URL(ownerUrl).pathname.slice(1);
if (!/dev|test/.test(database)) throw new Error(`refusing to reset "${database}": only dev and test databases`);

const pool = new pg.Pool({ connectionString: ownerUrl, max: 1 });
try {
  await resetTestDatabase(pool);
} finally {
  await pool.end();
}
execFileSync('prisma', ['migrate', 'deploy'], { stdio: 'inherit', env: process.env });
await setupJobs(ownerUrl);
await seedCatalogue(ownerUrl);
process.stdout.write(`${database} rebuilt\n`);
