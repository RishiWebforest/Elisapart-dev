// Slice 2e part 2: tasks from templates (TK-1), proof (TK-2), checklists (TK-3, CL-1 to CL-6), compliance
// reminders (TK-4), "given by me" (TK-6), recurring series (RC-1 to RC-5), the same moment.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  announceUpload,
  answerItem,
  buildAuthContext,
  cancelTask,
  clearGrantCache,
  completeTask,
  createSeries,
  createTask,
  createTemplate,
  disconnectDb,
  endSeries,
  getChecklist,
  getSeries,
  getTask,
  listTasks,
  newId,
  reopenTask,
  reviewTask,
  runRecurringTasks,
  updateSeries,
  uploadContent,
  type CreateTaskInput,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { deliverNotifications, ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday } from './helpers';

let unit: string;
let other: string;
let admin: string;
let director: string;
let anna: string;
let ben: string;
const owner = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const failure = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return null;
  } catch (error) {
    return error instanceof AppError ? { code: error.code, details: error.details } : { code: String(error) };
  }
};
const unique = (name: string) => `${name} ${newId().slice(-6)}`;
const task = (overrides: Partial<CreateTaskInput> = {}): CreateTaskInput => ({
  unitId: unit,
  title: unique('Duschköpfe prüfen'),
  description: null,
  assigneeUserId: anna,
  dueOn: dayFromToday(3),
  ...overrides,
});
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

async function attach(userId: string, recordType: string, recordId: string, purpose: string, image = false) {
  const ctx = await as(userId);
  const id = newId();
  // A different image each time: the same content twice would be offered as a duplicate.
  const bytes = image ? Buffer.concat([tinyPng, Buffer.from(newId())]) : Buffer.from(`%PDF-1.7\n% ${newId()}\n%%EOF\n`);
  const announced = await announceUpload(ctx, id, {
    fileName: image ? 'foto.png' : 'nachweis.pdf',
    sizeBytes: bytes.length,
    sha256: sha(bytes),
    target: { recordType, recordId, purpose },
    onDuplicate: 'new',
  });
  if (announced.status !== 'ready') throw new Error(announced.status);
  return uploadContent(ctx, id, bytes);
}

async function template(kind: 'TASK' | 'CHECKLIST', use: 'LOCKED' | 'ADJUSTABLE', content: Record<string, unknown> = {}, by = admin) {
  const id = newId();
  await createTemplate(await as(by), id, {
    kind,
    name: unique(kind === 'TASK' ? 'Monatsstatistik' : 'Wäschebestand'),
    use: by === admin ? use : 'LOCAL',
    ...(by === admin ? {} : { unitId: unit }),
    content: {
      title: 'Aus der Vorlage',
      description: 'Beschreibung der Vorlage',
      reviewRequired: false,
      proofRequired: false,
      compliance: false,
      ...(kind === 'CHECKLIST'
        ? {
            reviewRequired: true,
            items: [
              { label: 'Laken gezählt', kind: 'NUMBER', photoRequired: false, target: 40 },
              { label: 'Regal sauber', kind: 'PASS_FAIL', photoRequired: true, target: null },
              { label: 'Liste abgelegt', kind: 'CHECK', photoRequired: false, target: null },
            ],
          }
        : {}),
      ...content,
    },
  } as never);
  return id;
}

const tasksOfSeries = async (seriesId: string) =>
  await ownerQuery<{ id: string; occurrence_on: string; title: string }>(
    owner,
    `SELECT id, to_char(occurrence_on, 'YYYY-MM-DD') AS occurrence_on, title FROM tasks WHERE series_id = $1 ORDER BY occurrence_on`,
    [seriesId],
  );

beforeAll(async () => {
  unit = await createUnit('SRA');
  other = await createUnit('SRB');
  admin = await createUser();
  await assignRole(admin, 'SA');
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
  await owner.end();
  await disconnectDb();
});

describe('a task from a template (TK-1)', () => {
  it('a locked template decides what it fills in; an adjustable one takes what was sent', async () => {
    const locked = await template('TASK', 'LOCKED', { proofRequired: true, compliance: true });
    const made = await createTask(
      await as(director),
      newId(),
      task({ templateId: locked, description: 'Eigene', proofRequired: false, compliance: false }),
    );
    expect(made).toMatchObject({ kind: 'COMPLIANCE', proofRequired: true, compliance: true, description: 'Beschreibung der Vorlage' });
    expect(made.template).toMatchObject({ id: locked, versionNo: 1 });
    const adjustable = await template('TASK', 'ADJUSTABLE', { proofRequired: true });
    const own = await createTask(
      await as(director),
      newId(),
      task({ templateId: adjustable, description: 'Eigene', proofRequired: false }),
    );
    expect(own).toMatchObject({ kind: 'ONE_OFF', proofRequired: false, description: 'Eigene' });
  });

  it('a template of another hotel, or not one at all, is not usable here', async () => {
    const theirs = newId();
    const directorB = await createUser();
    await assignRole(directorB, 'LA', other);
    await createTemplate(await as(directorB), theirs, {
      kind: 'TASK',
      name: unique('Fremd'),
      use: 'LOCAL',
      unitId: other,
      content: { title: 'x', description: null, reviewRequired: false, proofRequired: false, compliance: false },
    } as never);
    expect(await failure(createTask(await as(director), newId(), task({ templateId: theirs })))).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ field: 'templateId' }],
    });
    expect(await answer(createTask(await as(director), newId(), task({ templateId: 'kein-id' })))).toBe('VALIDATION_ERROR');
  });
});

describe('proof (TK-2)', () => {
  it('"done" needs a file on the task; then it is accepted', async () => {
    const made = await createTask(await as(director), newId(), task({ proofRequired: true }));
    expect((await getTask(await as(anna), made.id)).proofMissing).toBe(true);
    expect(await failure(completeTask(await as(anna), made.id, { version: made.version }))).toMatchObject({ code: 'PROOF_REQUIRED' });
    await attach(anna, 'Task', made.id, 'attachment');
    const seen = await getTask(await as(anna), made.id);
    expect(seen.proofMissing).toBe(false);
    expect((await completeTask(await as(anna), made.id, { version: seen.version })).status).toBe('COMPLETED');
  });
});

describe('a checklist (TK-3, CL-1 to CL-6)', () => {
  it('copied from the template; the first answer starts the task; failed needs a comment and the photo; locked for review', async () => {
    const checklistTemplate = await template('CHECKLIST', 'LOCKED');
    const made = await createTask(await as(director), newId(), task({ templateId: checklistTemplate }));
    expect(made).toMatchObject({ kind: 'CHECKLIST', reviewRequired: true, checklist: { total: 3, done: 0, failed: 0 } });
    let run = await getChecklist(await as(anna), made.id);
    expect(run.items.map((item) => [item.position, item.kind, item.target])).toEqual([
      [1, 'NUMBER', 40],
      [2, 'PASS_FAIL', null],
      [3, 'CHECK', null],
    ]);
    expect(run.may).toEqual({ answer: true, finish: false });
    // Who manages tasks may answer too (as for "done"); someone else of the hotel does not see it.
    expect((await getChecklist(await as(director), made.id)).may.answer).toBe(true);
    expect(await answer(answerItem(await as(ben), made.id, 1, { version: 1, result: 'DONE', valueNumber: 40 }))).toBe('NOT_FOUND');
    run = await answerItem(await as(anna), made.id, 1, { version: 1, result: 'DONE', valueNumber: 38 });
    expect(run).toMatchObject({ status: 'IN_PROGRESS', counts: { done: 1, open: 2 } });
    expect(run.items[0]).toMatchObject({ valueNumber: 38, result: 'DONE' });
    expect(await failure(completeTask(await as(anna), made.id, { version: run.taskVersion }))).toMatchObject({
      code: 'CHECKLIST_INCOMPLETE',
      details: [{ field: 'checklist', message: '2,3' }],
    });
    // CL-3, CL-4.
    expect(await failure(answerItem(await as(anna), made.id, 2, { version: 1, result: 'FAILED' }))).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ field: 'comment' }],
    });
    expect(await answer(answerItem(await as(anna), made.id, 2, { version: 1, result: 'FAILED', comment: 'Staub' }))).toBe('PHOTO_REQUIRED');
    expect(await answer(answerItem(await as(anna), made.id, 3, { version: 1, result: 'FAILED', comment: 'x' }))).toBe('VALIDATION_ERROR');
    await attach(anna, 'ChecklistItem', run.items[1]?.id ?? '', 'photo', true);
    run = await answerItem(await as(anna), made.id, 2, { version: 1, result: 'FAILED', comment: 'Staub im Regal' });
    expect(run.items[1]).toMatchObject({ result: 'FAILED', comment: 'Staub im Regal', photos: 1 });
    // A stale item version.
    expect(await answer(answerItem(await as(anna), made.id, 2, { version: 1, result: 'DONE' }))).toBe('VERSION_CONFLICT');
    // CL-5: told once per item, also when it fails again.
    run = await answerItem(await as(anna), made.id, 2, { version: 2, result: 'OPEN' });
    run = await answerItem(await as(anna), made.id, 2, { version: 3, result: 'FAILED', comment: 'Immer noch Staub' });
    await deliverNotifications();
    const told = await ownerQuery<{ n: string }>(
      owner,
      `SELECT count(*) AS n FROM notifications WHERE event_type_key = 'tasks.checklist.failed' AND entity_id = $1 AND recipient_user_id = $2`,
      [made.id, director],
    );
    expect(Number(told[0]?.n)).toBe(1);
    run = await answerItem(await as(anna), made.id, 3, { version: 1, result: 'DONE' });
    expect(run.may.finish).toBe(true);
    const handedIn = await completeTask(await as(anna), made.id, { version: run.taskVersion });
    expect(handedIn.status).toBe('FOR_REVIEW');
    // Done and failed are counted apart (a failed item is answered, not done).
    expect(handedIn.checklist).toEqual({ total: 3, done: 2, failed: 1 });
    // CL-6: locked while with the reviewer, in the service and in the database.
    expect(await answer(answerItem(await as(anna), made.id, 3, { version: 2, result: 'OPEN' }))).toBe('INVALID_STATE');
    await expect(ownerQuery(owner, `UPDATE checklist_items SET result = 'OPEN' WHERE id = $1`, [run.items[2]?.id ?? ''])).rejects.toThrow(
      /CHECKLIST_LOCKED/,
    );
    // Sent back: open again.
    const returned = await reviewTask(await as(director), made.id, {
      version: handedIn.version,
      decision: 'return',
      comment: 'Regal nochmal',
    } as never);
    expect(returned.status).toBe('IN_PROGRESS');
    expect((await getChecklist(await as(anna), made.id)).may.answer).toBe(true);
  });

  it('the same moment: two answers to one item; "done" while the last item is answered', async () => {
    const checklistTemplate = await template('CHECKLIST', 'ADJUSTABLE', {
      reviewRequired: false,
      items: [{ label: 'Eins', kind: 'CHECK', photoRequired: false, target: null }],
    });
    const made = await createTask(await as(director), newId(), task({ templateId: checklistTemplate }));
    const results = await Promise.all([
      answer(answerItem(await as(anna), made.id, 1, { version: 1, result: 'DONE' })),
      answer(answerItem(await as(anna), made.id, 1, { version: 1, result: 'DONE' })),
    ]);
    expect(results.sort()).toEqual(['VERSION_CONFLICT', 'ok']);
    const second = await createTask(await as(director), newId(), task({ templateId: checklistTemplate }));
    const started = await answerItem(await as(anna), second.id, 1, { version: 1, result: 'DONE' });
    await answerItem(await as(anna), second.id, 1, { version: 2, result: 'OPEN' });
    const [answered, done] = await Promise.all([
      answer(answerItem(await as(anna), second.id, 1, { version: 3, result: 'DONE' })),
      answer(completeTask(await as(anna), second.id, { version: started.taskVersion })),
    ]);
    // Either "done" came first and was refused, or it came second with the item answered.
    expect([answered, done].includes('ok')).toBe(true);
    const final = await getTask(await as(anna), second.id);
    expect(final.status === 'COMPLETED' ? (await getChecklist(await as(anna), second.id)).counts.open : 0).toBe(0);
  });
});

describe('compliance reminders (TK-4)', () => {
  it('the standard reminders before the day besides the task reminders; cancelled when done', async () => {
    const made = await createTask(await as(director), newId(), task({ compliance: true, dueOn: dayFromToday(10) }));
    const planned = async () =>
      await ownerQuery<{ purpose: string; state: string }>(
        owner,
        `SELECT purpose, state FROM reminders WHERE entity_id = $1 ORDER BY generation, position`,
        [made.id],
      );
    // reminder.standard.offsetsDays [7, 1, 0]: 7 and 1 days ahead; the day itself is the "due" reminder.
    expect((await planned()).map((row) => row.purpose)).toEqual(['ahead', 'ahead', 'due', 'overdue']);
    await completeTask(await as(anna), made.id, { version: made.version });
    expect((await planned()).every((row) => row.state === 'CANCELLED')).toBe(true);
  });
});

describe('"given by me" and the closing facts (TK-6, rows 16 and 18)', () => {
  it('lists what I gave others; shows who cancelled, and who reopened and why', async () => {
    const made = await createTask(await as(anna), newId(), task({ assigneeUserId: ben }));
    const given = await listTasks(await as(anna), { unitId: unit, scope: 'given', tab: 'upcoming' } as never);
    expect(given.scope).toBe('given');
    expect(given.items.map((row) => row.id)).toContain(made.id);
    expect(
      (await listTasks(await as(ben), { unitId: unit, scope: 'given', tab: 'upcoming' } as never)).items.map((row) => row.id),
    ).not.toContain(made.id);
    const done = await completeTask(await as(ben), made.id, { version: made.version });
    const reopened = await reopenTask(await as(anna), made.id, { version: done.version, reason: 'Fleck übersehen' });
    expect(reopened.reopened).toMatchObject({ reason: 'Fleck übersehen' });
    const cancelled = await cancelTask(await as(anna), made.id, { version: reopened.version, reason: 'Doppelt' });
    expect(cancelled.cancelledBy).toBeTruthy();
    expect(cancelled.reopened).toBeNull();
  });
});

describe('recurring tasks (RC-1 to RC-5)', () => {
  const series = (overrides: Record<string, unknown> = {}) => ({
    unitId: unit,
    title: unique('Kühlraum Temperatur'),
    assigneeUserId: anna,
    rule: { every: 3, unit: 'DAY' as const },
    startsOn: dayFromToday(1),
    ...overrides,
  });

  it('only who manages tasks; a rule that cannot be followed is refused', async () => {
    expect(await answer(createSeries(await as(anna), newId(), series()))).toBe('PERMISSION_DENIED');
    expect(await failure(createSeries(await as(director), newId(), series({ dueTime: '02:30' })))).toMatchObject({
      details: [{ field: 'dueTime' }],
    });
    expect(
      await failure(createSeries(await as(director), newId(), series({ rule: { every: 1, unit: 'WEEK', weekdays: [] } }))),
    ).toMatchObject({
      details: [{ field: 'recurrence.weekdays' }],
    });
  });

  it('the first at once, then by the job within the lead days, once; a change and the end apply to what is not made yet', async () => {
    const id = newId();
    const made = await createSeries(await as(director), id, series());
    expect(made.firstTaskId).toBeTruthy();
    // leadDays 7: today + 1, + 4, + 7.
    expect((await tasksOfSeries(id)).map((row) => row.occurrence_on)).toEqual([dayFromToday(1), dayFromToday(4), dayFromToday(7)]);
    expect(made.nextDueOn).toBe(dayFromToday(10));
    const first = await getTask(await as(anna), made.firstTaskId ?? '');
    expect(first).toMatchObject({ kind: 'RECURRING', seriesId: id, occurrenceOn: dayFromToday(1) });
    // Only the first one is announced.
    await deliverNotifications();
    const told = await ownerQuery<{ n: string }>(
      owner,
      `SELECT count(*) AS n FROM notifications n JOIN tasks t ON t.id = n.entity_id WHERE t.series_id = $1 AND n.event_type_key = 'tasks.task.assigned'`,
      [id],
    );
    expect(Number(told[0]?.n)).toBe(1);
    // Three days later, twice at the same moment: one more, once.
    const later = new Date(Date.now() + 3 * 86_400_000);
    await Promise.all([runRecurringTasks(later), runRecurringTasks(later)]);
    expect((await tasksOfSeries(id)).map((row) => row.occurrence_on)).toEqual([
      dayFromToday(1),
      dayFromToday(4),
      dayFromToday(7),
      dayFromToday(10),
    ]);
    // RC-4: a new title for what comes; the ones made keep theirs.
    const seen = await getSeries(await as(director), id);
    expect(await answer(updateSeries(await as(director), id, { version: seen.version + 1, title: 'x' }))).toBe('VERSION_CONFLICT');
    const changed = await updateSeries(await as(director), id, { version: seen.version, title: 'Kühlraum neu' });
    expect(changed.nextDueOn).toBe(dayFromToday(13));
    await runRecurringTasks(new Date(Date.now() + 6 * 86_400_000));
    const rows = await tasksOfSeries(id);
    expect(rows.map((row) => row.title).slice(-2)).toEqual([rows[3]?.title, 'Kühlraum neu']);
    expect(rows[3]?.title).not.toBe('Kühlraum neu');
    // A missed occurrence stays; the next ones came anyway (RC-3).
    expect((await getTask(await as(anna), made.firstTaskId ?? '')).status).toBe('OPEN');
    // The end: no more.
    const ended = await endSeries(await as(director), id, changed.version);
    expect(ended).toMatchObject({ active: false, nextDueOn: null });
    await runRecurringTasks(new Date(Date.now() + 20 * 86_400_000));
    expect(await tasksOfSeries(id)).toHaveLength(5);
    expect(await answer(updateSeries(await as(director), id, { version: ended.version, title: 'y' }))).toBe('INVALID_STATE');
    // The responsible person sees the series; someone else of the hotel does not.
    expect((await getSeries(await as(anna), id)).may.change).toBe(false);
    expect(await answer(getSeries(await as(ben), id))).toBe('NOT_FOUND');
  });
});
