// Review 04, its probes as marked tests (decision 8 of the review, 30 Nov 2026). Each asserts the correct
// behaviour and is marked as an expected failure until its fix; a fix takes the mark off and changes
// nothing else in the test. Report: docs/reviews/2026-11-30-review-04-review-03-fixes-and-build-step-2.md.
// Probes: backups and retention.
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  announceUpload,
  buildAuthContext,
  clearGrantCache,
  createTask,
  disconnectDb,
  newId,
  recordBackupRun,
  recordRestoreTest,
  retentionDue,
  runRetentionScan,
  setDocumentTypeRules,
  setHold,
  systemStatus,
  uploadContent,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { createMasterValue } from '../src/platform/masterdata/masterdata.service';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday } from './helpers';

const out = (line: string) => {
  if (process.env.R4_OUT) appendFileSync(process.env.R4_OUT, `${line}\n`);
};
const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

let unit: string;
let admin: string;
let director: string;
let anna: string;

beforeAll(async () => {
  unit = await createUnit('ZQI');
  admin = await createUser();
  await assignRole(admin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unit);
  anna = await createUser();
  await assignRole(anna, 'EMP', unit);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await pool.end();
  await disconnectDb();
});

describe('system probes', () => {
  // KNOWN-ISSUE: review 04, F-08 (probe P8); fixed in the fix round for review 04.
  it.fails('P8 a failed restore test', async () => {
    const run = await recordBackupRun(
      {
        kind: 'DATABASE',
        state: 'SUCCEEDED',
        startedAt: ago(HOUR + 5 * 60_000),
        finishedAt: ago(HOUR),
        location: 's3://x/db.dump',
        sizeBytes: 1000,
      } as never,
      newId(),
    );
    const today = dayFromToday(0);
    const test = await recordRestoreTest(await as(admin), newId(), {
      performedOn: today,
      result: 'FAILED',
      backupRunId: run.id,
      notes: 'Restore broke',
    } as never);
    const status = (await systemStatus(await as(admin))).backups.restoreTest;
    const told = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'notifications.fanout' AND (data->>'recordId' = $1 OR data->>'event' ILIKE '%restore%')`,
      [test.id],
    );
    const obs = `test.result=${test.result} test.nextDueOn=${test.nextDueOn} status.state=${status.state} status.dueOn=${status.dueOn} notificationJobs=${told[0]?.n}`;
    out(`P8 ${obs}`);
    expect(status.state, `P8 ${obs}`).not.toBe('OK');
  });

  // KNOWN-ISSUE: review 04, F-10 (probe P10); fixed in the fix round for review 04.
  it.fails('P10 retention: a file with its own category on a closed task', async () => {
    const type = await createMasterValue(await as(admin), newId(), {
      listKey: 'document-type',
      label: `Rechnung Probe ${newId().slice(-6)}`,
    });
    await setDocumentTypeRules(await as(admin), type.id, { validity: 'NONE', retentionCategory: 'accounting', version: 0 });
    const made = await createTask(await as(director), newId(), {
      unitId: unit,
      title: `Alt ${newId().slice(-6)}`,
      assigneeUserId: anna,
      dueOn: dayFromToday(1),
    });
    const ctx = await as(anna);
    const id = newId();
    const bytes = Buffer.from(`%PDF-1.7\n% ${newId()}\n%%EOF\n`);
    const announced = await announceUpload(ctx, id, {
      fileName: 'rechnung.pdf',
      sizeBytes: bytes.length,
      sha256: sha(bytes),
      target: { recordType: 'Task', recordId: made.id },
      documentTypeId: type.id,
      onDuplicate: 'new',
    });
    if (announced.status !== 'ready') throw new Error(announced.status);
    const file = await uploadContent(ctx, id, bytes);
    const fileRow = await ownerQuery<{ retention_category_key: string }>(pool, 'SELECT retention_category_key FROM files WHERE id = $1', [
      file.id,
    ]);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.scope', 'system', true)`);
      await client.query(
        `UPDATE tasks SET status = 'COMPLETED', completed_at = now() - make_interval(years => 3), archived_at = now() - make_interval(years => 3) WHERE id = $1`,
        [made.id],
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    await runRetentionScan();
    const rowsOf = async () => {
      const all = await retentionDue(await as(admin), { limit: 100 });
      return all.items.filter((row) => row.recordId === made.id || row.recordId === file.id);
    };
    const first = await rowsOf();
    const fmt = (rows: Awaited<ReturnType<typeof rowsOf>>) =>
      rows.map((r) => `${r.type}${r.recordId === file.id ? '(file)' : ''}:${r.category}:${r.state}`).join(', ');
    const fileUnderTasks = first.filter((r) => r.recordId === file.id && r.category === 'tasks');
    const anchorYear = (first.find((r) => r.type === 'Task')?.anchorOn ?? '').slice(0, 4);
    await setHold(await as(admin), newId(), {
      unitId: unit,
      categories: ['accounting'],
      periodFrom: `${anchorYear}-01-01`,
      periodTo: `${anchorYear}-12-31`,
      reason: 'Probe hold accounting',
      until: null,
    });
    await runRetentionScan();
    const second = await rowsOf();
    const fileStillDue = second.filter((r) => r.recordId === file.id && r.state === 'DUE');
    const obs = `file.retention_category_key=${fileRow[0]?.retention_category_key} scan1=[${fmt(first)}] afterAccountingHold scan2=[${fmt(second)}]`;
    out(`P10 ${obs}`);
    expect(
      first.some((r) => r.type === 'Task' && r.state === 'DUE'),
      `control ${obs}`,
    ).toBe(true);
    expect(fileUnderTasks.length, `P10a file listed under tasks: ${obs}`).toBe(0);
    expect(fileStillDue.length, `P10b file stays DUE under a hold of its own category: ${obs}`).toBe(0);
  });
});
