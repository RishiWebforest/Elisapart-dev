// Fixes for review 04, part 2: confirmations in a file's history (AK-7), proof that stays (K-7), a series
// and its missed days (RC-6 to RC-8), compliance tasks (K-8), checklist photos (CL-7), comments (CM-9).
// The review's probes are in review-04-tasks.test.ts; these are the cases the probes do not cover.
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  announceUpload,
  AppError,
  askToConfirm,
  buildAuthContext,
  cancelTask,
  clearGrantCache,
  completeTask,
  confirmAcknowledgment,
  createSeries,
  createTask,
  createTemplate,
  disconnectDb,
  editComment,
  getChecklist,
  getTask,
  newId,
  recordComments,
  recordFiles,
  recordHistoryPage,
  removeFromRecord,
  reviewTask,
  runRecurringTasks,
  uploadContent,
  withdrawComment,
  writeComment,
} from '../src';
import { EICAR } from '../src/platform/files/scanner';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery, scanUploads } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, system } from './helpers';

const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const DAY = 86_400_000;

let unit: string;
let director: string;
let anna: string;
let ben: string;
let admin: string;

let pictures = 0;
async function attach(userId: string, target: { recordType: string; recordId: string; purpose?: string }, virus = false) {
  const ctx = await as(userId);
  const id = newId();
  // A photo for a checklist item, a PDF anywhere else.
  const photo = target.purpose === 'photo';
  const bytes = photo
    ? await sharp({ create: { width: 40 + (pictures += 1), height: 30, channels: 3, background: { r: pictures % 255, g: 120, b: 90 } } })
        .png()
        .toBuffer()
    : Buffer.from(`%PDF-1.7\n% ${newId()} ${virus ? EICAR : ''}\n%%EOF\n`);
  const fileName = photo ? 'regal.png' : 'nachweis.pdf';
  const announced = await announceUpload(ctx, id, { fileName, sizeBytes: bytes.length, sha256: sha(bytes), target, onDuplicate: 'new' });
  if (announced.status !== 'ready') throw new Error(announced.status);
  return uploadContent(ctx, id, bytes);
}
const task = (overrides: Record<string, unknown> = {}) => ({
  unitId: unit,
  title: `Aufgabe ${newId().slice(-6)}`,
  assigneeUserId: anna,
  dueOn: dayFromToday(1),
  ...overrides,
});

beforeAll(async () => {
  unit = await createUnit('DTA');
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
  await pool.end();
  await disconnectDb();
});

describe('who sees confirmations in a file’s history (AK-7, F-01)', () => {
  it('who manages the file sees everything; a reader sees that a confirmation was asked for, and their own', async () => {
    const made = await createTask(await as(director), newId(), task());
    await createTask(await as(director), newId(), task({ assigneeUserId: ben }));
    const file = await attach(director, { recordType: 'Task', recordId: made.id });
    await scanUploads();
    // Anna is responsible for the task and can open its file; Ben is asked too, through a task of his own.
    const asked = await askToConfirm(await as(director), file.id, { userIds: [anna] } as never);
    await confirmAcknowledgment(await as(anna), asked[0]?.id ?? '');

    const forManager = await recordHistoryPage(await as(director), 'File', file.id);
    const annaName = (await system((tx) => tx.user.findUniqueOrThrow({ where: { id: anna }, select: { displayName: true } }))).displayName;
    expect(JSON.stringify(forManager.entries)).toContain(annaName);
    expect(forManager.fields).toEqual(expect.arrayContaining(['people', 'acknowledged']));
    const confirmations = forManager.entries.filter((entry) => entry.entity === 'Acknowledgment');
    expect(confirmations.length).toBeGreaterThanOrEqual(2);

    // Anna herself: the request without its list of people, and her own confirmation with its fields.
    const forAnna = await recordHistoryPage(await as(anna), 'File', file.id);
    const hers = forAnna.entries.filter((entry) => entry.entity === 'Acknowledgment');
    expect(hers.map((entry) => entry.action).sort()).toEqual(['APPROVE', 'SEND']);
    expect(hers.find((entry) => entry.action === 'SEND')?.changes).toEqual([]);
    expect(hers.find((entry) => entry.action === 'APPROVE')?.changes.length).toBeGreaterThan(0);
    expect(forAnna.fields).not.toContain('people');
    expect(forAnna.total).toBe(forManager.total);

    // Ben can open the task's file too (he is given the task): he sees that it was asked for, nothing else.
    const benTask = await createTask(await as(director), newId(), task({ assigneeUserId: ben }));
    const shared = await attach(director, { recordType: 'Task', recordId: benTask.id });
    await scanUploads();
    const again = await askToConfirm(await as(director), shared.id, { userIds: [ben] } as never);
    expect(again).toHaveLength(1);
    const outsider = await createUser();
    await assignRole(outsider, 'EMP', unit);
    await createTask(await as(director), newId(), task({ assigneeUserId: outsider }));
    // A second person on the same task: the reviewer.
    const reviewed = await createTask(await as(director), newId(), task({ reviewRequired: true, reviewerUserId: ben }));
    const proof = await attach(anna, { recordType: 'Task', recordId: reviewed.id });
    await scanUploads();
    const request = await askToConfirm(await as(director), proof.id, { userIds: [anna] } as never);
    await confirmAcknowledgment(await as(anna), request[0]?.id ?? '');
    const forBen = await recordHistoryPage(await as(ben), 'File', proof.id);
    const his = forBen.entries.filter((entry) => entry.entity === 'Acknowledgment');
    expect(his.map((entry) => entry.action)).toEqual(['SEND']);
    expect(his[0]?.changes).toEqual([]);
    expect(JSON.stringify(forBen)).not.toContain(annaName);
    expect(forBen.fields).not.toEqual(expect.arrayContaining(['people']));
    expect(forBen.fields).not.toContain('acknowledged');
    // A filter by a field of the confirmations finds nothing for him.
    expect((await recordHistoryPage(await as(ben), 'File', proof.id, { field: 'acknowledged' })).total).toBe(0);
    expect((await recordHistoryPage(await as(director), 'File', proof.id, { field: 'acknowledged' })).total).toBe(1);
  });
});

describe('proof stays once a task is handed in (K-7, F-02)', () => {
  it('not removable in review or when closed; removable again after "send back"; approval checks the proof again', async () => {
    const made = await createTask(
      await as(director),
      newId(),
      task({ proofRequired: true, reviewRequired: true, reviewerUserId: director }),
    );
    const proof = await attach(anna, { recordType: 'Task', recordId: made.id });
    await scanUploads();
    // While open, the person who added it may take it off again.
    const first = await attach(anna, { recordType: 'Task', recordId: made.id });
    expect(await answer(removeFromRecord(await as(anna), first.id, first.linkId))).toBe('ok');
    let current = await completeTask(await as(anna), made.id, { version: made.version });
    expect(current.status).toBe('FOR_REVIEW');
    // Handed in: neither she nor who manages the task removes the proof.
    expect(await answer(removeFromRecord(await as(anna), proof.id, proof.linkId))).toBe('INVALID_STATE');
    expect(await answer(removeFromRecord(await as(director), proof.id, proof.linkId))).toBe('INVALID_STATE');
    // Sent back: removable again; handed in without it is refused as before.
    current = await reviewTask(await as(director), made.id, {
      version: current.version,
      decision: 'RETURN',
      comment: 'Bitte ein schärferes Foto.',
    });
    expect(await answer(removeFromRecord(await as(anna), proof.id, proof.linkId))).toBe('ok');
    expect(await answer(completeTask(await as(anna), made.id, { version: current.version }))).toBe('PROOF_REQUIRED');

    // Proof in which a virus is found while the task waits for review: the approval is refused.
    const bad = await attach(anna, { recordType: 'Task', recordId: made.id }, true);
    current = await completeTask(await as(anna), made.id, { version: (await getTask(await as(anna), made.id)).version });
    await scanUploads();
    expect((await recordFiles(await as(director), 'Task', made.id)).files.map((file) => file.id)).not.toContain(bad.id);
    expect(await answer(reviewTask(await as(director), made.id, { version: current.version, decision: 'APPROVE' }))).toBe('PROOF_REQUIRED');
    expect(
      await answer(reviewTask(await as(director), made.id, { version: current.version, decision: 'RETURN', comment: 'Nachweis fehlt.' })),
    ).toBe('ok');
  });

  it('the photo a checklist item asked for stays once the task is handed in; who manages the task may add one (CL-7)', async () => {
    const template = newId();
    await createTemplate(await as(admin), template, {
      kind: 'CHECKLIST',
      name: `Regal ${template.slice(-6)}`,
      use: 'LOCKED',
      content: {
        title: 'Regal prüfen',
        description: null,
        reviewRequired: true,
        proofRequired: false,
        compliance: false,
        items: [{ label: 'Regal sauber', kind: 'PASS_FAIL', photoRequired: true, target: null }],
      },
    } as never);
    const made = await createTask(await as(director), newId(), task({ templateId: template, reviewerUserId: director }));
    const item = (await getChecklist(await as(anna), made.id)).items[0];
    // CL-7: the director manages the task and may add the item's photo.
    const byDirector = await attach(director, { recordType: 'ChecklistItem', recordId: item?.id ?? '', purpose: 'photo' });
    expect(await answer(removeFromRecord(await as(director), byDirector.id, byDirector.linkId))).toBe('ok');
    const photo = await attach(anna, { recordType: 'ChecklistItem', recordId: item?.id ?? '', purpose: 'photo' });
    const { answerItem } = await import('../src/modules/tasks/checklist.service');
    await answerItem(await as(anna), made.id, 1, { version: item?.version ?? 1, result: 'DONE' });
    const handedIn = await completeTask(await as(anna), made.id, { version: (await getTask(await as(anna), made.id)).version });
    expect(handedIn.status).toBe('FOR_REVIEW');
    expect(await answer(removeFromRecord(await as(anna), photo.id, photo.linkId))).toBe('INVALID_STATE');
    expect(await answer(removeFromRecord(await as(director), photo.id, photo.linkId))).toBe('INVALID_STATE');
  });
});

describe('a recurring series (RC-6 to RC-8, F-03, F-19)', () => {
  const series = (overrides: Record<string, unknown> = {}) =>
    ({
      unitId: unit,
      title: `Serie ${newId().slice(-6)}`,
      assigneeUserId: anna,
      rule: { every: 1, unit: 'DAY' },
      startsOn: dayFromToday(0),
      ...overrides,
    }) as never;
  const tasksOf = (id: string) =>
    ownerQuery<{ day: string }>(pool, `SELECT occurrence_on::text AS day FROM tasks WHERE series_id = $1 ORDER BY occurrence_on`, [
      id,
    ]).then((rows) => rows.map((row) => row.day));

  it('starts today or later; after days it missed, only the latest one is made, once', async () => {
    expect(await answer(createSeries(await as(director), newId(), series({ startsOn: dayFromToday(-1) })))).toBe('VALIDATION_ERROR');
    const id = newId();
    await createSeries(await as(director), id, series());
    // Today and the seven days ahead (the lead days).
    expect(await tasksOf(id)).toEqual(Array.from({ length: 8 }, (_, n) => dayFromToday(n)));
    // The job was down for twenty days.
    const later = new Date(Date.now() + 28 * DAY);
    const result = await runRecurringTasks(later);
    expect(result.failed).toBe(0);
    const days = await tasksOf(id);
    // Days 8 to 27 were missed: day 27, the latest, is made; then day 28 (that "today") to day 35.
    expect(days.slice(8)).toEqual([dayFromToday(27), ...Array.from({ length: 8 }, (_, n) => dayFromToday(28 + n))]);
    const noted = await ownerQuery<{ changes: Array<{ field: string; new: number }> }>(
      pool,
      `SELECT changes FROM audit.entries WHERE entity_type = 'TaskSeries' AND entity_id = $1 AND changes @> '[{"field":"skippedDays"}]'`,
      [id],
    );
    expect(noted.map((row) => row.changes[0]?.new)).toEqual([19]);
    // The same hour again makes nothing.
    await runRecurringTasks(later);
    expect(await tasksOf(id)).toEqual(days);
  });

  it('waits when the reviewer can no longer work tasks or its template is deactivated, and says so once', async () => {
    const reviewer = await createUser();
    await assignRole(reviewer, 'EMP', unit);
    const id = newId();
    await createSeries(await as(director), id, series({ reviewRequired: true, reviewerUserId: reviewer }));
    const before = await tasksOf(id);
    await ownerQuery(pool, `UPDATE role_assignments SET ended_at = now() WHERE user_id = $1`, [reviewer]);
    clearGrantCache();
    const later = new Date(Date.now() + 2 * DAY);
    expect((await runRecurringTasks(later)).waiting).toBeGreaterThanOrEqual(1);
    expect(await tasksOf(id)).toEqual(before);
    const jobs = () =>
      ownerQuery<{ data: { params: { reason: string } } }>(
        pool,
        `SELECT data FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'recordId' = $1 AND data->>'event' = 'tasks.series.waiting'`,
        [id],
      );
    const first = await jobs();
    expect(first.map((job) => job.data.params.reason)).toEqual(['reviewer']);
    // The message is written; the next hour does not ask for it again.
    const { runFanout } = await import('../src/platform/notifications/fanout.service');
    for (const job of first) await runFanout(job.data as never);
    await runRecurringTasks(later);
    expect(await jobs()).toHaveLength(1);
    const told = await ownerQuery<{ recipient_user_id: string }>(pool, `SELECT recipient_user_id FROM notifications WHERE entity_id = $1`, [
      id,
    ]);
    expect(told.map((row) => row.recipient_user_id)).toContain(director);
    expect(told.map((row) => row.recipient_user_id)).not.toContain(anna);

    // A deactivated template.
    const template = newId();
    await createTemplate(await as(admin), template, {
      kind: 'TASK',
      name: `Vorlage ${template.slice(-6)}`,
      use: 'LOCKED',
      content: { title: 'Aus der Vorlage' },
    } as never);
    const fromTemplate = newId();
    await createSeries(await as(director), fromTemplate, series({ templateId: template }));
    const made = await tasksOf(fromTemplate);
    await ownerQuery(pool, `UPDATE templates SET active = false WHERE id = $1`, [template]);
    await runRecurringTasks(later);
    expect(await tasksOf(fromTemplate)).toEqual(made);
    const why = await ownerQuery<{ data: { params: { reason: string } } }>(
      pool,
      `SELECT data FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'recordId' = $1 AND data->>'event' = 'tasks.series.waiting'`,
      [fromTemplate],
    );
    expect(why.map((job) => job.data.params.reason)).toEqual(['template']);
  });

  it('"Series" is offered on a task only to who can open the series', async () => {
    const id = newId();
    const made = await createSeries(await as(director), id, series());
    const first =
      (await ownerQuery<{ id: string }>(pool, `SELECT id FROM tasks WHERE series_id = $1 ORDER BY occurrence_on LIMIT 1`, [id]))[0]?.id ??
      '';
    expect(made.id).toBe(id);
    expect((await getTask(await as(director), first)).may.series).toBe(true);
    expect((await getTask(await as(anna), first)).may.series).toBe(true);
    // The occurrence is given to Ben: he can open the task, not the series (it names Anna).
    await ownerQuery(pool, `UPDATE tasks SET assignee_user_id = $1 WHERE id = $2`, [ben, first]);
    expect((await getTask(await as(ben), first)).may.series).toBe(false);
  });
});

describe('a compliance task (K-8, decision 6)', () => {
  it('is cancelled only by who manages tasks, and only with a reason', async () => {
    // Anna may create tasks: she gives Ben a compliance task and cannot cancel it; the director can.
    const made = await createTask(await as(anna), newId(), task({ assigneeUserId: ben, compliance: true }));
    expect((await getTask(await as(anna), made.id)).may.cancel).toBe(false);
    expect(await answer(cancelTask(await as(anna), made.id, { version: made.version, reason: 'Doch nicht' }))).toBe('PERMISSION_DENIED');
    expect((await getTask(await as(director), made.id)).may.cancel).toBe(true);
    expect(await answer(cancelTask(await as(director), made.id, { version: made.version, reason: '  ' }))).toBe('REASON_REQUIRED');
    expect((await cancelTask(await as(director), made.id, { version: made.version, reason: 'Gerät außer Betrieb' })).status).toBe(
      'CANCELLED',
    );
    // An ordinary task is cancelled by its creator, as before.
    const plain = await createTask(await as(anna), newId(), task({ assigneeUserId: ben }));
    expect((await cancelTask(await as(anna), plain.id, { version: plain.version, reason: 'Erledigt sich' })).status).toBe('CANCELLED');
  });
});

describe('comments (CM-9, F-21)', () => {
  it('a category left out of a change stays; the reason of a withdrawal is for the author and who manages the task', async () => {
    const made = await createTask(await as(director), newId(), task({ reviewRequired: true, reviewerUserId: ben }));
    const id = newId();
    const written = await writeComment(await as(anna), id, {
      record: { type: 'Task', id: made.id },
      body: 'Der Schlüssel fehlt.',
      category: 'QUESTION',
    } as never);
    const category = written.category;
    const edited = await editComment(await as(anna), id, { version: written.version, body: 'Der Schlüssel fehlt noch.' });
    expect(edited.category).toBe(category);
    expect(
      (await editComment(await as(anna), id, { version: edited.version, body: 'Der Schlüssel fehlt noch.', category: null })).category,
    ).toBeNull();
    // Withdrawn by the director with a reason: Anna and the director read it, Ben does not.
    await withdrawComment(await as(director), id, { reason: 'Gehört nicht hierher' });
    const reasonFor = async (userId: string) =>
      (await recordComments(await as(userId), 'Task', made.id)).comments.find((item) => item.id === id)?.withdrawn?.reason;
    expect(await reasonFor(anna)).toBe('Gehört nicht hierher');
    expect(await reasonFor(director)).toBe('Gehört nicht hierher');
    expect(await reasonFor(ben)).toBeNull();
  });

  it('a refused mention names nobody from outside the hotel', async () => {
    const stranger = await createUser();
    const strangerName = (await system((tx) => tx.user.findUniqueOrThrow({ where: { id: stranger }, select: { displayName: true } })))
      .displayName;
    const made = await createTask(await as(director), newId(), task());
    const refused = await writeComment(await as(anna), newId(), {
      record: { type: 'Task', id: made.id },
      body: 'Hallo',
      mentions: [stranger],
    }).then(
      () => null,
      (error: unknown) => error as AppError,
    );
    expect(refused?.code).toBe('MENTION_NOT_ALLOWED');
    expect(JSON.stringify(refused?.details)).not.toContain(strangerName);
  });
});
