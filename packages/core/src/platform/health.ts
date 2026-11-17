import { systemScope, withScope } from '../db/scope';

/** True if the app role can reach the database and run a query. Used by GET /api/v1/health. */
export async function checkDatabase(): Promise<boolean> {
  try {
    await withScope(systemScope('health check'), (tx) => tx.$queryRaw`SELECT 1`);
    return true;
  } catch {
    return false;
  }
}
