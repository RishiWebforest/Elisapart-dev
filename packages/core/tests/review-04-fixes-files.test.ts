// The fix round for review 04, part 3: files, retention, exports (F-10, F-13, F-16, F-20). The probes of
// these findings are in `review-04-*.test.ts`; here are the tests the plan named beside them: files of
// several retention categories (RT-7), the kept document type and the viewer's rule (FL-12), content
// missing from the store, the virus check that waits (SC-2), the scanner against a stand-in for its
// socket and the file store against a folder (slice 2c named both), CSV cells (EX-6).
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  announceUpload,
  buildAuthContext,
  clearGrantCache,
  createTask,
  createTemplate,
  disconnectDb,
  exportContent,
  fileDetail,
  getChecklist,
  liftHold,
  newId,
  openPicture,
  openVersion,
  requestPersonExport,
  runExport,
  runRetentionScan,
  setDocumentTypeRules,
  setHold,
  updateFile,
  uploadContent,
  writeComment,
  type AnnounceInput,
} from '../src';
import { csvCell, csvText } from '../src/platform/csv';
import { sweepWaitingScans } from '../src/platform/files/files.service';
import { clamavScanner, EICAR, scannerControl } from '../src/platform/files/scanner';
import { fileStorage, localStorage } from '../src/platform/files/storage';
import { listInterfaces } from '../src/platform/interfaces/interfaces.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { createMasterValue, deactivateMasterValue, getMasterValue } from '../src/platform/masterdata/masterdata.service';
import { deliverNotifications, ownerPool, ownerQuery, processUploads, sampleOffice, samplePdf, scanUploads } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday } from './helpers';

let unit: string;
let admin: string;
let director: string;
let anna: string;
let checklistTemplate: string;
const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => (error instanceof AppError ? error.code : `not an AppError: ${String(error)}`),
  );
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const pdf = (seed = newId()) => Buffer.from(`%PDF-1.7\n% ${seed}\n%%EOF\n`);
const png = () =>
  sharp({ create: { width: 200, height: 100, channels: 3, background: { r: Math.floor(Math.random() * 255), g: 120, b: 80 } } })
    .png()
    .toBuffer();

async function announce(
  userId: string,
  target: AnnounceInput['target'],
  bytes: Buffer,
  fileName: string,
  extra: Partial<AnnounceInput> = {},
) {
  const ctx = await as(userId);
  const id = newId();
  const announced = await announceUpload(ctx, id, {
    fileName,
    sizeBytes: bytes.length,
    sha256: sha(bytes),
    target,
    onDuplicate: 'new',
    ...extra,
  });
  return { ctx, id, announced };
}
async function put(userId: string, target: AnnounceInput['target'], bytes: Buffer, fileName: string, extra: Partial<AnnounceInput> = {}) {
  const { ctx, id, announced } = await announce(userId, target, bytes, fileName, extra);
  if (announced.status !== 'ready') throw new Error(announced.status);
  return uploadContent(ctx, id, bytes);
}
const newTask = async (overrides: Record<string, unknown> = {}) =>
  createTask(await as(director), newId(), {
    unitId: unit,
    title: `Ablage ${newId().slice(-6)}`,
    assigneeUserId: anna,
    dueOn: dayFromToday(1),
    ...overrides,
  });
/** Closes a task as if it had been closed that many months ago. */
const close = (taskId: string, monthsAgo: number) =>
  ownerQuery(
    pool,
    `UPDATE tasks SET status = 'COMPLETED', completed_at = now() - make_interval(months => $2), archived_at = now() - make_interval(months => $2) WHERE id = $1`,
    [taskId, monthsAgo],
  );
const madeYearsAgo = (fileId: string, years: number) =>
  ownerQuery(pool, `UPDATE files SET created_at = now() - make_interval(years => $2) WHERE id = $1`, [fileId, years]);
const listed = (recordId: string) =>
  ownerQuery<{ type: string; category: string; state: string; anchor: string }>(
    pool,
    `SELECT entity_type AS type, category_key AS category, state::text, anchor_on::text AS anchor FROM retention_candidates WHERE entity_id = $1 ORDER BY category_key`,
    [recordId],
  );
async function documentType(rules: { validity?: 'NONE' | 'OPTIONAL' | 'REQUIRED'; retentionCategory?: string | null }) {
  const type = await createMasterValue(await as(admin), newId(), { listKey: 'document-type', label: `Belegart ${newId().slice(-6)}` });
  await setDocumentTypeRules(await as(admin), type.id, {
    validity: rules.validity ?? 'NONE',
    retentionCategory: rules.retentionCategory ?? null,
    version: 0,
  });
  return type.id;
}
const settle = async () => {
  await scanUploads();
  await processUploads();
};

beforeAll(async () => {
  unit = await createUnit('DUA');
  admin = await createUser();
  await assignRole(admin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unit);
  anna = await createUser();
  await assignRole(anna, 'EMP', unit);
  checklistTemplate = newId();
  await createTemplate(await as(admin), checklistTemplate, {
    kind: 'CHECKLIST',
    name: `Regalprüfung ${newId().slice(-6)}`,
    use: 'LOCKED',
    content: {
      title: 'Regal prüfen',
      description: null,
      reviewRequired: false,
      proofRequired: false,
      compliance: false,
      items: [{ label: 'Regal sauber', kind: 'PASS_FAIL', photoRequired: true, target: null }],
    },
  } as never);
});
beforeEach(() => {
  clearGrantCache();
  scannerControl.unavailable = false;
  scannerControl.maxBytes = null;
});
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('RT-7: a file is listed once, by its own category (F-10)', () => {
  it('files of four categories on a closed task: each under its own, from where its category starts; a hold covers its category only', async () => {
    const accounting = await documentType({ retentionCategory: 'accounting' });
    const media = await documentType({ retentionCategory: 'media' });
    const task = await newTask();
    const plain = await put(anna, { recordType: 'Task', recordId: task.id }, pdf(), 'notiz.pdf');
    const invoiceNew = await put(anna, { recordType: 'Task', recordId: task.id }, pdf(), 'rechnung-neu.pdf', {
      documentTypeId: accounting,
    });
    const invoiceOld = await put(anna, { recordType: 'Task', recordId: task.id }, pdf(), 'rechnung-alt.pdf', {
      documentTypeId: accounting,
    });
    const picture = await put(anna, { recordType: 'Task', recordId: task.id }, pdf(), 'foto.pdf', { documentTypeId: media });
    const commentId = newId();
    await writeComment(await as(anna), commentId, { record: { type: 'Task', id: task.id }, body: 'Mit Anhang' });
    const onComment = await put(anna, { recordType: 'Comment', recordId: commentId }, pdf(), 'anhang.pdf');
    const withList = await newTask({ templateId: checklistTemplate });
    const run = await getChecklist(await as(anna), withList.id);
    const onItem = await put(
      anna,
      { recordType: 'ChecklistItem', recordId: run.items[0]?.id ?? '', purpose: 'photo' },
      await png(),
      'regal.png',
    );
    await madeYearsAgo(invoiceOld.id, 12);
    await madeYearsAgo(picture.id, 11);
    await close(task.id, 36);
    await close(withList.id, 36);
    await runRetentionScan();

    const taskRow = await listed(task.id);
    expect(taskRow).toMatchObject([{ type: 'Task', category: 'tasks', state: 'DUE' }]);
    const closedOn = taskRow[0]?.anchor ?? '';
    // On the task, no document type: the place's category, from the day the task was closed.
    expect(await listed(plain.id)).toEqual([{ type: 'File', category: 'tasks', state: 'DUE', anchor: closedOn }]);
    // An invoice of this year: ten years from the end of this business year, so not on the list.
    expect(await listed(invoiceNew.id)).toEqual([]);
    // An invoice that came in twelve years ago: due under accounting, from the end of that business year.
    const year = Number(new Date().toISOString().slice(0, 4));
    const old = await listed(invoiceOld.id);
    expect(old).toMatchObject([{ type: 'File', category: 'accounting', state: 'DUE' }]);
    expect(old[0]?.anchor.slice(4)).toBe('-12-31');
    expect([year - 12, year - 13]).toContain(Number(old[0]?.anchor.slice(0, 4)));
    // Media: from the day the file was made.
    expect(await listed(picture.id)).toMatchObject([{ type: 'File', category: 'media', state: 'DUE' }]);
    // On a comment and on a checklist item of the closed task.
    expect(await listed(onComment.id)).toEqual([{ type: 'File', category: 'comments', state: 'DUE', anchor: closedOn }]);
    expect(await listed(onItem.id)).toMatchObject([{ type: 'File', category: 'tasks', state: 'DUE' }]);

    // A hold on "tasks" for the year the task was closed: the task and the files of that category; nothing else.
    const holdId = newId();
    const held = await setHold(await as(admin), holdId, {
      unitId: unit,
      categories: ['tasks'],
      periodFrom: `${closedOn.slice(0, 4)}-01-01`,
      periodTo: `${closedOn.slice(0, 4)}-12-31`,
      reason: 'Betriebsprüfung',
      until: null,
    });
    await runRetentionScan();
    expect(await listed(task.id)).toMatchObject([{ state: 'ON_HOLD' }]);
    expect(await listed(plain.id)).toMatchObject([{ category: 'tasks', state: 'ON_HOLD' }]);
    expect(await listed(onComment.id)).toMatchObject([{ category: 'comments', state: 'DUE' }]);
    expect(await listed(invoiceOld.id)).toMatchObject([{ category: 'accounting', state: 'DUE' }]);
    // Lifted again, so the tests below find their records due.
    await liftHold(await as(admin), holdId, {
      version: held.holds.find((hold) => hold.id === holdId)?.version ?? 1,
      reason: 'Prüfung beendet',
    });
  });

  it('a file that is also on an open record is not due; once that record is closed too, the later closing counts', async () => {
    const first = await newTask();
    const second = await newTask();
    const bytes = pdf();
    const file = await put(anna, { recordType: 'Task', recordId: first.id }, bytes, 'beide.pdf');
    const linked = await announce(anna, { recordType: 'Task', recordId: second.id }, bytes, 'beide.pdf', { onDuplicate: 'link' });
    expect(linked.announced.status).toBe('linked');
    await close(first.id, 40);
    await runRetentionScan();
    expect(await listed(first.id)).toMatchObject([{ type: 'Task', state: 'DUE' }]);
    expect(await listed(file.id)).toEqual([]);
    await close(second.id, 30);
    await runRetentionScan();
    const row = await listed(file.id);
    expect(row).toMatchObject([{ type: 'File', category: 'tasks', state: 'DUE' }]);
    expect(row[0]?.anchor).toBe((await listed(second.id))[0]?.anchor);
  });

  it('a file whose document type is changed gets the type’s category, and leaves the list it was on', async () => {
    const accounting = await documentType({ retentionCategory: 'accounting' });
    const task = await newTask();
    const file = await put(anna, { recordType: 'Task', recordId: task.id }, pdf(), 'beleg.pdf');
    const category = async () =>
      (await ownerQuery<{ key: string }>(pool, `SELECT retention_category_key AS key FROM files WHERE id = $1`, [file.id]))[0]?.key;
    expect(await category()).toBe('tasks');
    let detail = await fileDetail(await as(anna), file.id);
    detail = await updateFile(await as(anna), file.id, { version: detail.version, documentTypeId: accounting });
    expect(await category()).toBe('accounting');
    const history = await ownerQuery<{ changes: Array<{ field: string; old: unknown; new: unknown }> }>(
      pool,
      `SELECT changes FROM audit.entries WHERE entity_type = 'File' AND entity_id = $1 AND action = 'UPDATE' ORDER BY occurred_at DESC LIMIT 1`,
      [file.id],
    );
    expect(history[0]?.changes).toContainEqual({ field: 'retentionCategory', old: 'tasks', new: 'accounting' });
    // Without a type again: the category of the place it was put on.
    detail = await updateFile(await as(anna), file.id, { version: detail.version, documentTypeId: null });
    expect(await category()).toBe('tasks');

    await close(task.id, 36);
    await runRetentionScan();
    expect(await listed(file.id)).toMatchObject([{ category: 'tasks', state: 'DUE' }]);
    await ownerQuery(pool, `UPDATE tasks SET archived_at = NULL, status = 'OPEN', completed_at = NULL WHERE id = $1`, [task.id]);
    await updateFile(await as(anna), file.id, { version: detail.version, documentTypeId: accounting });
    await close(task.id, 36);
    await runRetentionScan();
    expect(await listed(file.id)).toEqual([]);
  });

  it('two scans at the same moment: neither fails, and a record is on the list once', async () => {
    const task = await newTask();
    const file = await put(anna, { recordType: 'Task', recordId: task.id }, pdf(), 'doppelt.pdf');
    await close(task.id, 36);
    for (let round = 0; round < 6; round += 1) {
      await ownerQuery(pool, `DELETE FROM retention_candidates WHERE entity_id = ANY($1::uuid[])`, [[task.id, file.id]]);
      const both = await Promise.allSettled([runRetentionScan(), runRetentionScan()]);
      expect(both.map((entry) => entry.status)).toEqual(['fulfilled', 'fulfilled']);
      expect(await listed(task.id)).toHaveLength(1);
      expect(await listed(file.id)).toHaveLength(1);
    }
  });
});

describe('FL-12: files (F-20)', () => {
  it('a file keeps a deactivated document type: a new version is accepted, and the type’s rule for the date stays', async () => {
    const type = await documentType({ validity: 'REQUIRED' });
    const task = await newTask();
    const file = await put(anna, { recordType: 'Task', recordId: task.id }, pdf(), 'ausweis.pdf', {
      documentTypeId: type,
      validUntil: dayFromToday(30),
    });
    const other = await put(anna, { recordType: 'Task', recordId: task.id }, pdf(), 'anderes.pdf');
    const value = await getMasterValue(await as(admin), type);
    await deactivateMasterValue(await as(admin), type, { version: value.version });

    const next = pdf();
    const withoutDate = await announce(anna, { fileId: file.id }, next, 'ausweis-2.pdf').then(
      () => 'ok',
      (error: unknown) => (error as AppError).code,
    );
    expect(withoutDate).toBe('VALIDATION_ERROR');
    const version = await put(anna, { fileId: file.id }, next, 'ausweis-2.pdf', { validUntil: dayFromToday(60) });
    expect(version.id).toBe(file.id);
    const detail = await fileDetail(await as(anna), file.id);
    expect(detail.versions).toHaveLength(2);
    expect(detail.documentType?.id).toBe(type);
    expect(detail.documentTypes.some((entry) => entry.id === type)).toBe(false);
    // The date alone can change, by the kept type's rule; taking it away is refused.
    expect(await answer(updateFile(await as(anna), file.id, { version: detail.version, validUntil: dayFromToday(90) }))).toBe('ok');
    const again = await fileDetail(await as(anna), file.id);
    expect(await answer(updateFile(await as(anna), file.id, { version: again.version, validUntil: null }))).toBe('VALIDATION_ERROR');
    // Another file cannot get the deactivated type.
    const otherDetail = await fileDetail(await as(anna), other.id);
    expect(await answer(updateFile(await as(anna), other.id, { version: otherDetail.version, documentTypeId: type }))).toBe(
      'VALIDATION_ERROR',
    );
  });

  it('the viewer offers "new version" exactly when the upload accepts one', async () => {
    const closedFirst = await newTask();
    const openSecond = await newTask();
    const bytes = pdf();
    const file = await put(anna, { recordType: 'Task', recordId: closedFirst.id }, bytes, 'zwei.pdf');
    await announce(anna, { recordType: 'Task', recordId: openSecond.id }, bytes, 'zwei.pdf', { onDuplicate: 'link' });
    const offered = async () => (await fileDetail(await as(anna), file.id)).may.newVersion;
    const accepted = async () => {
      const result = await announce(anna, { fileId: file.id }, pdf(), 'zwei-2.pdf').then(
        (made) => made.announced.status,
        (error: unknown) => (error as AppError).code,
      );
      return result === 'ready';
    };
    expect(await offered()).toBe(true);
    expect(await accepted()).toBe(true);
    // The record the file was first put on takes no more files: the server refuses, so the viewer does not offer.
    await ownerQuery(pool, `UPDATE tasks SET status = 'COMPLETED', completed_at = now(), archived_at = now() WHERE id = $1`, [
      closedFirst.id,
    ]);
    expect(await accepted()).toBe(false);
    expect(await offered()).toBe(false);
  });

  it('content missing from the store: "not available" (404) before anything is sent, and kept as an error', async () => {
    const task = await newTask();
    const marker = newId();
    const file = await put(anna, { recordType: 'Task', recordId: task.id }, samplePdf(1, marker), 'weg.pdf');
    await settle();
    expect(await answer(openVersion(await as(anna), file.id))).toBe('ok');
    expect(await answer(openPicture(await as(anna), file.id, 1, 1))).toBe('ok');
    const keys = await ownerQuery<{ key: string; version: string; unit: string }>(
      pool,
      `SELECT b.storage_key AS key, v.id AS version, v.unit_id AS unit FROM file_versions v JOIN file_blobs b ON b.id = v.blob_id WHERE v.file_id = $1`,
      [file.id],
    );
    const kept = async () =>
      (
        await ownerQuery<{ n: number }>(
          pool,
          `SELECT coalesce(sum(event_count), 0)::int AS n FROM error_groups WHERE title LIKE '%stored content is missing%'`,
        )
      )[0]?.n ?? 0;
    const before = await kept();
    await fileStorage().remove(keys[0]?.key ?? '');
    await fileStorage().remove(`previews/${keys[0]?.unit}/${keys[0]?.version}/page-1.webp`);
    const failure = await openVersion(await as(anna), file.id).then(
      () => null,
      (error: unknown) => error as AppError,
    );
    expect(failure).toMatchObject({ code: 'FILE_CONTENT_MISSING', status: 404 });
    expect(await answer(openPicture(await as(anna), file.id, 1, 1))).toBe('FILE_CONTENT_MISSING');
    expect(await kept()).toBe(before + 2);
  });

  it('a PDF page of extreme height gets a picture of bounded size', async () => {
    const task = await newTask();
    const file = await put(anna, { recordType: 'Task', recordId: task.id }, samplePdf(1, newId(), [200, 40_000]), 'rolle.pdf');
    await settle();
    const detail = await fileDetail(await as(anna), file.id);
    expect(detail.shown.preview).toBe('ready');
    const picture = await sharp(await openPicture(await as(anna), file.id, 1, 1)).metadata();
    expect(picture.height).toBeLessThanOrEqual(16_000);
    expect(picture.width * picture.height).toBeLessThanOrEqual(40_000_000);
  });

  it('the person export leaves out a file whose virus check has not finished, and says so in its row', async () => {
    const carla = await createUser();
    await assignRole(carla, 'EMP', unit);
    clearGrantCache();
    const task = await newTask({ assigneeUserId: carla });
    const checked = pdf();
    await put(carla, { recordType: 'Task', recordId: task.id }, checked, 'geprueft.pdf');
    await scanUploads();
    scannerControl.unavailable = true;
    const waiting = pdf();
    const pending = await put(carla, { recordType: 'Task', recordId: task.id }, waiting, 'wartet.pdf');
    const exportId = newId();
    await requestPersonExport(await as(admin), carla, exportId, { parts: ['files'], tableFormat: 'CSV', reason: 'Auskunft' });
    expect(await runExport({ jobId: exportId })).toMatchObject({ state: 'READY' });
    const zip = unzipSync(new Uint8Array((await exportContent(await as(admin), exportId)).bytes));
    const inFolder = Object.keys(zip).filter((path) => path.startsWith('dateien/'));
    expect(inFolder).toHaveLength(1);
    expect(inFolder[0]).toContain('geprueft.pdf');
    expect(Buffer.from(zip[inFolder[0] ?? ''] ?? new Uint8Array()).equals(checked)).toBe(true);
    expect(Object.values(zip).some((bytes) => Buffer.from(bytes).equals(waiting))).toBe(false);
    const table = strFromU8(zip['tabellen/Dateien.csv'] ?? new Uint8Array());
    expect(table).toContain('wartet.pdf');
    expect(table).toContain('nicht enthalten: die Virenprüfung läuft noch');
    // Tidy: the waiting check runs once the scanner is back.
    scannerControl.unavailable = false;
    await scanUploads();
    expect((await fileDetail(await as(carla), pending.id)).shown.state).toBe('ready');
  });

  it('Word and Excel are told by the parts of the archive', async () => {
    const task = await newTask();
    expect(await put(anna, { recordType: 'Task', recordId: task.id }, sampleOffice('docx', newId()), 'brief.docx')).toMatchObject({
      kind: 'docx',
    });
    expect(await put(anna, { recordType: 'Task', recordId: task.id }, sampleOffice('xlsx', newId()), 'liste.xlsx')).toMatchObject({
      kind: 'xlsx',
    });
    // A Word file named .xlsx is not what its name says.
    const wrong = await put(anna, { recordType: 'Task', recordId: task.id }, sampleOffice('docx', newId()), 'liste.xlsx').then(
      () => 'ok',
      (error: unknown) => (error as AppError).code,
    );
    expect(wrong).toBe('FILE_TYPE_NOT_ALLOWED');
  });
});

describe('SC-2: the virus check that waits (F-13)', () => {
  const blobOf = async (fileId: string) =>
    (
      await ownerQuery<{ id: string; status: string }>(
        pool,
        `SELECT b.id, b.scan_status::text AS status FROM file_versions v JOIN file_blobs b ON b.id = v.blob_id WHERE v.file_id = $1`,
        [fileId],
      )
    )[0];
  const jobsOf = (blobId: string) =>
    pool
      .query<{ backoff: boolean; max: number; retry_limit: number }>(
        `SELECT retry_backoff AS backoff, retry_delay_max AS max, retry_limit FROM pgboss.job WHERE name = 'files.scan' AND data->>'blobId' = $1 AND state IN ('created', 'retry')`,
        [blobId],
      )
      .then((result) => result.rows);

  it('the wait between two tries is at most 15 minutes', async () => {
    const task = await newTask();
    const file = await put(anna, { recordType: 'Task', recordId: task.id }, pdf(), 'warten.pdf');
    const blob = await blobOf(file.id);
    expect(await jobsOf(blob?.id ?? '')).toEqual([{ backoff: true, max: 900, retry_limit: 30 }]);
    await scanUploads();
  });

  it('content the scanner refuses as too large ends "not checked" and can be downloaded', async () => {
    const task = await newTask();
    scannerControl.maxBytes = 10;
    const file = await put(anna, { recordType: 'Task', recordId: task.id }, pdf(), 'gross.pdf');
    await scanUploads();
    expect((await blobOf(file.id))?.status).toBe('NOT_SCANNED');
    expect(await jobsOf((await blobOf(file.id))?.id ?? '')).toEqual([]);
    expect(await answer(openVersion(await as(anna), file.id))).toBe('ok');
    expect((await fileDetail(await as(anna), file.id)).shown.state).toBe('not-checked');
  });

  it('a file whose tries are used up is sent to the check again by the hourly look; after the set hours system administration is told once', async () => {
    const task = await newTask();
    scannerControl.unavailable = true;
    const file = await put(anna, { recordType: 'Task', recordId: task.id }, pdf(), 'haengt.pdf');
    const blob = await blobOf(file.id);
    const blobId = blob?.id ?? '';
    // Its own tries are over: no job is left for it.
    await pool.query(`DELETE FROM pgboss.job WHERE name = 'files.scan' AND data->>'blobId' = $1`, [blobId]);
    expect(await jobsOf(blobId)).toEqual([]);
    // Too early: the file's own tries come first.
    await sweepWaitingScans(new Date(Date.now() + 5 * 60_000));
    expect(await jobsOf(blobId)).toEqual([]);
    const soon = await sweepWaitingScans(new Date(Date.now() + 20 * 60_000));
    expect(soon.rescanned).toBeGreaterThanOrEqual(1);
    expect(await jobsOf(blobId)).toHaveLength(1);
    // The interface shows that files wait.
    const virus = (await listInterfaces(await as(admin))).find((entry) => entry.key === 'virus-scan');
    expect(virus?.waitingFiles?.count).toBeGreaterThanOrEqual(1);

    const told = async () =>
      (
        await ownerQuery<{ n: number }>(
          pool,
          `SELECT count(*)::int AS n FROM notifications WHERE event_type_key = 'files.scan.waiting' AND recipient_user_id = $1`,
          [admin],
        )
      )[0]?.n ?? 0;
    // This file has waited longest of all (the message is kept once per outage, by the oldest file).
    await ownerQuery(pool, `UPDATE file_blobs SET created_at = '2001-01-01' WHERE id = $1`, [blobId]);
    const before = await told();
    const late = await sweepWaitingScans(new Date(Date.now() + 3 * 3_600_000));
    expect(late.waitingLong).toBeGreaterThanOrEqual(1);
    await deliverNotifications();
    expect(await told()).toBe(before + 1);
    await sweepWaitingScans(new Date(Date.now() + 4 * 3_600_000));
    await deliverNotifications();
    expect(await told()).toBe(before + 1);

    // The scanner is back: the waiting job checks the file.
    scannerControl.unavailable = false;
    await scanUploads();
    expect((await blobOf(file.id))?.status).toBe('CLEAN');
  });
});

describe('the scanner against a stand-in for the daemon’s socket (slice 2c)', () => {
  let server: Server;
  let port = 0;
  let mode: 'clean' | 'found' | 'too-large' | 'silent' = 'clean';
  let received = 0;

  beforeAll(async () => {
    server = createServer((socket) => {
      let buffer = Buffer.alloc(0);
      let answered = false;
      const reply = (text: string) => {
        if (answered) return;
        answered = true;
        socket.end(`${text}\0`);
      };
      socket.on('error', () => undefined);
      socket.on('data', (data) => {
        buffer = Buffer.concat([buffer, data]);
        if (mode === 'silent') return;
        // The daemon refuses a stream beyond its limit as soon as it sees it, without reading the rest.
        if (mode === 'too-large' && buffer.length > 1024) return reply('INSTREAM size limit exceeded. ERROR');
        const command = 'zINSTREAM\0';
        if (buffer.length < command.length) return;
        let offset = command.length;
        const parts: Buffer[] = [];
        while (offset + 4 <= buffer.length) {
          const size = buffer.readUInt32BE(offset);
          if (size === 0) {
            const content = Buffer.concat(parts);
            received = content.length;
            return reply(content.toString('latin1').includes(EICAR) ? 'stream: Eicar-Test-Signature FOUND' : 'stream: OK');
          }
          if (offset + 4 + size > buffer.length) return;
          parts.push(buffer.subarray(offset + 4, offset + 4 + size));
          offset += 4 + size;
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('clean, found, too large, no answer, not reachable', async () => {
    const scanner = clamavScanner('127.0.0.1', port, 400);
    mode = 'clean';
    const large = Buffer.alloc(200_000, 7);
    expect(await scanner.scan(large)).toEqual({ verdict: 'CLEAN' });
    // Sent in pieces, and all of it arrived.
    expect(received).toBe(large.length);
    mode = 'found';
    expect(await scanner.scan(Buffer.from(`Text ${EICAR}`))).toEqual({ verdict: 'INFECTED', signature: 'Eicar-Test-Signature' });
    mode = 'too-large';
    expect(await scanner.scan(Buffer.alloc(2_000_000, 1))).toEqual({ verdict: 'TOO_LARGE' });
    mode = 'silent';
    expect(await scanner.scan(Buffer.from('still'))).toMatchObject({ verdict: 'UNAVAILABLE', error: 'scanner timed out' });
    // Nobody listens on the port.
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const free = (closed.address() as { port: number }).port;
    await new Promise((resolve) => closed.close(resolve));
    expect(await clamavScanner('127.0.0.1', free, 400).scan(Buffer.from('x'))).toMatchObject({ verdict: 'UNAVAILABLE' });
  });
});

describe('the file store against a folder (slice 2c)', () => {
  it('writes, reads, streams, replaces and removes; a name that is no storage name is refused', async () => {
    const root = await mkdtemp(join(tmpdir(), 'elisapart-store-'));
    try {
      const store = localStorage(root);
      const key = 'blobs/unit-1/ab/abcdef';
      expect(await store.exists(key)).toBe(false);
      await store.put(key, Buffer.from('eins'));
      expect(await store.exists(key)).toBe(true);
      expect((await store.get(key)).toString()).toBe('eins');
      await store.put(key, Buffer.from('zwei'));
      const chunks: Buffer[] = [];
      for await (const chunk of await store.stream(key)) chunks.push(chunk as Buffer);
      expect(Buffer.concat(chunks).toString()).toBe('zwei');
      // Nothing half-written is left beside the file.
      expect(await readdir(join(root, 'blobs/unit-1/ab'))).toEqual(['abcdef']);
      await store.remove(key);
      expect(await store.exists(key)).toBe(false);
      // Removing what is not there is not an error.
      await store.remove(key);
      await expect(store.get(key)).rejects.toThrow();
      for (const bad of ['../outside', '/etc/passwd', 'blobs/../../x', 'Blobs/UPPER', 'a//b', ''])
        await expect(store.put(bad, Buffer.from('x'))).rejects.toThrow('not a storage name');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('EX-6: CSV cells (F-16)', () => {
  it('a cell that would be read as a formula gets a leading apostrophe; numbers and phone numbers stay', () => {
    expect(csvCell('=1+1')).toBe(`"'=1+1"`);
    expect(csvCell('+SUM(A1:A9)')).toBe(`"'+SUM(A1:A9)"`);
    expect(csvCell('-2+cmd|x')).toBe(`"'-2+cmd|x"`);
    expect(csvCell('@import')).toBe(`"'@import"`);
    expect(csvCell('\t=1')).toBe(`"'\t=1"`);
    expect(csvCell('\r=1')).toBe(`"'\r=1"`);
    expect(csvCell('=HYPERLINK("http://x";"y")')).toBe(`"'=HYPERLINK(""http://x"";""y"")"`);
    expect(csvCell('+49 331 555 1004')).toBe('"+49 331 555 1004"');
    expect(csvCell('-12,5')).toBe('"-12,5"');
    expect(csvCell('Anna = Leitung')).toBe('"Anna = Leitung"');
    expect(csvText([['a', '=b']])).toBe(`"a";"'=b"\r\n`);
  });
});
