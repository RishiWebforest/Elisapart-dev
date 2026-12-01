// Slice 2f part 1: search (SE-1 to SE-10) and the archive (AR-1 to AR-4). Written first: search never
// finds, counts or quotes a record the reader may not open.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addAssignment,
  AppError,
  announceUpload,
  archiveNotifications,
  buildAuthContext,
  cancelTask,
  clearGrantCache,
  completeTask,
  createDepartment,
  createEmployee,
  createTask,
  disconnectDb,
  listArchive,
  listTasks,
  newId,
  reindexSearch,
  reopenTask,
  search,
  setUnitDepartment,
  updateAccount,
  updateTask,
  uploadContent,
  writeComment,
  type CreateTaskInput,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { indexRecord } from '../src/platform/search';
import { indexSearch, ownerPool, ownerQuery, processUploads, samplePdf, scanUploads } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues } from './helpers';

let unitA: string;
let unitB: string;
let admin: string;
let director: string;
let directorB: string;
let anna: string;
let ben: string;
let office: string;
const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
/** A word no other test uses, so counts are exact. */
const tag = `x${newId().slice(-6)}`;
const task = (overrides: Partial<CreateTaskInput> = {}): CreateTaskInput => ({
  unitId: unitA,
  title: `Duschköpfe ${tag} prüfen`,
  description: null,
  assigneeUserId: anna,
  dueOn: dayFromToday(3),
  ...overrides,
});
const ids = async (userId: string, q: string, extra: Record<string, unknown> = {}) =>
  (await search(await as(userId), { q, ...extra })).items.map((hit) => hit.id);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function upload(userId: string, taskId: string, bytes: Buffer, fileName: string) {
  const ctx = await as(userId);
  const id = newId();
  const announced = await announceUpload(ctx, id, {
    fileName,
    sizeBytes: bytes.length,
    sha256: sha(bytes),
    target: { recordType: 'Task', recordId: taskId, purpose: 'attachment' },
    onDuplicate: 'new',
  });
  if (announced.status !== 'ready') throw new Error(announced.status);
  const file = await uploadContent(ctx, id, bytes);
  await scanUploads();
  await processUploads();
  return file;
}

beforeAll(async () => {
  unitA = await createUnit('SXA');
  unitB = await createUnit('SXB');
  admin = await createUser();
  await assignRole(admin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
  directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
  anna = await createUser();
  await assignRole(anna, 'EMP', unitA);
  ben = await createUser();
  await assignRole(ben, 'EMP', unitA);
  office = await createUser({ kind: 'PAYROLL_OFFICE' });
  await assignRole(office, 'PO', unitA);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await pool.end();
  await disconnectDb();
});

describe('search finds only what the reader may open (SE-3, written first)', () => {
  it('tasks: the own scope, the hotel, other hotels; counts and archive the same', async () => {
    const annas = await createTask(await as(director), newId(), task());
    const bens = await createTask(await as(director), newId(), task({ assigneeUserId: ben, title: `Duschwand ${tag} Haus 2` }));
    const other = await createTask(
      await as(directorB),
      newId(),
      task({ unitId: unitB, assigneeUserId: directorB, title: `Duschtür ${tag} Werder` }),
    );
    await indexSearch();
    expect(await ids(anna, `dusch ${tag}`)).toEqual([annas.id]);
    expect((await ids(director, `dusch ${tag}`)).sort()).toEqual([annas.id, bens.id].sort());
    expect((await ids(admin, `dusch ${tag}`)).sort()).toEqual([annas.id, bens.id, other.id].sort());
    const counted = await search(await as(anna), { q: `dusch ${tag}` });
    expect(counted).toMatchObject({ total: 1, counts: { task: 1 } });
    // Given to Ben: gone for Anna at once (her own scope), there for Ben.
    await updateTask(await as(director), annas.id, { version: annas.version, assigneeUserId: ben });
    await indexSearch();
    expect(await ids(anna, `dusch ${tag}`)).toEqual([]);
    expect((await ids(ben, `dusch ${tag}`)).sort()).toEqual([annas.id, bens.id].sort());
  });

  // The employee case is in "review 04: small points of search" below (it needs a department and a function).
  it('accounts and hotels only for who may see them; the offices have no search', async () => {
    await reindexSearch({ kind: 'hotel' });
    const unitHits = async (userId: string) => (await search(await as(userId), { q: 'SXA', kind: 'hotel' })).items.map((hit) => hit.id);
    expect(await unitHits(admin)).toContain(unitA);
    expect(await unitHits(anna)).toEqual([]);
    expect(await unitHits(directorB)).toEqual([]);
    await reindexSearch({ kind: 'account' });
    const people = async (userId: string) => (await search(await as(userId), { q: 'Test User', kind: 'account' })).total;
    expect(await people(admin)).toBeGreaterThan(0);
    expect(await people(anna)).toBe(0);
    expect(await answer(search(await as(office), { q: 'Dusche' }))).toBe('PERMISSION_DENIED');
  });
});

describe('search finds (SE-1, SE-2, SE-5, SE-7)', () => {
  it('by word forms, without accents, by number, by period and kind; too short is refused', async () => {
    const made = await createTask(
      await as(director),
      newId(),
      task({ title: `Kühlraum ${tag} Temperatur`, description: 'Die Türen der Kühlzellen schließen nicht.' }),
    );
    await indexSearch();
    expect(await ids(director, `kuhlraum ${tag}`)).toEqual([made.id]);
    expect(await ids(director, `Türen ${tag}`)).toEqual([made.id]);
    expect(await ids(director, `temperaturen ${tag}`)).toEqual([made.id]);
    expect(await ids(director, made.number)).toEqual([made.id]);
    expect(await ids(director, `kühlraum ${tag}`, { kind: 'file' })).toEqual([]);
    expect(await ids(director, `kühlraum ${tag}`, { unit: unitB })).toEqual([]);
    expect(await ids(director, `kühlraum ${tag}`, { from: dayFromToday(10) })).toEqual([]);
    expect(await answer(search(await as(director), { q: 'k' }))).toBe('VALIDATION_ERROR');
    expect(await answer(search(await as(director), { q: 'kühl', from: '2026-02-30' }))).toBe('VALIDATION_ERROR');
  });

  it('a word inside a PDF, with the sentence and its page; only for who may see the task', async () => {
    const made = await createTask(await as(director), newId(), task({ title: `Handbuch ${tag}` }));
    const file = await upload(anna, made.id, samplePdf(3, `Entkalkung${tag} quartalsweise`), 'SOP Duschen.pdf');
    await indexSearch();
    const found = await search(await as(anna), { q: `entkalkung${tag} 3` });
    expect(found.items.map((hit) => hit.id)).toEqual([file.id]);
    expect(found.items[0]).toMatchObject({ kind: 'file', page: 3, href: `/tasks/${made.id}?file=${file.id}&page=3` });
    expect(found.items[0]?.snippet).toContain(`Entkalkung${tag}`);
    expect(await ids(ben, `entkalkung${tag}`)).toEqual([]);
    expect(await ids(directorB, `entkalkung${tag}`)).toEqual([]);
  });
});

describe('the archive (AR-1 to AR-4)', () => {
  it('closed tasks are archived, reopened ones are not; History keeps 30 days; search marks them', async () => {
    const done = await createTask(await as(director), newId(), task({ title: `Abfluss ${tag} reinigen` }));
    const closed = await completeTask(await as(anna), done.id, { version: done.version });
    const gone = await createTask(await as(director), newId(), task({ title: `Abfluss ${tag} alt` }));
    await cancelTask(await as(director), gone.id, { version: gone.version, reason: 'Doppelt' });
    await indexSearch();
    const archive = await listArchive(await as(anna), { q: tag });
    expect(archive.items.map((row) => row.id).sort()).toEqual([done.id, gone.id].sort());
    expect((await listArchive(await as(ben), { q: tag })).items).toEqual([]);
    expect((await ids(anna, `abfluss ${tag}`, { state: 'archive' })).sort()).toEqual([done.id, gone.id].sort());
    expect(await ids(anna, `abfluss ${tag}`, { state: 'active' })).toEqual([]);
    expect((await search(await as(anna), { q: `abfluss ${tag}` })).archivedOnly).toBe(true);
    // History: the last 30 days only.
    await ownerQuery(pool, `UPDATE tasks SET archived_at = now() - interval '40 days' WHERE id = $1`, [gone.id]);
    const history = await listTasks(await as(anna), { tab: 'history', limit: 100 });
    expect(history.items.map((row) => row.id)).toContain(done.id);
    expect(history.items.map((row) => row.id)).not.toContain(gone.id);
    // Reopened: back in the daily lists, out of the archive.
    await reopenTask(await as(director), done.id, { version: closed.version, reason: 'Nochmal' });
    await indexSearch();
    expect((await listArchive(await as(anna), { q: tag })).items.map((row) => row.id)).toEqual([gone.id]);
    expect(await ids(anna, `abfluss ${tag}`, { state: 'active' })).toEqual([done.id]);
  });

  it('old read Info Board messages are archived nightly, mandatory and unread ones stay', async () => {
    const person = await createUser();
    const rows = [
      { read: true, mandatory: false, days: 100, archived: true },
      { read: true, mandatory: true, days: 100, archived: false },
      { read: false, mandatory: false, days: 100, archived: false },
      { read: true, mandatory: false, days: 10, archived: false },
    ];
    const made: string[] = [];
    for (const row of rows) {
      const id = newId();
      made.push(id);
      await ownerQuery(
        pool,
        `INSERT INTO notifications (id, recipient_user_id, event_type_key, entity_type, entity_id, mandatory, emergency, read_at, created_at, dedupe_key)
         VALUES ($1::uuid, $2, 'tasks.task.assigned', 'Task', $1::uuid, $3, false, $4, now() - ($5 || ' days')::interval, $1::text)`,
        [id, person, row.mandatory, row.read ? new Date() : null, String(row.days)],
      );
    }
    await archiveNotifications();
    const after = await ownerQuery<{ id: string; archived_at: Date | null }>(
      pool,
      `SELECT id, archived_at FROM notifications WHERE id = ANY($1::uuid[])`,
      [made],
    );
    expect(made.map((id) => after.find((row) => row.id === id)?.archived_at !== null)).toEqual(rows.map((row) => row.archived));
  });
});

// Review 04, F-24 (rule SE-11), each point first seen failing.
describe('review 04: small points of search (SE-11)', () => {
  it('a file on a comment follows its task when the task changes hands', async () => {
    const word = `kommentarwort${tag}`;
    const made = await createTask(await as(director), newId(), task({ title: `Übergabe ${tag}` }));
    const commentId = newId();
    await writeComment(await as(anna), commentId, { record: { type: 'Task', id: made.id }, body: 'Mit Anhang' });
    const ctx = await as(anna);
    const uploadId = newId();
    const bytes = samplePdf(1, word);
    const announced = await announceUpload(ctx, uploadId, {
      fileName: 'anhang.pdf',
      sizeBytes: bytes.length,
      sha256: sha(bytes),
      target: { recordType: 'Comment', recordId: commentId },
      onDuplicate: 'new',
    });
    if (announced.status !== 'ready') throw new Error(announced.status);
    const file = await uploadContent(ctx, uploadId, bytes);
    await scanUploads();
    await processUploads();
    await indexSearch();
    expect(await ids(anna, word)).toEqual([file.id]);
    expect(await ids(ben, word)).toEqual([]);
    // The task goes to Ben: the file on its comment is his to find now, and no longer Anna's.
    await updateTask(await as(director), made.id, { version: made.version, assigneeUserId: ben });
    await indexSearch();
    expect(await ids(ben, word)).toEqual([file.id]);
    expect(await ids(anna, word)).toEqual([]);
  });

  it('a person who was renamed is found by the new name: their tasks carry it', async () => {
    const person = await createUser();
    await assignRole(person, 'EMP', unitA);
    clearGrantCache();
    const rename = async (lastName: string) => {
      const [row] = await ownerQuery<{ version: number }>(pool, `SELECT version FROM users WHERE id = $1`, [person]);
      await updateAccount(await as(admin), person, { version: row?.version ?? 1, firstName: 'Mira', lastName });
    };
    await rename(`Altmann${tag}`);
    const made = await createTask(await as(director), newId(), task({ title: `Bettwäsche ${tag}`, assigneeUserId: person }));
    await indexSearch();
    expect(await ids(director, `Altmann${tag}`, { kind: 'task' })).toEqual([made.id]);
    await rename(`Neuberg${tag}`);
    await indexSearch();
    expect(await ids(director, `Neuberg${tag}`, { kind: 'task' })).toEqual([made.id]);
    expect(await ids(director, `Altmann${tag}`, { kind: 'task' })).toEqual([]);
    const hit = (await search(await as(director), { q: `Neuberg${tag}`, kind: 'task' })).items[0];
    expect(hit?.subtitle).toContain(`Mira Neuberg${tag}`);
  });

  it('the period of a search goes by the day in Berlin', async () => {
    // A task due on a day: found for exactly that day (its moment is 23:00 or 22:00 of the day before in UTC).
    const due = dayFromToday(5);
    const made = await createTask(await as(director), newId(), task({ title: `Stichtag ${tag}`, dueOn: due }));
    await indexSearch();
    expect(await ids(director, `stichtag ${tag}`, { from: due, to: due })).toEqual([made.id]);
    expect(await ids(director, `stichtag ${tag}`, { to: dayFromToday(4) })).toEqual([]);
    expect(await ids(director, `stichtag ${tag}`, { from: dayFromToday(6) })).toEqual([]);
    // A task closed half an hour after midnight in Berlin belongs to the new day, although it is still the
    // day before in UTC.
    const closed = await createTask(await as(director), newId(), task({ title: `Mitternacht ${tag}` }));
    await ownerQuery(pool, `UPDATE tasks SET status = 'COMPLETED', completed_at = $2, archived_at = $2 WHERE id = $1`, [
      closed.id,
      '2026-11-10T23:30:00Z',
    ]);
    await indexRecord({ type: 'Task', id: closed.id });
    expect(await ids(director, `mitternacht ${tag}`, { from: '2026-11-11', to: '2026-11-11' })).toEqual([closed.id]);
    expect(await ids(director, `mitternacht ${tag}`, { from: '2026-11-10', to: '2026-11-10' })).toEqual([]);
  });

  it('employees only for who may see them; a hit shows the function of a hotel the reader sees, never another hotel’s', async () => {
    const suffix = newId().slice(-6);
    const functions = await functionValues([`Empfang ${suffix}`, `Springerin ${suffix}`]);
    const department = await createDepartment(await as(admin), newId(), {
      code: `SX${suffix}`.toUpperCase(),
      name: `Empfang (Suche) ${suffix}`,
    });
    const inA = (await setUnitDepartment(await as(director), unitA, department.id, true)).inUnit?.unitDepartmentId as string;
    const inB = (await setUnitDepartment(await as(directorB), unitB, department.id, true)).inUnit?.unitDepartmentId as string;
    const lastName = `Suchmann${tag}`;
    const created = await createEmployee(await as(director), newId(), {
      employeeNumber: `SX-${suffix}`,
      firstName: 'Ilka',
      lastName,
      email: `ilka-${suffix}@example.test`,
      phone: '+49 331 555 1010',
      entryDate: dayFromToday(-400),
      unitId: unitA,
      unitDepartmentId: inA,
      functionValueId: functions[`Empfang ${suffix}`] as string,
    });
    await indexSearch();
    const hits = async (userId: string) => (await search(await as(userId), { q: lastName, kind: 'employee' })).items;
    // Hotel A's director and the Super Admin find her; hotel B's director and an employee do not.
    expect((await hits(director)).map((hit) => hit.id)).toEqual([created.id]);
    expect((await hits(admin)).map((hit) => hit.id)).toEqual([created.id]);
    expect(await hits(directorB)).toEqual([]);
    expect(await hits(anna)).toEqual([]);
    expect((await hits(director))[0]?.subtitle).toContain(`Empfang ${suffix}`);

    // She also works in hotel B from today, as something else.
    await addAssignment(await as(admin), created.id, newId(), {
      unitId: unitB,
      unitDepartmentId: inB,
      functionValueId: functions[`Springerin ${suffix}`] as string,
      effectiveFrom: dayFromToday(0),
    });
    await indexSearch();
    const forB = (await hits(directorB))[0];
    expect(forB?.id).toBe(created.id);
    expect(forB?.subtitle).toContain(`Springerin ${suffix}`);
    expect(forB?.subtitle ?? '').not.toContain(`Empfang ${suffix}`);
    expect((await hits(director))[0]?.subtitle).toContain(`Empfang ${suffix}`);
    expect((await hits(director))[0]?.subtitle ?? '').not.toContain(`Springerin ${suffix}`);
    // Nobody finds a person by a function they do not see.
    expect((await search(await as(directorB), { q: `Empfang ${suffix}`, kind: 'employee' })).items).toEqual([]);
  });
});
