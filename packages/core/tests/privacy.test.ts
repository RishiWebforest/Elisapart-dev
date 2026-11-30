// Slice 2g part 2: my data & privacy, the requests for one's data, the person export (DP-1 to DP-4,
// DX-1 to DX-6). Written first: a person's export holds nobody else's data.
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  answerDataRequest,
  AppError,
  buildAuthContext,
  clearGrantCache,
  createTask,
  disconnectDb,
  enterDataRequest,
  exportContent,
  logPersonDownload,
  myPrivacy,
  newId,
  personDataExport,
  PERSON_EXPORT_PARTS,
  requestMyData,
  requestPersonExport,
  runExport,
  setPrivacyContact,
  withdrawMyRequest,
  writeComment,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, system } from './helpers';

const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const nameOf = async (id: string) =>
  (await system((tx) => tx.user.findUniqueOrThrow({ where: { id }, select: { displayName: true } }))).displayName;

let unit: string;
let admin: string;
let admin2: string;
let director: string;
let anna: string;
let ben: string;

beforeAll(async () => {
  unit = await createUnit('PVA');
  admin = await createUser();
  await assignRole(admin, 'SA');
  admin2 = await createUser();
  await assignRole(admin2, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unit);
  anna = await createUser();
  await assignRole(anna, 'EMP', unit);
  ben = await createUser();
  await assignRole(ben, 'EMP', unit);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await pool.end();
  await disconnectDb();
});

describe('a person export holds only that person (DX-3)', () => {
  it('her tasks and comments, others by role only; nobody else’s texts or records', async () => {
    const tag = newId().slice(-6);
    const hers = await createTask(await as(director), newId(), {
      unitId: unit,
      title: `Anna Aufgabe ${tag}`,
      description: 'Bitte die Minibar prüfen',
      assigneeUserId: anna,
      dueOn: dayFromToday(2),
    });
    await createTask(await as(director), newId(), {
      unitId: unit,
      title: `Ben Geheim ${tag}`,
      assigneeUserId: ben,
      dueOn: dayFromToday(2),
    });
    await writeComment(await as(anna), newId(), { record: { type: 'Task', id: hers.id }, body: `Annas Kommentar ${tag}` });
    await writeComment(await as(director), newId(), { record: { type: 'Task', id: hers.id }, body: `Direktor Notiz ${tag}` });

    // Anna asks; the Super Admin answers with an export of every part, as CSV.
    const requestId = newId();
    const request = await requestMyData(await as(anna), requestId);
    expect(request).toMatchObject({ state: 'OPEN', source: 'PORTAL', overdue: false });
    const exportId = newId();
    const job = await requestPersonExport(await as(admin), anna, exportId, {
      parts: [...PERSON_EXPORT_PARTS],
      tableFormat: 'CSV',
      requestId,
    });
    expect(job).toMatchObject({ state: 'QUEUED', mine: true });
    expect(await runExport({ jobId: exportId })).toEqual({ rows: PERSON_EXPORT_PARTS.length, state: 'READY' });

    const content = await exportContent(await as(admin), exportId);
    expect(content.contentType).toBe('application/zip');
    const files = unzipSync(new Uint8Array(content.bytes));
    const text = (path: string) => strFromU8(files[path] ?? new Uint8Array());
    expect(Object.keys(files)).toEqual(
      expect.arrayContaining(['README.txt', 'tabellen/Aufgaben.csv', 'tabellen/Kommentare.csv', 'tabellen/Zugriffe.csv']),
    );
    const all = Object.entries(files)
      .filter(([path]) => path.endsWith('.csv') || path.endsWith('.txt'))
      .map(([, bytes]) => strFromU8(bytes))
      .join('\n');
    expect(text('tabellen/Aufgaben.csv')).toContain(`Anna Aufgabe ${tag}`);
    expect(text('tabellen/Aufgaben.csv')).toContain('Hotelleitung · PVA');
    expect(text('tabellen/Kommentare.csv')).toContain(`Annas Kommentar ${tag}`);
    expect(all).not.toContain(`Ben Geheim ${tag}`);
    expect(all).not.toContain(`Direktor Notiz ${tag}`);
    for (const other of [director, ben, admin]) expect(all).not.toContain(await nameOf(other));
    // HR-23: the access of the export itself is in her access log, by role, not by name.
    expect(text('tabellen/Zugriffe.csv')).toContain('EXPORT');
  });

  it('as Excel: one workbook; only the asker downloads; a download is logged', async () => {
    const exportId = newId();
    await requestPersonExport(await as(admin), ben, exportId, {
      parts: ['account', 'work'],
      tableFormat: 'XLSX',
      reason: 'Auskunft per Brief',
    });
    await runExport({ jobId: exportId });
    const files = unzipSync(new Uint8Array((await exportContent(await as(admin), exportId)).bytes));
    expect(Object.keys(files).sort()).toEqual(['README.txt', 'daten.xlsx']);
    // Another Super Admin sees it listed, not to download.
    const page = await personDataExport(await as(admin2), ben);
    expect(page.exports.find((row) => row.id === exportId)).toMatchObject({ state: 'READY', mine: false, parts: ['account', 'work'] });
    expect(await answer(exportContent(await as(admin2), exportId))).toBe('NOT_FOUND');
    await logPersonDownload(await as(admin), exportId);
    const logged = await ownerQuery<{ n: string }>(
      pool,
      `SELECT count(*) AS n FROM audit.sensitive_access WHERE entity_id = $1 AND access_type = 'DOWNLOAD_FILE'`,
      [ben],
    );
    expect(Number(logged[0]?.n)).toBe(1);
  });

  it('only the Super Admin; a reason or an open request; one export at a time; parts that exist', async () => {
    expect(await answer(personDataExport(await as(director), anna))).toBe('PERMISSION_DENIED');
    expect(
      await answer(requestPersonExport(await as(director), anna, newId(), { parts: ['account'], tableFormat: 'CSV', reason: 'x' })),
    ).toBe('PERMISSION_DENIED');
    const ctx = await as(admin2);
    expect(await answer(requestPersonExport(ctx, anna, newId(), { parts: ['account'], tableFormat: 'CSV' }))).toBe('VALIDATION_ERROR');
    expect(await answer(requestPersonExport(ctx, anna, newId(), { parts: [], tableFormat: 'CSV', reason: 'x' }))).toBe('VALIDATION_ERROR');
    expect(await answer(requestPersonExport(ctx, anna, newId(), { parts: ['salary'], tableFormat: 'CSV', reason: 'x' }))).toBe(
      'VALIDATION_ERROR',
    );
    expect(await answer(requestPersonExport(ctx, anna, newId(), { parts: ['account'], tableFormat: 'PDF', reason: 'x' }))).toBe(
      'VALIDATION_ERROR',
    );
    const first = newId();
    await requestPersonExport(ctx, anna, first, { parts: ['account'], tableFormat: 'CSV', reason: 'Prüfung' });
    expect((await requestPersonExport(ctx, anna, first, { parts: ['views'], tableFormat: 'CSV', reason: 'x' })).parts).toEqual(['account']);
    expect(await answer(requestPersonExport(ctx, anna, newId(), { parts: ['account'], tableFormat: 'CSV', reason: 'x' }))).toBe(
      'EXPORT_RUNNING',
    );
    await runExport({ jobId: first });
  });
});

describe('requests for one’s data (DP-1 to DP-4)', () => {
  it('one open per person; withdrawn; entered by the Super Admin; answered tells the person', async () => {
    const id = newId();
    const opened = await requestMyData(await as(ben), id);
    expect((await requestMyData(await as(ben), id)).id).toBe(id);
    expect(await answer(requestMyData(await as(ben), newId()))).toBe('DUPLICATE');
    // Another person sees nothing of it.
    expect(await answer(requestMyData(await as(anna), id))).not.toBe('ok');
    expect((await myPrivacy(await as(ben))).request).toMatchObject({ id, state: 'OPEN' });
    expect(await answer(withdrawMyRequest(await as(ben), id, opened.version + 1))).toBe('VERSION_CONFLICT');
    expect((await withdrawMyRequest(await as(ben), id, opened.version)).state).toBe('WITHDRAWN');

    // By letter, entered by the Super Admin: the day it arrived, a reference; not in the future.
    expect(await answer(enterDataRequest(await as(admin), ben, newId(), { receivedOn: dayFromToday(1), reference: 'Brief' }))).toBe(
      'VALIDATION_ERROR',
    );
    expect(await answer(enterDataRequest(await as(director), ben, newId(), { receivedOn: dayFromToday(-2), reference: 'Brief' }))).toBe(
      'PERMISSION_DENIED',
    );
    const entered = await enterDataRequest(await as(admin), ben, newId(), { receivedOn: dayFromToday(-2), reference: 'Brief vom Montag' });
    expect(entered).toMatchObject({ source: 'ENTERED', state: 'OPEN', reference: 'Brief vom Montag', receivedOn: dayFromToday(-2) });
    expect(entered.answerBy).toBe(dayFromToday(28));
    expect(await answer(answerDataRequest(await as(admin), entered.id, { version: entered.version, handedOverOn: dayFromToday(-3) }))).toBe(
      'VALIDATION_ERROR',
    );
    const answered = await answerDataRequest(await as(admin), entered.id, { version: entered.version, handedOverOn: dayFromToday(0) });
    expect(answered).toMatchObject({ state: 'ANSWERED', answeredOn: dayFromToday(0) });
    expect(await answer(answerDataRequest(await as(admin), entered.id, { version: answered.version, handedOverOn: dayFromToday(0) }))).toBe(
      'INVALID_STATE',
    );
    expect((await myPrivacy(await as(ben))).request).toMatchObject({ id: entered.id, state: 'ANSWERED' });
    const told = await ownerQuery<{ n: string }>(pool, `SELECT count(*) AS n FROM audit.entries WHERE entity_id = $1`, [entered.id]);
    expect(Number(told[0]?.n)).toBe(2);
  });

  it('the privacy contact: set by the Super Admin only, shown to everyone', async () => {
    expect(await answer(setPrivacyContact(await as(director), { name: 'x', email: '' }))).toBe('PERMISSION_DENIED');
    expect(await answer(setPrivacyContact(await as(admin), { name: 'Datenschutz', email: 'kein-mail' }))).toBe('VALIDATION_ERROR');
    await setPrivacyContact(await as(admin), { name: 'Marlene Vogt (Zentrale)', email: 'datenschutz@example.test' });
    expect((await myPrivacy(await as(anna))).contact).toEqual({ name: 'Marlene Vogt (Zentrale)', email: 'datenschutz@example.test' });
    expect((await myPrivacy(await as(anna))).answerDays).toBe(30);
  });
});
