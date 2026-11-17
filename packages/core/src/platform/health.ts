import { systemScope, withScope } from '../db/scope';
import { JOB_SCHEMA } from './jobs';

/** Liveness: the app role can reach the database. GET /api/v1/health. */
export async function checkDatabase(): Promise<boolean> {
  try {
    await withScope(systemScope('health check'), (tx) => tx.$queryRaw`SELECT 1`);
    return true;
  } catch {
    return false;
  }
}

export interface Readiness {
  database: boolean;
  jobs: boolean;
}

/** Readiness: database reachable and the job schema installed by the deploy step. GET /api/v1/health/ready. */
export async function checkReadiness(): Promise<Readiness> {
  try {
    return await withScope(systemScope('readiness check'), async (tx) => {
      const rows = await tx.$queryRawUnsafe<{ installed: boolean }[]>(
        `SELECT to_regclass('${JOB_SCHEMA}.version') IS NOT NULL AS installed`,
      );
      return { database: true, jobs: rows[0]?.installed === true };
    });
  } catch {
    return { database: false, jobs: false };
  }
}
