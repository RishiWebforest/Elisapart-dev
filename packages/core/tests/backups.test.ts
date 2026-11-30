// Slice 2h part 3: backups as the hosting side reports them, restore tests recorded by hand, and the
// hourly watch (BK-1 to BK-6, PR-5).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  changeProcessor,
  clearGrantCache,
  disconnectDb,
  listBackupRuns,
  monitorBackups,
  newId,
  parseBackupRunArgs,
  recordBackupRun,
  recordRestoreTest,
  saveProcessor,
  systemStatus,
} from '../src';
import { berlinDate } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser } from './helpers';

const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const addDays = (day: string, days: number) => new Date(new Date(`${day}T00:00:00Z`).getTime() + days * DAY).toISOString().slice(0, 10);

let admin: string;
let director: string;

const jobsFor = (recordId: string, event: string) =>
  ownerQuery<{ data: unknown }>(
    pool,
    `SELECT data FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'recordId' = $1 AND data->>'event' = $2`,
    [recordId, event],
  );
/** The worker's part: writes the messages of the jobs asked for. */
async function fanOut(recordId: string, event: string): Promise<void> {
  const { runFanout } = await import('../src/platform/notifications/fanout.service');
  for (const job of await jobsFor(recordId, event)) await runFanout(job.data as Parameters<typeof runFanout>[0]);
}
const messages = (recordId: string, event: string) =>
  ownerQuery<{ recipient_user_id: string; params: Record<string, string> }>(
    pool,
    `SELECT recipient_user_id, params FROM notifications WHERE entity_id = $1 AND event_type_key = $2`,
    [recordId, event],
  );

beforeAll(async () => {
  // The two tables are the group's and rows are never removed by the app: this file starts from none.
  await ownerQuery(pool, 'DELETE FROM restore_tests');
  await ownerQuery(pool, 'DELETE FROM backup_runs');
  const unit = await createUnit('BKP');
  admin = await createUser();
  await assignRole(admin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unit);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await pool.end();
  await disconnectDb();
});

describe('the server command (D-9)', () => {
  it('reads its arguments and says what is wrong with them', () => {
    expect(
      parseBackupRunArgs([
        '--kind',
        'database',
        '--state',
        'failed',
        '--started',
        '2026-11-30T05:55:00Z',
        '--finished',
        '2026-11-30T06:00:00Z',
        '--error',
        'disk full',
      ]),
    ).toEqual({
      kind: 'DATABASE',
      state: 'FAILED',
      startedAt: '2026-11-30T05:55:00Z',
      finishedAt: '2026-11-30T06:00:00Z',
      location: null,
      sizeBytes: null,
      error: 'disk full',
    });
    expect(
      parseBackupRunArgs([
        '--kind',
        'files',
        '--state',
        'succeeded',
        '--started',
        'a',
        '--finished',
        'b',
        '--size',
        '1048576',
        '--id',
        'x',
      ]),
    ).toMatchObject({
      kind: 'FILES',
      sizeBytes: 1_048_576,
      id: 'x',
    });
    expect(() => parseBackupRunArgs(['--kind', 'files'])).toThrow('--state is missing');
    expect(() => parseBackupRunArgs(['--kind', 'files', '--kind', 'database'])).toThrow('given twice');
    expect(() => parseBackupRunArgs(['--secret', 'x'])).toThrow('unknown argument --secret');
    expect(() => parseBackupRunArgs(['--kind'])).toThrow('--kind needs a value');
    expect(() =>
      parseBackupRunArgs(['--kind', 'files', '--state', 'failed', '--started', 'a', '--finished', 'b', '--size', '1 GB']),
    ).toThrow('number of bytes');
  });
});

describe('backups (BK-1 to BK-3, BK-6)', () => {
  let success: string;

  it('nothing is shown as overdue, and nobody is told, before the first run is reported', async () => {
    const { backups } = await systemStatus(await as(admin));
    expect(backups.database).toMatchObject({ state: 'NONE', lastSuccessAt: null, lastRun: null, maxAgeHours: 8 });
    expect(backups.files).toMatchObject({ state: 'NONE', maxAgeHours: 26 });
    expect(backups.restoreTest).toMatchObject({ state: 'NONE', dueOn: null, last: null, intervalDays: 90 });
    expect(await monitorBackups()).toMatchObject({ overdue: 0, restoreTest: 0 });
  });

  it('a reported run shows on System status; the same run twice is one; what is not a run is refused', async () => {
    success = newId();
    const run = {
      kind: 'DATABASE',
      state: 'SUCCEEDED',
      startedAt: ago(HOUR + 5 * 60_000),
      finishedAt: ago(HOUR),
      location: 's3://backups/db/latest.dump',
      sizeBytes: 734_003_200,
    };
    const made = await recordBackupRun(run, success);
    expect(made).toMatchObject({ id: success, kind: 'DATABASE', state: 'SUCCEEDED', sizeBytes: 734_003_200, error: null });
    expect((await recordBackupRun({ ...run, location: 'elsewhere' }, success)).location).toBe('s3://backups/db/latest.dump');

    expect(await answer(recordBackupRun({ ...run, kind: 'TAPES' }))).toBe('VALIDATION_ERROR');
    expect(await answer(recordBackupRun({ ...run, state: 'RUNNING' }))).toBe('VALIDATION_ERROR');
    expect(await answer(recordBackupRun({ ...run, finishedAt: ago(2 * HOUR) }))).toBe('VALIDATION_ERROR');
    expect(await answer(recordBackupRun({ ...run, finishedAt: new Date(Date.now() + HOUR).toISOString() }))).toBe('VALIDATION_ERROR');
    expect(await answer(recordBackupRun({ ...run, startedAt: 'yesterday' }))).toBe('VALIDATION_ERROR');
    expect(await answer(recordBackupRun({ ...run, error: 'but it worked' }))).toBe('VALIDATION_ERROR');
    expect(await answer(recordBackupRun({ ...run, sizeBytes: -1 }))).toBe('VALIDATION_ERROR');

    const { backups } = await systemStatus(await as(admin));
    expect(backups.database).toMatchObject({ state: 'OK', lastSuccessAt: made.finishedAt, lastRun: { id: success } });
    expect(backups.files.state).toBe('NONE');
    // D-10: before the first restore test, one is due the interval after the first successful backup.
    expect(backups.restoreTest).toMatchObject({ state: 'OK', dueOn: addDays(berlinDate(new Date(made.finishedAt)), 90), last: null });
    expect(backups.restoreTest.backups).toHaveLength(1);

    const list = await listBackupRuns(await as(admin), { kind: 'DATABASE' });
    expect(list.items.map((row) => row.id)).toEqual([success]);
    expect((await listBackupRuns(await as(admin), { kind: 'FILES' })).pagination.total).toBe(0);
    expect(await answer(listBackupRuns(await as(director), {}))).toBe('PERMISSION_DENIED');
    expect(await answer(systemStatus(await as(director)))).toBe('PERMISSION_DENIED');
    // A run is never changed or removed by the portal.
    const asApp = await import('../src/db/scope');
    await expect(
      asApp.withScope(asApp.systemScope('test: a run is never changed'), (tx) =>
        tx.backupRun.update({ where: { id: success }, data: { state: 'FAILED' } }),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('a failed run tells system administration at once and shows as failed; the last valid backup stays named', async () => {
    const failed = newId();
    await recordBackupRun(
      { kind: 'DATABASE', state: 'FAILED', startedAt: ago(15 * 60_000), finishedAt: ago(10 * 60_000), error: 'no space left on device' },
      failed,
    );
    await recordBackupRun(
      { kind: 'DATABASE', state: 'FAILED', startedAt: ago(15 * 60_000), finishedAt: ago(10 * 60_000), error: 'no space left on device' },
      failed,
    );
    expect(await jobsFor(failed, 'backups.failed')).toHaveLength(1);
    await fanOut(failed, 'backups.failed');
    const told = await messages(failed, 'backups.failed');
    expect(told.map((row) => row.recipient_user_id)).toContain(admin);
    expect(told.map((row) => row.recipient_user_id)).not.toContain(director);
    expect(told[0]?.params).toMatchObject({ kind: 'DATABASE' });
    expect(told[0]?.params.last).toMatch(/^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/);

    const { backups } = await systemStatus(await as(admin));
    expect(backups.database).toMatchObject({ state: 'FAILED', lastRun: { id: failed, error: 'no space left on device' } });
    expect(backups.database.lastSuccessAt).not.toBeNull();
    // The failure was told; "overdue" is not told on top of it.
    expect((await monitorBackups()).overdue).toBe(0);
  });

  it('a backup without a successful run within its hours is overdue: told once, and no more once a new one is reported', async () => {
    const old = newId();
    await recordBackupRun({ kind: 'FILES', state: 'SUCCEEDED', startedAt: ago(27 * HOUR + 60_000), finishedAt: ago(27 * HOUR) }, old);
    expect((await systemStatus(await as(admin))).backups.files.state).toBe('OVERDUE');
    expect((await monitorBackups()).overdue).toBe(1);
    await fanOut(old, 'backups.overdue');
    // The next hours: the same overdue backup tells nobody again.
    expect((await monitorBackups()).overdue).toBe(0);
    expect((await monitorBackups()).overdue).toBe(0);
    const told = await messages(old, 'backups.overdue');
    expect(told.filter((row) => row.recipient_user_id === admin)).toHaveLength(1);
    expect(told[0]?.params).toMatchObject({ kind: 'FILES', hours: 26 });

    await recordBackupRun({ kind: 'FILES', state: 'SUCCEEDED', startedAt: ago(2 * 60_000), finishedAt: ago(60_000) });
    expect((await systemStatus(await as(admin))).backups.files.state).toBe('OK');
    expect((await monitorBackups()).overdue).toBe(0);
  });

  describe('restore tests (BK-4, BK-5)', () => {
    it('a test is recorded by hand; the next is due after the set interval; reminded before and on the day, once each', async () => {
      const today = berlinDate(new Date());
      const id = newId();
      const input = {
        performedOn: today,
        backupRunId: success,
        result: 'PASSED',
        notes: 'In die Testumgebung zurückgespielt, Anmeldung und drei Dokumente geprüft.',
      };
      expect(await answer(recordRestoreTest(await as(director), id, input))).toBe('PERMISSION_DENIED');
      expect(await answer(recordRestoreTest(await as(admin), id, { ...input, performedOn: addDays(today, 1) }))).toBe('VALIDATION_ERROR');
      expect(await answer(recordRestoreTest(await as(admin), id, { ...input, performedOn: '2026-02-30' }))).toBe('VALIDATION_ERROR');
      expect(await answer(recordRestoreTest(await as(admin), id, { ...input, result: 'MAYBE' }))).toBe('VALIDATION_ERROR');
      expect(await answer(recordRestoreTest(await as(admin), id, { ...input, backupRunId: null }))).toBe('VALIDATION_ERROR');
      expect(await answer(recordRestoreTest(await as(admin), id, { ...input, backupRunId: newId() }))).toBe('VALIDATION_ERROR');

      const made = await recordRestoreTest(await as(admin), id, input);
      expect(made).toMatchObject({ performedOn: today, result: 'PASSED', nextDueOn: addDays(today, 90) });
      expect(made.backup).toMatch(/^Datenbank · \d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/);
      // The same id again returns it.
      expect((await recordRestoreTest(await as(admin), id, { ...input, result: 'FAILED' })).result).toBe('PASSED');
      // A backup that was not reported is said in words.
      const words = await recordRestoreTest(await as(admin), newId(), {
        performedOn: addDays(today, -30),
        backupDescription: 'Dokumente vom 30.10., von Hand',
        result: 'FAILED',
      });
      expect(words).toMatchObject({ backup: 'Dokumente vom 30.10., von Hand', result: 'FAILED' });

      // Same moment: a double tap is one test, a run reported twice at once is one run, and neither fails.
      const twice = newId();
      const both = await Promise.all([
        recordRestoreTest(await as(admin), twice, { ...input, performedOn: addDays(today, -40) }),
        recordRestoreTest(await as(admin), twice, { ...input, performedOn: addDays(today, -40) }),
      ]);
      expect(both.map((row) => row.id)).toEqual([twice, twice]);
      const runTwice = newId();
      const report = { kind: 'FILES', state: 'FAILED', startedAt: ago(40 * DAY), finishedAt: ago(40 * DAY - 60_000), error: 'timeout' };
      const runs = await Promise.all([recordBackupRun(report, runTwice), recordBackupRun(report, runTwice)]);
      expect(runs.map((row) => row.id)).toEqual([runTwice, runTwice]);
      expect(await jobsFor(runTwice, 'backups.failed')).toHaveLength(1);

      const { restoreTest } = (await systemStatus(await as(admin))).backups;
      expect(restoreTest).toMatchObject({ state: 'OK', dueOn: addDays(today, 90), last: { id } });
      expect(restoreTest.recent.map((row) => row.id)[0]).toBe(id);
      const audit = await ownerQuery(pool, `SELECT 1 FROM audit.entries WHERE entity_type = 'RestoreTest' AND entity_id = $1`, [id]);
      expect(audit).toHaveLength(1);

      // Not yet: 75 days later. From day 76 (14 days before): once. On the due day: once more.
      const later = (days: number) => new Date(Date.now() + days * DAY);
      expect((await monitorBackups(later(75))).restoreTest).toBe(0);
      expect((await monitorBackups(later(80))).restoreTest).toBe(1);
      await fanOut(id, 'backups.restore-test');
      expect((await monitorBackups(later(81))).restoreTest).toBe(0);
      expect((await monitorBackups(later(90))).restoreTest).toBe(1);
      await fanOut(id, 'backups.restore-test');
      expect((await monitorBackups(later(95))).restoreTest).toBe(0);
      const told = (await messages(id, 'backups.restore-test')).filter((row) => row.recipient_user_id === admin);
      expect(told.map((row) => row.params.due).sort()).toEqual(['no', 'yes']);
      expect(told[0]?.params.date).toBe(addDays(today, 90).split('-').reverse().join('.'));
    });
  });
});

describe('the review day of a processor (PR-5)', () => {
  it('reminds who keeps the register on the day, once; a retired service reminds nobody', async () => {
    const today = berlinDate(new Date());
    const dueId = newId();
    const retiredId = newId();
    const fields = { kind: 'other', purpose: 'Prüfung', dataCategories: 'Namen' };
    await saveProcessor(await as(admin), dueId, { ...fields, name: `Fällig ${dueId.slice(-6)}`, reviewDueOn: today });
    const retired = await saveProcessor(await as(admin), retiredId, {
      ...fields,
      name: `Ruht ${retiredId.slice(-6)}`,
      reviewDueOn: addDays(today, -3),
    });
    await changeProcessor(await as(admin), retiredId, { version: retired.version, retired: true });
    const laterId = newId();
    await saveProcessor(await as(admin), laterId, { ...fields, name: `Später ${laterId.slice(-6)}`, reviewDueOn: addDays(today, 5) });

    expect((await monitorBackups()).reviews).toBeGreaterThanOrEqual(1);
    expect(await jobsFor(dueId, 'processors.review')).toHaveLength(1);
    expect(await jobsFor(retiredId, 'processors.review')).toHaveLength(0);
    expect(await jobsFor(laterId, 'processors.review')).toHaveLength(0);
    await fanOut(dueId, 'processors.review');
    await monitorBackups();
    expect(await jobsFor(dueId, 'processors.review')).toHaveLength(1);
    const told = await messages(dueId, 'processors.review');
    expect(told.map((row) => row.recipient_user_id)).toContain(admin);
    expect(told.map((row) => row.recipient_user_id)).not.toContain(director);
  });
});
