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

/**
 * Removes the jobs that wait in the queues. Every test file starts with this (`tests/each-file.ts`): the
 * worker does not run in tests, so a file leaves behind the jobs it did not run itself, and the next file
 * that runs "the waiting jobs" would run those too. A message to "everyone who holds a right" walks every
 * such account of the whole test database (some 160 Super Admins by the end of a run), so a few left-over
 * ones cost the next file many seconds, and on a busy machine its time limit.
 */
export async function clearWaitingJobs(): Promise<void> {
  const pool = ownerPool();
  try {
    await pool.query(`DELETE FROM pgboss.job WHERE state IN ('created', 'retry')`);
  } finally {
    await pool.end();
  }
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
  moduleLive,
  system,
  unusedPin,
} from './factories';
export { VirtualAuthenticator } from './virtual-authenticator';
export { holdLine, holdThen } from './hold';

/**
 * Runs the notification jobs that are waiting, as the worker would (slice 2b), and removes them. Tests
 * call it after a change that notifies; the worker is not running in tests.
 */
/** Runs the waiting search index jobs (slice 2f, SE-8), as the worker would, and removes them. */
export async function indexSearch(): Promise<number> {
  const { indexRecord } = await import('../platform/search/index.service');
  const pool = ownerPool();
  let done = 0;
  try {
    for (;;) {
      const jobs = await pool.query<{ data: unknown; created_on: Date }>(
        `DELETE FROM pgboss.job WHERE id IN (
           SELECT id FROM pgboss.job WHERE name = 'search.index' AND state = 'created' ORDER BY created_on, id LIMIT 200)
         RETURNING data, created_on`,
      );
      if (jobs.rowCount === 0) break;
      for (const job of jobs.rows.sort((a, b) => a.created_on.getTime() - b.created_on.getTime())) {
        await indexRecord(job.data as Parameters<typeof indexRecord>[0]);
        done += 1;
      }
    }
  } finally {
    await pool.end();
  }
  return done;
}

/**
 * Runs the waiting fan-outs, as the worker would. With `only.recordId`, only those about that record: the
 * other files' messages stay for them (a message to the holders of a group right reaches every Super Admin
 * the suite has made, so running other files' fan-outs makes a test slow under load).
 */
export async function deliverNotifications(only?: { recordId: string }): Promise<number> {
  const { runFanout } = await import('../platform/notifications/fanout.service');
  const pool = ownerPool();
  let done = 0;
  try {
    for (;;) {
      const jobs = await pool.query<{ id: string; data: unknown; created_on: Date }>(
        `DELETE FROM pgboss.job WHERE id IN (
           SELECT id FROM pgboss.job WHERE name = 'notifications.fanout' AND state = 'created'
             AND ($1::text IS NULL OR data->>'recordId' = $1) ORDER BY created_on, id LIMIT 50)
         RETURNING id, data, created_on`,
        [only?.recordId ?? null],
      );
      if (jobs.rowCount === 0) {
        // The sends these queued: tests run `sendDuePushes` themselves.
        await pool.query(`DELETE FROM pgboss.job WHERE name = 'notifications.push' AND state = 'created'`);
        break;
      }
      // DELETE … RETURNING hands rows back in no fixed order: run them in the order they were made.
      for (const job of jobs.rows.sort((a, b) => a.created_on.getTime() - b.created_on.getTime())) {
        await runFanout(job.data as Parameters<typeof runFanout>[0]);
        done += 1;
      }
    }
  } finally {
    await pool.end();
  }
  return done;
}

/**
 * Runs the waiting virus checks of uploads (slice 2c), as the worker would, and removes their jobs.
 * Returns how many ran; a check that throws (scanner unreachable) leaves its job for the next call.
 */
export async function scanUploads(): Promise<number> {
  const { scanBlob } = await import('../platform/files/files.service');
  const pool = ownerPool();
  let done = 0;
  try {
    const jobs = await pool.query<{ id: string; data: { blobId: string } }>(
      `SELECT id, data FROM pgboss.job WHERE name = 'files.scan' AND state IN ('created', 'retry') ORDER BY created_on, id`,
    );
    for (const job of jobs.rows) {
      try {
        await scanBlob(job.data);
      } catch (error) {
        // Each test file has its own memory store: a check of another file's upload finds no bytes here.
        if (!(error instanceof Error && error.message.startsWith('no stored object'))) throw error;
      }
      await pool.query('DELETE FROM pgboss.job WHERE id = $1', [job.id]);
      done += 1;
    }
  } finally {
    await pool.end();
  }
  return done;
}

/** Runs the waiting picture jobs of uploads (slice 2c, PV-1), as the worker would, and removes them. */
export async function processUploads(): Promise<number> {
  const { processVersion } = await import('../platform/files/process');
  const pool = ownerPool();
  let done = 0;
  try {
    const jobs = await pool.query<{ id: string; data: { versionId: string } }>(
      `SELECT id, data FROM pgboss.job WHERE name = 'files.process' AND state IN ('created', 'retry') ORDER BY created_on, id`,
    );
    for (const job of jobs.rows) {
      await processVersion(job.data);
      await pool.query('DELETE FROM pgboss.job WHERE id = $1', [job.id]);
      done += 1;
    }
  } finally {
    await pool.end();
  }
  return done;
}

/** Runs the waiting export jobs (slice 2d, EX-2), as the worker would, and removes them. */
export async function runExports(): Promise<number> {
  const { runExport } = await import('../platform/exports/exports.service');
  const pool = ownerPool();
  let done = 0;
  try {
    const jobs = await pool.query<{ id: string; data: { jobId: string } }>(
      `SELECT id, data FROM pgboss.job WHERE name = 'exports.run' AND state IN ('created', 'retry') ORDER BY created_on, id`,
    );
    for (const job of jobs.rows) {
      await runExport(job.data);
      await pool.query('DELETE FROM pgboss.job WHERE id = $1', [job.id]);
      done += 1;
    }
  } finally {
    await pool.end();
  }
  return done;
}

export { samplePdf } from './sample-pdf';
export { sampleOffice, sampleZip } from './sample-office';
