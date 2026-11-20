// Deploy step for every environment: hand-written Prisma migrations, then the job-queue schema.
// Runs as the owner (DATABASE_OWNER_URL). Usage: pnpm db:migrate (dev), or with the environment's
// variables set: pnpm --filter @elisapart/core db:migrate:env
import { execFileSync } from 'node:child_process';
import { setupJobs } from '../src/platform/jobs';
import { seedCatalogue } from '../src/platform/rights/seed';

const ownerUrl = process.env.DATABASE_OWNER_URL;
if (!ownerUrl) throw new Error('DATABASE_OWNER_URL is not set');

execFileSync('prisma', ['migrate', 'deploy'], { stdio: 'inherit', env: process.env });
await setupJobs(ownerUrl);
const seeded = await seedCatalogue(ownerUrl);
process.stdout.write('job queues and catalogue ready\n');
if (seeded.openEndedSensitiveGrants > 0) {
  process.stdout.write(
    `ATTENTION: ${seeded.openEndedSensitiveGrants} individual right(s) are sensitive now and have no end date. They no longer count; give them again with an end date.\n`,
  );
}
