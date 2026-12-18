// Slice 2d part 3: read and understood for a file on a task (AK-1 to AK-7) and the audit export
// (EX-1 to EX-4).
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  acknowledgmentFor,
  announceUpload,
  askToConfirm,
  buildAuthContext,
  cancelAcknowledgment,
  cancelExport,
  clearGrantCache,
  confirmAcknowledgment,
  createTask,
  disconnectDb,
  exportContent,
  exportJob,
  expireExports,
  fileAcknowledgments,
  fireDueReminders,
  infoBoard,
  myOpenActions,
  newId,
  removeFromRecord,
  requestExport,
  uploadContent,
  writeAudit,
  type CreateTaskInput,
} from '../src';
import { systemScope, withScope } from '../src/db/scope';
import { SYSTEM_ACTOR } from '../src/platform/actor';
import { EXPORT_SETTINGS } from '../src/platform/settings/catalogue';
import { setSetting } from '../src/platform/settings/settings.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { deliverNotifications, ownerPool, ownerQuery, runExports } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday } from './helpers';

let unit: string;
let other: string;
let admin: string;
let director: string;
let anna: string;
let ben: string;
let outsider: string;
const owner = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const task = (overrides: Partial<CreateTaskInput> = {}): CreateTaskInput => ({
  unitId: unit,
  title: `Reinigungsstandards ${newId().slice(-6)}`,
  description: null,
  assigneeUserId: anna,
  dueOn: dayFromToday(3),
  ...overrides,
});
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function upload(userId: string, target: { recordType: string; recordId: string } | { fileId: string }, name = 'standards.pdf') {
  const ctx = await as(userId);
  const id = newId();
  const bytes = Buffer.from(`%PDF-1.7\n% ${newId()}\n%%EOF\n`);
  const announced = await announceUpload(ctx, id, {
    fileName: name,
    sizeBytes: bytes.length,
    sha256: sha(bytes),
    target,
    onDuplicate: 'new',
  });
  if (announced.status !== 'ready') throw new Error(announced.status);
  return uploadContent(ctx, id, bytes);
}

/** A task given to anna and ben's colleague, with a file on it by the director. */
async function fileOnTask() {
  const made = await createTask(await as(director), newId(), task());
  const tile = await upload(director, { recordType: 'Task', recordId: made.id });
  return { taskId: made.id, fileId: tile.id, linkId: tile.linkId };
}

beforeAll(async () => {
  unit = await createUnit('XKA');
  other = await createUnit('XKB');
  admin = await createUser();
  await assignRole(admin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unit);
  anna = await createUser();
  await assignRole(anna, 'EMP', unit);
  ben = await createUser();
  await assignRole(ben, 'EMP', unit);
  outsider = await createUser();
  await assignRole(outsider, 'EMP', other);
  await deliverNotifications();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('asking and confirming (AK-1 to AK-3)', () => {
  it('who may change the file asks; the person sees it under open actions, gets the message and confirms once', async () => {
    const { fileId } = await fileOnTask();
    const due = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const asked = await askToConfirm(await as(director), fileId, { userIds: [anna], dueAt: due, note: 'Bis Freitag lesen' });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ state: 'PENDING', version: 1, note: 'Bis Freitag lesen', overdue: false });
    // Asking again does nothing.
    expect(await askToConfirm(await as(director), fileId, { userIds: [anna] })).toEqual([]);
    const open = await myOpenActions(await as(anna));
    const mine = open.find((action) => action.fileId === fileId);
    expect(mine).toMatchObject({ kind: 'file', note: 'Bis Freitag lesen', overdue: false });
    await deliverNotifications();
    const board = await infoBoard(await as(anna));
    expect([...board.pinned, ...board.items].some((item) => item.event === 'acknowledgments.requested')).toBe(true);
    // Pressing twice confirms once; the asker sees "1 of 1".
    const id = mine?.id as string;
    const [one, two] = await Promise.all([confirmAcknowledgment(await as(anna), id), confirmAcknowledgment(await as(anna), id)]);
    expect([one.state, two.state]).toEqual(['ACKNOWLEDGED', 'ACKNOWLEDGED']);
    expect(one.acknowledgedAt).toBe(two.acknowledgedAt);
    expect((await fileAcknowledgments(await as(director), fileId)).summary).toEqual({ asked: 1, confirmed: 1 });
    expect((await myOpenActions(await as(anna))).some((action) => action.fileId === fileId)).toBe(false);
    // The reminders of a confirmed request stop.
    const left = await ownerQuery<{ state: string }>(
      owner,
      `SELECT state FROM reminders WHERE entity_type = 'Acknowledgment' AND entity_id = $1`,
      [id],
    );
    expect(left.every((row) => row.state !== 'SCHEDULED')).toBe(true);
  });

  it('refuses: someone who may not change the file, a person who cannot open it, a deadline in the past', async () => {
    const { fileId } = await fileOnTask();
    expect(await answer(askToConfirm(await as(anna), fileId, { userIds: [ben] }))).toBe('PERMISSION_DENIED');
    expect(await answer(askToConfirm(await as(director), fileId, { userIds: [outsider] }))).toBe('VALIDATION_ERROR');
    // ben is of the hotel but not on the task: he cannot open the file.
    expect(await answer(askToConfirm(await as(director), fileId, { userIds: [ben] }))).toBe('VALIDATION_ERROR');
    expect(
      await answer(askToConfirm(await as(director), fileId, { userIds: [anna], dueAt: new Date(Date.now() - 60_000).toISOString() })),
    ).toBe('VALIDATION_ERROR');
    expect(await answer(askToConfirm(await as(director), fileId, { userIds: [] }))).toBe('VALIDATION_ERROR');
  });

  it('only the person confirms, also in the database; a confirmation never changes; someone else’s request is not found', async () => {
    const { fileId } = await fileOnTask();
    const [asked] = await askToConfirm(await as(director), fileId, { userIds: [anna] });
    const id = asked?.id as string;
    expect(await answer(confirmAcknowledgment(await as(director), id))).toBe('NOT_FOUND');
    expect(await answer(acknowledgmentFor(await as(director), id))).toBe('NOT_FOUND');
    await expect(
      ownerQuery(owner, `UPDATE acknowledgments SET status = 'ACKNOWLEDGED', acknowledged_at = now() WHERE id = $1`, [id]),
    ).rejects.toThrow(/ACKNOWLEDGMENT_NOT_PERSON/);
    await expect(
      ownerQuery(
        owner,
        `INSERT INTO acknowledgments (id, unit_id, entity_type, entity_id, user_id, requested_by_id, status, acknowledged_at) VALUES ($1, $2, 'File', $3, $4, $5, 'ACKNOWLEDGED', now())`,
        [newId(), unit, fileId, ben, director],
      ),
    ).rejects.toThrow(/ACKNOWLEDGMENT_LOCKED/);
    await confirmAcknowledgment(await as(anna), id);
    await expect(ownerQuery(owner, `UPDATE acknowledgments SET note = 'später' WHERE id = $1`, [id])).rejects.toThrow(
      /ACKNOWLEDGMENT_LOCKED/,
    );
  });
});

describe('deadlines, versions, taking back (AK-4 to AK-6)', () => {
  it('reminders before the deadline to the person; at the deadline who asked is told; a late confirmation is marked', async () => {
    const { fileId } = await fileOnTask();
    const due = new Date(Date.now() + 9 * 86_400_000);
    const [asked] = await askToConfirm(await as(director), fileId, { userIds: [anna], dueAt: due.toISOString() });
    const id = asked?.id as string;
    const planned = await ownerQuery<{ purpose: string; recipient_user_id: string }>(
      owner,
      `SELECT purpose, recipient_user_id FROM reminders WHERE entity_type = 'Acknowledgment' AND entity_id = $1 AND state = 'SCHEDULED' ORDER BY fire_at`,
      [id],
    );
    expect(planned.filter((row) => row.purpose === 'due').every((row) => row.recipient_user_id === anna)).toBe(true);
    expect(planned.filter((row) => row.purpose === 'due').length).toBeGreaterThanOrEqual(2);
    expect(planned.at(-1)).toEqual({ purpose: 'missed', recipient_user_id: director });
    // The deadline passes without a confirmation.
    await fireDueReminders({ now: new Date(due.getTime() + 60_000), only: { entityType: 'Acknowledgment', entityId: id } });
    await deliverNotifications();
    const board = await infoBoard(await as(director));
    expect([...board.pinned, ...board.items].some((item) => item.event === 'acknowledgments.missed')).toBe(true);
    // Overdue, still possible, marked late.
    await ownerQuery(owner, `ALTER TABLE acknowledgments DISABLE TRIGGER acknowledgments_guard`);
    await ownerQuery(owner, `UPDATE acknowledgments SET due_at = now() - interval '1 hour' WHERE id = $1`, [id]);
    await ownerQuery(owner, `ALTER TABLE acknowledgments ENABLE TRIGGER acknowledgments_guard`);
    expect((await myOpenActions(await as(anna))).find((action) => action.id === id)?.overdue).toBe(true);
    expect((await confirmAcknowledgment(await as(anna), id)).late).toBe(true);
  });

  it('a new version asks the same people again; removed from its task, nobody needs to confirm; taken back', async () => {
    const { fileId, linkId, taskId } = await fileOnTask();
    const [first] = await askToConfirm(await as(director), fileId, { userIds: [anna] });
    await upload(director, { fileId });
    const after = await fileAcknowledgments(await as(director), fileId);
    expect(after.asked.find((row) => row.id === first?.id)).toBeUndefined();
    expect(after.asked.filter((row) => row.state === 'PENDING').map((row) => [row.person.userId, row.version])).toEqual([[anna, 2]]);
    const second = after.asked.find((row) => row.version === 2)?.id as string;
    // Taken back by who asked; then removing the file cancels nothing more.
    expect(await answer(cancelAcknowledgment(await as(anna), second))).toBe('PERMISSION_DENIED');
    await cancelAcknowledgment(await as(director), second);
    expect(await answer(confirmAcknowledgment(await as(anna), second))).toBe('INVALID_STATE');
    const [third] = await askToConfirm(await as(director), fileId, { userIds: [anna] });
    await removeFromRecord(await as(director), fileId, linkId, 'falsche Aufgabe');
    expect((await myOpenActions(await as(anna))).some((action) => action.id === third?.id)).toBe(false);
    expect(taskId).toBeTruthy();
  });
});

describe('the audit export (EX-1 to EX-4)', () => {
  it('answers at once, runs with the person’s rights, makes Excel and CSV; only the person downloads; one at a time', async () => {
    const made = await createTask(await as(director), newId(), task());
    const job = await requestExport(await as(director), newId(), { kind: 'audit', format: 'CSV', filters: { q: made.number } });
    expect(job).toMatchObject({ state: 'QUEUED', format: 'CSV' });
    expect(job.rowsTotal).toBeGreaterThanOrEqual(1);
    expect(await answer(requestExport(await as(director), newId(), { kind: 'audit', format: 'XLSX', filters: {} }))).toBe('EXPORT_RUNNING');
    expect(await answer(exportJob(await as(admin), job.id))).toBe('NOT_FOUND');
    await runExports();
    const done = await exportJob(await as(director), job.id);
    expect(done).toMatchObject({ state: 'READY' });
    const file = await exportContent(await as(director), job.id);
    const text = file.bytes.toString('utf8');
    expect(text.startsWith('﻿"Datum";"Uhrzeit";"Person"')).toBe(true);
    expect(text).toContain(made.number);
    expect(await answer(exportContent(await as(admin), job.id))).toBe('NOT_FOUND');
    // Excel: a zip file.
    const xlsx = await requestExport(await as(director), newId(), { kind: 'audit', format: 'XLSX', filters: { q: made.number } });
    await runExports();
    const bytes = (await exportContent(await as(director), xlsx.id)).bytes;
    expect(bytes.subarray(0, 2).toString()).toBe('PK');
    // The export is in the audit log and the access log.
    const logged = await ownerQuery<{ n: number }>(
      owner,
      `SELECT count(*)::int AS n FROM audit.sensitive_access WHERE entity_id = $1 AND access_type = 'EXPORT'`,
      [job.id],
    );
    expect(logged[0]?.n).toBe(1);
    // The message.
    await deliverNotifications();
    const board = await infoBoard(await as(director));
    expect([...board.pinned, ...board.items].some((item) => item.event === 'exports.export.ready')).toBe(true);
  });

  it('protected values stay "changed"; a hotel director exports his hotels only and never the access log; a right lost fails it', async () => {
    await withScope(systemScope('test: protected'), (tx) =>
      writeAudit(tx, SYSTEM_ACTOR, {
        unitId: unit,
        module: 'hr',
        entityType: 'Employee',
        entityId: newId(),
        action: 'UPDATE',
        changes: [{ field: 'monthlyGross', old: 1, new: 987654, sensitivity: 'hr.employee.salary' }],
      }),
    );
    expect(await answer(requestExport(await as(director), newId(), { kind: 'audit-access', format: 'CSV', filters: {} }))).toBe(
      'PERMISSION_DENIED',
    );
    expect(await answer(requestExport(await as(anna), newId(), { kind: 'audit', format: 'CSV', filters: {} }))).toBe('PERMISSION_DENIED');
    const job = await requestExport(await as(director), newId(), { kind: 'audit', format: 'CSV', filters: { q: 'monthlyGross' } });
    await runExports();
    const text = (await exportContent(await as(director), job.id)).bytes.toString('utf8');
    expect(text).toContain('"geändert"');
    expect(text).not.toContain('987654');
    // A director who loses the hotel while the export waits: it fails.
    const leaving = await createUser();
    await assignRole(leaving, 'LA', unit);
    const waiting = await requestExport(await as(leaving), newId(), { kind: 'audit', format: 'CSV', filters: {} });
    await ownerQuery(owner, `UPDATE role_assignments SET ended_at = now() WHERE user_id = $1`, [leaving]);
    await ownerQuery(owner, `UPDATE users SET rights_version = rights_version + 1 WHERE id = $1`, [leaving]);
    clearGrantCache();
    await runExports();
    expect((await exportJob(await as(admin), waiting.id).catch(() => null)) ?? null).toBeNull();
    const [state] = await ownerQuery<{ status: string }>(owner, 'SELECT status FROM export_jobs WHERE id = $1', [waiting.id]);
    expect(state?.status).toBe('FAILED');
  });

  it('cancel while waiting; too many rows refused; expired after the keeping days and the file removed', async () => {
    const job = await requestExport(await as(admin), newId(), { kind: 'audit-access', format: 'CSV', filters: {} });
    const stopped = await cancelExport(await as(admin), job.id);
    expect(stopped.state).toBe('CANCELLED');
    expect(await answer(cancelExport(await as(admin), job.id))).toBe('INVALID_STATE');
    await runExports();
    expect((await exportJob(await as(admin), job.id)).state).toBe('CANCELLED');
    // More rows than the setting allows: refused before it starts.
    await withScope(systemScope('test: rows'), (tx) =>
      setSetting(tx, SYSTEM_ACTOR, EXPORT_SETTINGS.maxRows, 1000, { effectiveFrom: new Date(Date.now() - 1000), reason: 'export test' }),
    );
    const many = await ownerQuery<{ n: number }>(owner, 'SELECT count(*)::int AS n FROM audit.sensitive_access');
    if ((many[0]?.n ?? 0) > 1000) {
      expect(
        await answer(
          requestExport(await as(admin), newId(), { kind: 'audit-access', format: 'CSV', filters: { from: dayFromToday(-365) } }),
        ),
      ).toBe('EXPORT_TOO_LARGE');
    }
    await withScope(systemScope('test: rows'), (tx) =>
      setSetting(tx, SYSTEM_ACTOR, EXPORT_SETTINGS.maxRows, 100_000, { reason: 'export test done' }),
    );
    const ready = await requestExport(await as(admin), newId(), { kind: 'audit-access', format: 'CSV', filters: {} });
    await runExports();
    expect((await exportJob(await as(admin), ready.id)).state).toBe('READY');
    await expireExports(new Date(Date.now() + 8 * 86_400_000));
    expect((await exportJob(await as(admin), ready.id)).state).toBe('EXPIRED');
    expect(await answer(exportContent(await as(admin), ready.id))).toBe('EXPORT_NOT_READY');
  });
});
