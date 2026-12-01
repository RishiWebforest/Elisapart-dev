// Slice 2g part 3: the import of central list values from a CSV file (IM-1 to IM-7) and "Report a
// problem" (RP-1 to RP-6).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  cancelImport,
  clearGrantCache,
  disconnectDb,
  executeImport,
  expireImports,
  handlesProblemReports,
  importDetail,
  importTemplate,
  newId,
  problemReportScreenshot,
  readCsv,
  reportProblem,
  runImport,
  startImport,
  validateImport,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { createMasterValue } from '../src/platform/masterdata/masterdata.service';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, system } from './helpers';

const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const detail = (error: unknown) => (error instanceof AppError ? `${error.code}:${error.details[0]?.code ?? ''}` : String(error));
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => detail(error),
  );
const utf8 = (text: string) => new TextEncoder().encode(text);
/** What German Excel writes: Windows-1252, semicolons. */
const latin1 = (text: string) => Uint8Array.from([...text].map((char) => char.charCodeAt(0)));

let unit: string;
let admin: string;
let director: string;
let anna: string;

beforeAll(async () => {
  unit = await createUnit('IMP');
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

describe('the CSV reader (IM-2)', () => {
  it('reads UTF-8 with a byte-order mark and commas, and Windows-1252 with semicolons', () => {
    const a = readCsv(utf8('﻿label,label_en\r\n"Küche, kalt",Cold kitchen\r\n"Sagt ""ja""",\r\n\r\n'));
    expect(a).toMatchObject({ encoding: 'utf-8', separator: ',', header: ['label', 'label_en'] });
    expect(a.rows).toEqual([
      ['Küche, kalt', 'Cold kitchen'],
      ['Sagt "ja"', ''],
    ]);
    const b = readCsv(latin1('Label;Synonyms\nSpüldienst;Spüler\n'));
    expect(b).toMatchObject({ encoding: 'windows-1252', separator: ';', header: ['label', 'synonyms'], rows: [['Spüldienst', 'Spüler']] });
  });
});

describe('importing central list values (IM-1 to IM-7)', () => {
  it('checks every row, imports the valid ones once, skips the rest; the values carry the import', async () => {
    const tag = newId().slice(-5);
    const id = newId();
    const file = utf8(
      `label;label_en;synonyms\nEmpfang ${tag};Reception ${tag};Front ${tag}\n;Only English ${tag};\nNachtaudit ${tag};;\nEmpfang ${tag};;\nZimmer ${tag};;\n`,
    );
    const started = await startImport(await as(admin), id, {
      type: 'list-values',
      options: { listKey: 'employee-function' },
      sourceNote: 'Excel-Liste Funktionen, Stand 01.12.2026',
      fileName: 'funktionen.csv',
      bytes: file,
    });
    expect(started).toMatchObject({ state: 'UPLOADED', counts: { rows: 5 } });
    expect(await validateImport({ jobId: id })).toEqual({ rows: 5, errors: 2 });
    let view = await importDetail(await as(admin), id, {});
    expect(view.job).toMatchObject({ state: 'VALIDATED', counts: { valid: 3, errors: 2 } });
    expect(view.rows.find((row) => row.rowNo === 3)).toMatchObject({ state: 'ERROR', problems: [{ field: 'label', code: 'required' }] });
    expect(view.rows.find((row) => row.rowNo === 5)).toMatchObject({ state: 'ERROR', problems: [{ field: 'label', code: 'twice' }] });
    // Nothing written before "import".
    const before = await ownerQuery<{ n: string }>(pool, `SELECT count(*) AS n FROM master_values WHERE label LIKE $1`, [`%${tag}`]);
    expect(before[0]?.n).toBe('0');

    expect(await answer(executeImport(await as(admin), id, view.job.version + 1))).toBe('VERSION_CONFLICT:');
    await executeImport(await as(admin), id, view.job.version);
    // Sent twice: the second does nothing new.
    expect((await executeImport(await as(admin), id, view.job.version)).state).toBe('IMPORTING');
    expect(await runImport({ jobId: id })).toEqual({ imported: 3, skipped: 2 });
    expect(await runImport({ jobId: id })).toEqual({ imported: 0, skipped: 0 });
    view = await importDetail(await as(admin), id, {});
    expect(view.job).toMatchObject({ state: 'IMPORTED', counts: { imported: 3, skipped: 2 } });
    const made = await ownerQuery<{ label: string; import_job_id: string; labels: { en?: string }; synonyms: string[] }>(
      pool,
      `SELECT label, import_job_id, labels, synonyms FROM master_values WHERE label LIKE $1 ORDER BY label`,
      [`%${tag}`],
    );
    expect(made.map((row) => row.label)).toEqual([`Empfang ${tag}`, `Nachtaudit ${tag}`, `Zimmer ${tag}`]);
    expect(made.every((row) => row.import_job_id === id)).toBe(true);
    expect(made[0]).toMatchObject({ labels: { en: `Reception ${tag}` }, synonyms: [`Front ${tag}`] });

    // The same file again: every label exists now.
    const second = newId();
    await startImport(await as(admin), second, {
      type: 'list-values',
      options: { listKey: 'employee-function' },
      sourceNote: 'noch einmal',
      fileName: 'funktionen.csv',
      bytes: file,
    });
    expect(await validateImport({ jobId: second })).toEqual({ rows: 5, errors: 5 });
    const again = await importDetail(await as(admin), second, { state: 'ERROR' });
    expect(again.rows.find((row) => row.rowNo === 2)?.problems).toContainEqual({ field: 'label', code: 'exists' });
    expect(await answer(executeImport(await as(admin), second, again.job.version))).toBe('INVALID_STATE:');
    expect((await cancelImport(await as(admin), second, again.job.version)).state).toBe('CANCELLED');

    // IM-7: after the keep days the rows and file go; the job and the values stay.
    await system((tx) => tx.importJob.update({ where: { id }, data: { createdAt: new Date(Date.now() - 100 * 86_400_000) } }));
    expect((await expireImports()).removed).toBeGreaterThanOrEqual(1);
    view = await importDetail(await as(admin), id, {});
    expect(view.job).toMatchObject({ rowsRemoved: true, counts: { imported: 3 } });
    expect(view.rows).toEqual([]);
  });

  it('refuses a whole file that cannot be read or lacks the columns, and everyone but the Super Admin', async () => {
    const start = async (bytes: Uint8Array, by = admin, extra: Record<string, unknown> = {}) =>
      answer(
        startImport(await as(by), newId(), {
          type: 'list-values',
          options: { listKey: 'employee-function' },
          sourceNote: 'Test',
          fileName: 'x.csv',
          bytes,
          ...extra,
        }),
      );
    expect(await start(utf8(''))).toBe('IMPORT_FILE_INVALID:empty');
    expect(await start(utf8('name;english\nKoch;Cook\n'))).toBe('IMPORT_FILE_INVALID:columns');
    expect(await start(utf8('label\n"offen\n'))).toBe('IMPORT_FILE_INVALID:unreadable');
    expect(await start(utf8('label\n'))).toBe('IMPORT_FILE_INVALID:empty');
    expect(await start(utf8('label\nKoch\n'), admin, { sourceNote: '  ' })).toBe('VALIDATION_ERROR:length');
    expect(await start(utf8('label\nKoch\n'), admin, { options: { listKey: 'department' } })).toBe('VALIDATION_ERROR:invalid');
    expect(await start(utf8('label\nKoch\n'), director)).toBe('PERMISSION_DENIED:admin.data_import');
    const template = importTemplate('list-values');
    expect(readCsv(template.bytes).header).toEqual(['label', 'label_en', 'synonyms']);
  });
});

describe('report a problem (RP-1 to RP-6)', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');

  it('sent once with its own reference; the screenshot only for system administration', async () => {
    const id = newId();
    const input = {
      area: 'Aufgaben',
      page: '/tasks',
      occurredAt: new Date().toISOString(),
      description: 'Die Liste bleibt leer, obwohl Aufgaben fällig sind.',
      errorReference: 'abc123',
      screenshot: { type: 'image/png' as const, base64: png },
      context: { viewport: '390x844', language: 'de' },
    };
    const sent = await reportProblem(await as(anna), id, input, unit);
    expect(sent.reference).toMatch(/^P-[2-9A-HJKMNP-Z]{5}$/);
    expect(sent).toMatchObject({ area: 'Aufgaben', errorReference: 'abc123', screenshot: true });
    expect((await reportProblem(await as(anna), id, input, unit)).reference).toBe(sent.reference);
    expect(await answer(reportProblem(await as(anna), newId(), { ...input, description: 'kurz' }))).toBe('VALIDATION_ERROR:length');
    expect(await answer(reportProblem(await as(anna), newId(), { ...input, page: 'tasks' }))).toBe('VALIDATION_ERROR:invalid');
    expect(await answer(reportProblem(await as(anna), newId(), { ...input, screenshot: { type: 'image/png', base64: 'aGFsbG8=' } }))).toBe(
      'VALIDATION_ERROR:type',
    );
    expect((await problemReportScreenshot(await as(admin), id)).contentType).toBe('image/png');
    expect(await answer(problemReportScreenshot(await as(director), id))).toBe('PERMISSION_DENIED:');
    // Another person's id is not theirs to read back.
    expect(await answer(reportProblem(await as(director), id, input, unit))).toBe('NOT_FOUND:');
  });

  it('the message reaches the Super Admin, not the hotel director, never a support account', async () => {
    const id = newId();
    await reportProblem(await as(anna), id, {
      area: 'Start',
      page: '/',
      occurredAt: new Date().toISOString(),
      description: 'Die Startseite lädt heute sehr langsam.',
    });
    const jobs = await ownerQuery<{ data: unknown }>(
      pool,
      `SELECT data FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'recordId' = $1`,
      [id],
    );
    expect(jobs).toHaveLength(1);
    const { runFanout } = await import('../src/platform/notifications/fanout.service');
    for (const job of jobs) await runFanout(job.data as Parameters<typeof runFanout>[0]);
    const told = await ownerQuery<{ recipient_user_id: string }>(pool, `SELECT recipient_user_id FROM notifications WHERE entity_id = $1`, [
      id,
    ]);
    expect(told.map((row) => row.recipient_user_id)).toContain(admin);
    expect(told.map((row) => row.recipient_user_id)).not.toContain(director);
    expect(told.map((row) => row.recipient_user_id)).not.toContain(anna);
    // D-10: a support account holds the right during a support access, and still gets no report.
    const grants = { group: new Map([['admin.system_status_view', { missing: [], scopes: ['ALL'] }]]) };
    expect(handlesProblemReports({ principal: { kind: 'SUPPORT' }, grants } as never)).toBe(false);
    expect(handlesProblemReports({ principal: { kind: 'INTERNAL' }, grants } as never)).toBe(true);
  });
});

// Review 04, F-26 (rules IM-8, RP-7), each point first seen failing.
describe('review 04: small points of import and problem reports', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');

  it('the preview refuses what the import would refuse: a hotel’s own value of that name, an English name that is a value, a name twice in the file (IM-8)', async () => {
    const tag = newId().slice(-5);
    const central = await createMasterValue(await as(admin), newId(), { listKey: 'employee-function', label: `Bankett ${tag}` });
    await createMasterValue(await as(director), newId(), {
      listKey: 'employee-function',
      label: `Hausdame ${tag}`,
      unitId: unit,
      centralMappingId: central.id,
    });
    const id = newId();
    const lines = [
      'label;label_en;synonyms',
      `Hausdame ${tag};;`, // 2: a hotel's own value has this name
      `Service ${tag};Bankett ${tag};`, // 3: the English name is a central value's name
      `Etage ${tag};;Flur ${tag}`, // 4: fine
      `Zimmerdienst ${tag};;Flur ${tag}`, // 5: its synonym is row 4's synonym
      `Flur ${tag};;`, // 6: its name is row 4's synonym
      `Spa ${tag};Etage ${tag};`, // 7: its English name is row 4's name
      `Küche ${tag};Kitchen ${tag};Kochen ${tag}`, // 8: fine
    ];
    await startImport(await as(admin), id, {
      type: 'list-values',
      options: { listKey: 'employee-function' },
      sourceNote: 'Vorschau gegen Import',
      fileName: 'funktionen.csv',
      bytes: utf8(`${lines.join('\n')}\n`),
    });
    await validateImport({ jobId: id });
    const view = await importDetail(await as(admin), id, {});
    const problemsOf = (rowNo: number) => view.rows.find((row) => row.rowNo === rowNo)?.problems ?? [];
    expect(problemsOf(2)).toEqual([{ field: 'label', code: 'local' }]);
    expect(problemsOf(3)).toEqual([{ field: 'label_en', code: 'exists' }]);
    expect(problemsOf(5)).toEqual([{ field: 'synonyms', code: 'twice' }]);
    expect(problemsOf(6)).toEqual([{ field: 'label', code: 'twice' }]);
    expect(problemsOf(7)).toEqual([{ field: 'label_en', code: 'twice' }]);
    expect(view.job.counts).toMatchObject({ valid: 2, errors: 5 });
    // What the preview called valid is what the import writes: nothing is refused at the last step.
    await executeImport(await as(admin), id, view.job.version);
    expect(await runImport({ jobId: id })).toEqual({ imported: 2, skipped: 5 });
  });

  it('an import runs as the person who pressed "Import", and its history names both (IM-8)', async () => {
    const tag = newId().slice(-5);
    const second = await createUser();
    await assignRole(second, 'SA');
    clearGrantCache();
    const id = newId();
    await startImport(await as(admin), id, {
      type: 'list-values',
      options: { listKey: 'employee-function' },
      sourceNote: 'Zwei Personen',
      fileName: 'funktionen.csv',
      bytes: utf8(`label\nPforte ${tag}\n`),
    });
    await validateImport({ jobId: id });
    const view = await importDetail(await as(second), id, {});
    await executeImport(await as(second), id, view.job.version);
    // The job as the queue carries it: it names who pressed "Import".
    const queued = await pool.query<{ data: { jobId: string; userId?: string } }>(
      `SELECT data FROM pgboss.job WHERE name = 'imports.execute' AND data->>'jobId' = $1`,
      [id],
    );
    expect(queued.rows[0]?.data).toEqual({ jobId: id, userId: second });
    await runImport(queued.rows[0]?.data ?? { jobId: id });
    const [value] = await ownerQuery<{ created_by_id: string }>(pool, `SELECT created_by_id FROM master_values WHERE label = $1`, [
      `Pforte ${tag}`,
    ]);
    expect(value?.created_by_id).toBe(second);
    const history = await ownerQuery<{ actor_user_id: string; action: string }>(
      pool,
      `SELECT actor_user_id, action::text FROM audit.entries WHERE entity_type = 'ImportJob' AND entity_id = $1 ORDER BY occurred_at, id`,
      [id],
    );
    expect(history[0]).toMatchObject({ actor_user_id: admin });
    expect(history.filter((entry) => entry.actor_user_id === second).length).toBeGreaterThanOrEqual(1);
    expect(history.at(-1)).toMatchObject({ actor_user_id: second });
  });

  it('a screenshot sent under another person’s report id does not replace theirs (RP-7)', async () => {
    const id = newId();
    const input = {
      area: 'Aufgaben',
      page: '/tasks',
      occurredAt: new Date().toISOString(),
      description: 'Die Liste bleibt leer, obwohl Aufgaben fällig sind.',
      screenshot: { type: 'image/png' as const, base64: png },
    };
    await reportProblem(await as(anna), id, input, unit);
    const before = (await problemReportScreenshot(await as(admin), id)).bytes;
    // The director sends a report under Anna's id, with another picture.
    const other = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from('anders')]).toString('base64');
    expect(await answer(reportProblem(await as(director), id, { ...input, screenshot: { type: 'image/png', base64: other } }, unit))).toBe(
      'NOT_FOUND:',
    );
    expect(Buffer.from((await problemReportScreenshot(await as(admin), id)).bytes).equals(Buffer.from(before))).toBe(true);
    // Anna's own request again does not replace it either.
    await reportProblem(await as(anna), id, { ...input, screenshot: { type: 'image/png', base64: other } }, unit);
    expect(Buffer.from((await problemReportScreenshot(await as(admin), id)).bytes).equals(Buffer.from(before))).toBe(true);
  });

  it('at most `problemReport.maxPerDay` reports per person in a day (RP-7)', async () => {
    const person = await createUser();
    await assignRole(person, 'EMP', unit);
    clearGrantCache();
    const send = async (id = newId()) =>
      answer(
        reportProblem(await as(person), id, {
          area: 'Start',
          page: '/',
          occurredAt: new Date().toISOString(),
          description: 'Die Startseite lädt heute sehr langsam.',
        }),
      );
    const first = newId();
    expect(await send(first)).toBe('ok');
    for (let n = 1; n < 20; n += 1) expect(await send(), `report ${n + 1}`).toBe('ok');
    expect(await send()).toBe('PROBLEM_REPORT_LIMIT:20');
    // The same report again is not a new one; another person is not counted.
    expect(await send(first)).toBe('ok');
    expect(
      await answer(
        reportProblem(await as(anna), newId(), {
          area: 'Start',
          page: '/',
          occurredAt: new Date().toISOString(),
          description: 'Die Startseite lädt heute sehr langsam.',
        }),
      ),
    ).toBe('ok');
    // Reports of the day before do not count.
    await ownerQuery(
      pool,
      `UPDATE problem_reports SET created_at = created_at - interval '25 hours' WHERE reporter_user_id = $1 AND id <> $2`,
      [person, first],
    );
    expect(await send()).toBe('ok');
  });
});
