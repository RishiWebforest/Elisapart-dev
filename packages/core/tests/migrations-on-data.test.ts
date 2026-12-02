// Review 06 fixes, part 4 (F-09, review 06 entry condition 3): migrations meet a database that already
// holds data, but every test run starts from an empty one. Two checks close that gap:
// 1. Every migration that changes rows of a table under forced row-level security sets the system scope
//    first: without it, the owner sees no row and the statement changes nothing on a database with data.
// 2. The data statements of the review 06 migration, run as the deploy runs them (the owner, no scope set),
//    on rows made to look as they did before the round. The transaction is rolled back.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createPersonnelDocument,
  createTask,
  disconnectDb,
  newId,
  setUnitDepartment,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { assertTestDatabase, ownerPool, ownerQuery, samplePdf, scanUploads } from '../src/testing';
import { announceUpload, uploadContent } from '../src';
import { createHash } from 'node:crypto';
import { assignRole, createUnit, createUser, dayFromToday, functionValues } from './helpers';

const MIGRATIONS = resolve(import.meta.dirname, '../prisma/migrations');
const REVIEW_06 = '20261203090000_review_06_fixes';
/** Migrations that changed rows without the scope before this check existed; each is repeated in the scope later. */
const REPEATED_LATER: Record<string, string> = {
  '20261202090000_review_05_access': `${REVIEW_06} (the hotel exception of the apartments right)`,
  '20261202130000_review_05_version_dates': `${REVIEW_06} (the validity date of file versions)`,
  '20261120180000_parallel_run_cancelled': `${REVIEW_06} (runs cancelled by the interim rule)`,
};
const pool = ownerPool();
const tag = Date.now().toString(36).slice(-5);
let unit: string;
let superAdmin: string;

async function plainOwner<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: assertTestDatabase(process.env.DATABASE_OWNER_URL, 'DATABASE_OWNER_URL') });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

beforeAll(async () => {
  unit = await createUnit('XQM');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
});
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('migrations on a database with data (review 06, F-09)', () => {
  it('every migration that changes rows of a table under forced row-level security sets the system scope first', async () => {
    const forced = new Set(
      (
        await ownerQuery<{ name: string }>(
          pool,
          `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relforcerowsecurity`,
        )
      ).map((row) => row.name),
    );
    expect(forced.size).toBeGreaterThan(10);
    const offenders: string[] = [];
    for (const dir of readdirSync(MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name))
      .sort()) {
      // Comments out, and the bodies of functions (a trigger's UPDATE runs in the request's scope, not the deploy's).
      const sql = readFileSync(resolve(MIGRATIONS, dir, 'migration.sql'), 'utf8')
        .replace(/--.*$/gm, '')
        .replace(/\bAS\s+\$(\w*)\$[\s\S]*?\$\1\$/gi, 'AS $$ $$');
      for (const match of sql.matchAll(/\b(UPDATE|DELETE\s+FROM|INSERT\s+INTO)\s+(?:public\.)?([a-z_]+)/gi)) {
        const table = (match[2] ?? '').toLowerCase();
        if (!forced.has(table)) continue;
        // The table must be under forced row-level security already when the statement runs: a table made in
        // the same file is empty, and one forced later in the file is not yet forced.
        const before = sql.slice(0, match.index);
        const forcedHereLater = new RegExp(`ALTER\\s+TABLE\\s+(?:public\\.)?${table}\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY`, 'i').test(
          sql.slice(match.index),
        );
        const createdHere = new RegExp(`CREATE\\s+TABLE\\s+(?:public\\.)?${table}\\b`, 'i').test(before);
        if (createdHere || forcedHereLater) continue;
        const scoped = /set_config\(\s*'app\.scope'\s*,\s*'system'/i.test(before);
        if (!scoped && !REPEATED_LATER[dir]) offenders.push(`${dir}: ${match[1]} ${table}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the review 06 migration repeats the review 05 data statements and narrows the carried-over right, on rows from before', async () => {
    const sql = readFileSync(resolve(MIGRATIONS, REVIEW_06, 'migration.sql'), 'utf8');
    const sa = await buildAuthContext(superAdmin);
    // A personnel document with a validity date, its file also on a task (a link made before review 05, F-02).
    const functionId = (await functionValues(['Rezeption'])).Rezeption as string;
    const department = await createDepartment(sa, newId(), { code: `M${tag}`.toUpperCase().slice(0, 10), name: `Migration ${tag}` });
    const unitDepartmentId = (await setUnitDepartment(sa, unit, department.id, true)).inUnit?.unitDepartmentId as string;
    const employee = await createEmployee(sa, newId(), {
      employeeNumber: `MG-${tag}`,
      firstName: 'Mira',
      lastName: `Migration ${tag}`,
      email: `mira-${newId()}@example.test`,
      phone: '+49 331 555 6262',
      entryDate: dayFromToday(-100),
      unitId: unit,
      unitDepartmentId,
      functionValueId: functionId,
    });
    const [validity] = await ownerQuery<{ value_id: string }>(
      pool,
      `SELECT d.value_id FROM document_types d JOIN master_values v ON v.id = d.value_id
        WHERE d.personnel AND d.validity_date_mode <> 'NONE' AND d.sensitivity = 'NORMAL' AND v.unit_id IS NULL LIMIT 1`,
    );
    const docId = newId();
    await createPersonnelDocument(sa, employee.id, docId, { documentTypeId: validity?.value_id as string, visibility: 'EMPLOYEE_VISIBLE' });
    const bytes = samplePdf(1, `migration-${tag}`);
    const uploadId = newId();
    await announceUpload(sa, uploadId, {
      fileName: `Migration-${tag}.pdf`,
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      target: { recordType: 'PersonnelDocument', recordId: docId, purpose: 'file' },
      documentTypeId: validity?.value_id as string,
      validUntil: dayFromToday(30),
      onDuplicate: 'new',
    });
    const file = await uploadContent(sa, uploadId, bytes);
    await scanUploads();
    const task = await createTask(sa, newId(), {
      unitId: unit,
      title: `Migration ${tag}`,
      description: null,
      assigneeUserId: superAdmin,
      dueOn: dayFromToday(3),
    });
    const [version] = await ownerQuery<{ id: string }>(pool, `SELECT current_version_id AS id FROM files WHERE id = $1`, [file.id]);
    // A module-wide technology grant for own records, and the twin review 05 carried over with "all records".
    const person = await createUser();
    await assignRole(person, 'EMP', unit);
    const original = newId();
    const twin = newId();
    const doubleLink = newId();
    await ownerQuery(pool, `UPDATE file_versions SET valid_until = NULL WHERE id = $1`, [version?.id]);
    await ownerQuery(
      pool,
      `INSERT INTO file_links (id, unit_id, file_id, entity_type, entity_id, purpose, linked_by_id) VALUES ($1, $2, $3, 'Task', $4, 'attachment', $5)`,
      [doubleLink, unit, file.id, task.id, superAdmin],
    );
    await ownerQuery(
      pool,
      `INSERT INTO permission_overrides (id, user_id, permission_key, module, effect, record_scope, scope_type, scope_unit_id, valid_from, reason, granted_by_id, source)
       VALUES ($1, $3, NULL, 'technology', 'GRANT', 'OWN', 'UNIT', $4, '2026-11-01T00:00:00Z', 'Haustechnik eigene', $5, 'MANUAL'),
              ($2, $3, 'admin.locations_manage', NULL, 'GRANT', 'ALL', 'UNIT', $4, '2026-11-01T00:00:00Z', 'Haustechnik eigene (review 05: carried over)', $5, 'MANUAL')`,
      [original, twin, person, unit, superAdmin],
    );
    try {
      const seen = await plainOwner(async (c) => {
        await c.query('BEGIN');
        await c.query(`SET LOCAL statement_timeout = '30s'`);
        // As `prisma migrate deploy` runs it: the owner, no scope set beforehand.
        await c.query(sql);
        await c.query(`SELECT set_config('app.scope', 'system', true)`);
        const row = (
          await c.query<{ until: string | null; twin: Date | null; original: Date | null; link: Date | null; task: Date | null }>(
            `SELECT (SELECT valid_until::text FROM file_versions WHERE id = $1) AS until,
                    (SELECT revoked_at FROM permission_overrides WHERE id = $2) AS twin,
                    (SELECT revoked_at FROM permission_overrides WHERE id = $3) AS original,
                    (SELECT unlinked_at FROM file_links WHERE id = $4) AS task,
                    (SELECT unlinked_at FROM file_links WHERE file_id = $5 AND entity_type = 'PersonnelDocument') AS link`,
            [version?.id, twin, original, doubleLink, file.id],
          )
        ).rows[0];
        await c.query('ROLLBACK');
        return row;
      });
      expect({
        until: seen?.until,
        twinRevoked: seen?.twin !== null,
        originalKept: seen?.original === null,
        taskLinkEnded: seen?.task !== null,
        documentLinkKept: seen?.link === null,
      }).toEqual({ until: dayFromToday(30), twinRevoked: true, originalKept: true, taskLinkEnded: true, documentLinkKept: true });
    } finally {
      await ownerQuery(pool, `DELETE FROM file_links WHERE id = $1`, [doubleLink]);
      await ownerQuery(pool, `DELETE FROM permission_overrides WHERE id = ANY($1::uuid[])`, [[original, twin]]);
      await ownerQuery(
        pool,
        `UPDATE file_versions v SET valid_until = f.valid_until FROM files f WHERE f.current_version_id = v.id AND v.id = $1`,
        [version?.id],
      );
    }
  });
});
