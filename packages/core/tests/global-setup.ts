// Rebuilds the test database from the migrations before the suite, exactly as a deploy would.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { setupJobs } from '../src/platform/jobs';
import { seedCatalogue } from '../src/platform/rights/seed';
import { assertTestDatabase, ownerPool, resetTestDatabase } from '../src/testing';

export default async function setup(): Promise<void> {
  assertTestDatabase(process.env.DATABASE_URL, 'DATABASE_URL');
  const ownerUrl = assertTestDatabase(process.env.DATABASE_OWNER_URL, 'DATABASE_OWNER_URL');
  const pool = ownerPool();
  try {
    await resetTestDatabase(pool);
  } finally {
    await pool.end();
  }
  // Prisma's CLI and its config live in this package: run it here, whoever calls the setup (the
  // end-to-end suite starts from apps/web).
  const coreDir = resolve(import.meta.dirname, '..');
  execFileSync(resolve(coreDir, 'node_modules/.bin/prisma'), ['migrate', 'deploy'], { stdio: 'pipe', cwd: coreDir, env: process.env });
  await setupJobs(ownerUrl);
  await seedCatalogue(ownerUrl);
}
