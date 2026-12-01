// The fix round for review 04, part 5: privacy and System status (F-07, F-08, F-17). The probes P6, P8
// and P14 are in `review-04-*.test.ts`; here are the cases beside them: the messages of a Super Admin's
// own export (DX-3), the export an answer names and the answer-by day (DP-5), the restore test that
// failed (BK-7). The error references of F-25 (ER-10) are in `error-log.test.ts`.
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  answerDataRequest,
  buildAuthContext,
  clearGrantCache,
  disconnectDb,
  enterDataRequest,
  exportContent,
  newId,
  recordBackupRun,
  recordRestoreTest,
  reportProblem,
  requestExport,
  requestMyData,
  requestPersonExport,
  systemStatus,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { addOneMonth, answerByDay } from '../src/platform/privacy/requests.service';
import { deliverNotifications, ownerPool, ownerQuery, runExports } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, system } from './helpers';

const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) =>
      error instanceof AppError
        ? `${error.code}${error.details[0] ? `:${error.details[0].field}:${error.details[0].code}` : ''}`
        : String(error),
  );
const nameOf = async (id: string) =>
  (await system((tx) => tx.user.findUniqueOrThrow({ where: { id }, select: { displayName: true } }))).displayName;

let unit: string;
let marlene: string;
let second: string;
let anna: string;
let ben: string;

beforeAll(async () => {
  unit = await createUnit('DYA');
  marlene = await createUser();
  await assignRole(marlene, 'SA');
  second = await createUser();
  await assignRole(second, 'SA');
  anna = await createUser();
  await assignRole(anna, 'EMP', unit);
  ben = await createUser();
  await assignRole(ben, 'EMP', unit);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('DX-3: the messages in a person’s data export (F-07)', () => {
  it('a Super Admin’s own export: who reported a problem or asked for their data is "another person", their words are left out', async () => {
    const tag = newId().slice(-6);
    const description = `Der Bildschirm bleibt weiß ${tag}`;
    const report = await reportProblem(await as(ben), newId(), {
      area: 'Aufgaben',
      page: '/tasks',
      occurredAt: new Date().toISOString(),
      description,
    });
    await requestMyData(await as(anna), newId());
    await deliverNotifications();

    const jobId = newId();
    await requestPersonExport(await as(second), marlene, jobId, { parts: ['messages'], tableFormat: 'CSV', reason: 'Auskunft' });
    await runExports();
    const files = unzipSync(new Uint8Array((await exportContent(await as(second), jobId)).bytes));
    const messages = strFromU8(files['tabellen/Nachrichten.csv'] ?? new Uint8Array());
    // The messages are there, as she got them …
    expect(messages).toContain(`Problem gemeldet (${report.reference}): Aufgaben`);
    expect(messages).toContain('fragt nach den eigenen Daten');
    // … without the names of the two and without what Ben wrote.
    const all = Object.entries(files)
      .filter(([path]) => path.endsWith('.csv'))
      .map(([, bytes]) => strFromU8(bytes))
      .join('\n');
    expect(all).not.toContain(await nameOf(ben));
    expect(all).not.toContain(await nameOf(anna));
    expect(all).not.toContain(description);
    expect(messages).toContain('Andere Person auf /tasks');
    expect(messages).toContain('Andere Person fragt nach den eigenen Daten');
    expect(messages).toContain('(Text einer anderen Person, nicht enthalten)');
  });
});

describe('DP-5: privacy requests (F-17)', () => {
  it('"answer by" is the set number of days, and never later than one calendar month', () => {
    expect(addOneMonth('2027-01-15')).toBe('2027-02-15');
    expect(addOneMonth('2027-01-31')).toBe('2027-02-28');
    expect(addOneMonth('2028-01-31')).toBe('2028-02-29');
    expect(addOneMonth('2027-03-31')).toBe('2027-04-30');
    expect(addOneMonth('2027-12-05')).toBe('2028-01-05');
    // 30 days: shorter than a month of 31 days, longer than February.
    expect(answerByDay('2027-03-01', 30)).toBe('2027-03-31');
    expect(answerByDay('2027-02-01', 30)).toBe('2027-03-01');
    expect(answerByDay('2027-01-31', 30)).toBe('2027-02-28');
    // A setting longer than the law allows does not move the day past the month.
    expect(answerByDay('2027-05-10', 45)).toBe('2027-06-10');
    // A shorter one counts.
    expect(answerByDay('2027-05-10', 14)).toBe('2027-05-24');
  });

  it('a request stores the day worked out that way', async () => {
    const person = await createUser();
    await assignRole(person, 'EMP', unit);
    clearGrantCache();
    const received = dayFromToday(-2);
    const entered = await enterDataRequest(await as(marlene), person, newId(), { receivedOn: received, reference: 'Brief' });
    expect(entered.answerBy).toBe(answerByDay(received, 30));
    expect(entered.answerBy <= addOneMonth(received)).toBe(true);
  });

  it('an answer names a data export of this person that is ready, also one another Super Admin made; nothing else', async () => {
    // Two people without a request so far.
    const [anna, ben] = [await createUser(), await createUser()];
    for (const person of [anna, ben]) await assignRole(person, 'EMP', unit);
    clearGrantCache();
    const asMarlene = await as(marlene);
    const request = await enterDataRequest(asMarlene, anna, newId(), { receivedOn: dayFromToday(-1), reference: 'E-Mail' });
    const say = (exportJobId: string | null) =>
      answer(answerDataRequest(asMarlene, request.id, { version: request.version, handedOverOn: dayFromToday(0), exportJobId }));

    // Another person's export.
    const bens = newId();
    await requestPersonExport(await as(second), ben, bens, { parts: ['account'], tableFormat: 'CSV', reason: 'Auskunft' });
    await runExports();
    // Anna's, asked for and not made yet.
    const annas = newId();
    await requestPersonExport(await as(second), anna, annas, { parts: ['account'], tableFormat: 'CSV', reason: 'Auskunft' });
    expect(await say(annas)).toBe('VALIDATION_ERROR:exportJobId:not_ready');
    await runExports();
    expect(await say(bens)).toBe('VALIDATION_ERROR:exportJobId:not_this_person');
    // An export of another kind, an id that is none, an id nobody has.
    const audit = await requestExport(await as(marlene), newId(), { kind: 'audit', format: 'CSV', filters: {} });
    await runExports();
    expect(await say(audit.id)).toBe('VALIDATION_ERROR:exportJobId:not_this_person');
    expect(await say('not-an-id')).toBe('VALIDATION_ERROR:exportJobId:invalid');
    expect(await say(newId())).toBe('VALIDATION_ERROR:exportJobId:not_this_person');
    const stored = async () =>
      (
        await ownerQuery<{ state: string; export: string | null }>(
          pool,
          `SELECT state::text, export_job_id AS export FROM data_access_requests WHERE id = $1`,
          [request.id],
        )
      )[0];
    expect(await stored()).toEqual({ state: 'OPEN', export: null });

    // Anna's own, ready, made by the other Super Admin.
    expect(await say(annas)).toBe('ok');
    expect(await stored()).toEqual({ state: 'ANSWERED', export: annas });

    // Without an export (handed over on paper) an answer is still an answer.
    const other = await enterDataRequest(await as(marlene), ben, newId(), { receivedOn: dayFromToday(-1), reference: 'Brief' });
    expect(await answer(answerDataRequest(asMarlene, other.id, { version: other.version, handedOverOn: dayFromToday(0) }))).toBe('ok');
  });
});

describe('BK-7: a restore test that failed (F-08)', () => {
  const restore = async () => (await systemStatus(await as(marlene))).backups.restoreTest;
  const told = async (userId: string, testId: string) =>
    (
      await ownerQuery<{ n: number }>(
        pool,
        `SELECT count(*)::int AS n FROM notifications WHERE recipient_user_id = $1 AND entity_id = $2 AND event_type_key = 'backups.restore-test'`,
        [userId, testId],
      )
    )[0]?.n ?? 0;

  it('the state is "failed" and a test is due now; system administration is told at once; a test that passed ends it', async () => {
    const run = await recordBackupRun({
      kind: 'DATABASE',
      state: 'SUCCEEDED',
      startedAt: new Date(Date.now() - 3_900_000).toISOString(),
      finishedAt: new Date(Date.now() - 3_600_000).toISOString(),
      location: 's3://backups/db.dump',
    });
    const today = dayFromToday(0);
    const failed = await recordRestoreTest(await as(marlene), newId(), {
      performedOn: today,
      result: 'FAILED',
      backupRunId: run.id,
      notes: 'Die Wiederherstellung brach ab.',
    });
    const status = await restore();
    expect(status).toMatchObject({ state: 'FAILED', dueOn: today, last: { id: failed.id, result: 'FAILED' } });

    await deliverNotifications();
    // The other Super Admin is told at once; who recorded it is not told about their own action.
    expect(await told(second, failed.id)).toBe(1);
    expect(await told(marlene, failed.id)).toBe(0);
    const [message] = await ownerQuery<{ params: { due: string } }>(
      pool,
      `SELECT params FROM notifications WHERE recipient_user_id = $1 AND entity_id = $2`,
      [second, failed.id],
    );
    expect(message?.params.due).toBe('failed');
    // The same request again records and tells nothing new.
    await recordRestoreTest(await as(marlene), failed.id, { performedOn: today, result: 'FAILED', backupRunId: run.id });
    await deliverNotifications();
    expect(await told(second, failed.id)).toBe(1);

    // A failed test of an earlier day, entered afterwards, is not the last one: the state follows the last.
    const passed = await recordRestoreTest(await as(marlene), newId(), { performedOn: today, result: 'PASSED', backupRunId: run.id });
    expect(await restore()).toMatchObject({ state: 'OK', last: { id: passed.id }, dueOn: passed.nextDueOn });
    const old = await recordRestoreTest(await as(marlene), newId(), {
      performedOn: dayFromToday(-10),
      result: 'FAILED',
      backupDescription: 'Sicherung der Vorwoche',
    });
    expect(await restore()).toMatchObject({ state: 'OK', last: { id: passed.id } });
    await deliverNotifications();
    expect(await told(second, old.id)).toBe(0);
  });
});
