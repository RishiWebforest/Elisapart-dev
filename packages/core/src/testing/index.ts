// Test and dev-reset helpers. They connect as the owner; never use them in app code.
import pg from 'pg';

export function assertTestDatabase(url: string | undefined, name: string): string {
  if (!url) throw new Error(`${name} is not set; tests load ../../.env.test`);
  const database = new URL(url).pathname.slice(1);
  if (!database.includes('test'))
    throw new Error(`${name} points at "${database}"; tests only run against a database whose name contains "test"`);
  return url;
}

/** A pool connected as the owner (DATABASE_OWNER_URL), for setup and for checks the app role can't make. */
export function ownerPool(): pg.Pool {
  return new pg.Pool({ connectionString: assertTestDatabase(process.env.DATABASE_OWNER_URL, 'DATABASE_OWNER_URL'), max: 2 });
}

/** Drops everything the migrations and pg-boss created, so the suite starts from an empty database. */
export async function resetTestDatabase(pool: pg.Pool): Promise<void> {
  await pool.query(`
    DROP SCHEMA IF EXISTS pgboss CASCADE;
    DROP SCHEMA IF EXISTS audit_parts CASCADE;
    DROP SCHEMA IF EXISTS audit CASCADE;
    DROP SCHEMA IF EXISTS app CASCADE;
    DROP SCHEMA IF EXISTS public CASCADE;
    CREATE SCHEMA public;
  `);
}

/**
 * Runs one query as the owner in system scope. Row-level security is forced, so even the owner
 * sees no tenant rows without a scope.
 */
export async function ownerQuery<T extends pg.QueryResultRow = pg.QueryResultRow>(
  pool: pg.Pool,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.scope', 'system', true)`);
    const result = await client.query<T>(sql, params);
    await client.query('COMMIT');
    return result.rows;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export {
  assignRole,
  createEmployeeRecord,
  createPasskey,
  createUnit,
  createUser,
  createUserWithPassword,
  dayFromToday,
  functionValue,
  functionValues,
  system,
} from './factories';
export { VirtualAuthenticator } from './virtual-authenticator';
