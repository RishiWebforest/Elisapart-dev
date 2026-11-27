// Slice 2f part 1: search (SE-1 to SE-10) and the archive (AR-1 to AR-4). Written first: search never
// finds, counts or quotes a record the reader may not open.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  announceUpload,
  archiveNotifications,
  buildAuthContext,
  cancelTask,
  clearGrantCache,
  completeTask,
  createTask,
  disconnectDb,
  listArchive,
  listTasks,
  newId,
  reindexSearch,
  reopenTask,
  search,
  updateTask,
  uploadContent,
  type CreateTaskInput,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { indexSearch, ownerPool, ownerQuery, processUploads, samplePdf, scanUploads } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday } from './helpers';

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

  it('accounts, hotels and employees only for who may see them; the offices have no search', async () => {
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
