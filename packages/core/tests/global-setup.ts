// Rebuilds the test database from the migrations before the suite, exactly as a deploy would.
import { execFileSync } from 'node:child_process';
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
  execFileSync('prisma', ['migrate', 'deploy'], { stdio: 'pipe', env: process.env });
  await setupJobs(ownerUrl);
  await seedCatalogue(ownerUrl);
}
