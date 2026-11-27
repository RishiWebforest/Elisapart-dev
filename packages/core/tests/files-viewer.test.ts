// Slice 2c part 2: the viewer (COM-17): pictures of images and PDF pages and the text of PDFs (PV-1,
// PV-2), the file's details and versions, editing (FL-7) and "remove from this record" (FL-8).
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  announceUpload,
  buildAuthContext,
  clearGrantCache,
  createTask,
  disconnectDb,
  fileDetail,
  newId,
  openPicture,
  openVersion,
  recordFiles,
  removeFromRecord,
  updateFile,
  uploadContent,
  FILE_SETTINGS,
  type CreateTaskInput,
} from '../src';
import { systemScope, withScope } from '../src/db/scope';
import { SYSTEM_ACTOR } from '../src/platform/actor';
import { stopSenderBoss } from '../src/platform/jobs';
import { setSetting } from '../src/platform/settings/settings.service';
import { deliverNotifications, ownerPool, ownerQuery, processUploads, samplePdf, scanUploads } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday } from './helpers';

let unit: string;
let lena: string;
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
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const task = (overrides: Partial<CreateTaskInput> = {}): CreateTaskInput => ({
  unitId: unit,
  title: `Handbuch lesen ${newId().slice(-6)}`,
  description: null,
  assigneeUserId: anna,
  dueOn: dayFromToday(3),
  ...overrides,
});
const isWebp = (bytes: Buffer) => bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP';

async function put(
  userId: string,
  target: { recordType: string; recordId: string } | { fileId: string },
  bytes: Buffer,
  fileName: string,
  note?: string,
) {
  const ctx = await as(userId);
  const id = newId();
  const announced = await announceUpload(ctx, id, {
    fileName,
    sizeBytes: bytes.length,
    sha256: sha(bytes),
    target,
    onDuplicate: 'new',
    ...(note ? { note } : {}),
  });
  if (announced.status !== 'ready') throw new Error(announced.status);
  return uploadContent(ctx, id, bytes);
}
/** The checks and the pictures, as the worker runs them. */
const settle = async () => {
  await scanUploads();
  await processUploads();
};
const png = (seed: number) =>
  sharp({ create: { width: 200, height: 100, channels: 3, background: { r: seed % 255, g: 120, b: 80 } } })
    .png()
    .toBuffer();

beforeAll(async () => {
  unit = await createUnit('XFV');
  lena = await createUser();
  await assignRole(lena, 'LA', unit);
  [anna, ben] = [await createUser(), await createUser()];
  for (const user of [anna, ben]) await assignRole(user, 'EMP', unit);
  await deliverNotifications();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('pictures and text (PV-1, PV-2)', () => {
  it('a PDF gets a picture per page, its page count and its text; a page that is not there is "not found"', async () => {
    const made = await createTask(await as(lena), newId(), task());
    const file = await put(anna, { recordType: 'Task', recordId: made.id }, samplePdf(3, `Handbuch ${newId().slice(-4)}`), 'Handbuch.pdf');
    expect(file.thumbnail).toBeNull();
    await settle();
    const [tile] = (await recordFiles(await as(anna), 'Task', made.id)).files;
    expect(tile?.thumbnail).toBe(`/api/v1/files/${file.id}/versions/1/thumbnail`);
    const detail = await fileDetail(await as(anna), file.id);
    expect(detail.shown).toMatchObject({ preview: 'ready', previewPages: 3, pageCount: 3, state: 'ready' });
    expect(isWebp(await openPicture(await as(anna), file.id, 1, 2))).toBe(true);
    expect(isWebp(await openPicture(await as(anna), file.id, 1, 'thumbnail'))).toBe(true);
    expect(await answer(openPicture(await as(anna), file.id, 1, 4))).toBe('NOT_FOUND');
    const text = await ownerQuery<{ content: string; method: string }>(
      owner,
      `SELECT t.content, t.method FROM file_texts t JOIN file_versions v ON v.id = t.file_version_id WHERE v.file_id = $1`,
      [file.id],
    );
    expect(text[0]?.method).toBe('TEXT_LAYER');
    expect(text[0]?.content).toContain('Handbuch');
    expect(text[0]?.content).toContain('3');
  });

  it('a photo is drawn small and large; a Word file has no preview; a broken PDF has none but stays downloadable', async () => {
    const made = await createTask(await as(lena), newId(), task());
    const photo = await put(anna, { recordType: 'Task', recordId: made.id }, await png(1), 'Foto.png');
    const word = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(`word/document.xml ${newId()}`)]);
    const doc = await put(anna, { recordType: 'Task', recordId: made.id }, word, 'Brief.docx');
    const broken = await put(anna, { recordType: 'Task', recordId: made.id }, Buffer.from(`%PDF-1.7 kaputt ${newId()}`), 'kaputt.pdf');
    await settle();
    expect((await fileDetail(await as(anna), photo.id)).shown).toMatchObject({ preview: 'ready', previewPages: 1, pageCount: null });
    expect((await sharp(await openPicture(await as(anna), photo.id, 1, 1)).metadata()).width).toBe(200);
    expect((await fileDetail(await as(anna), doc.id)).shown.preview).toBe('unsupported');
    expect(await answer(openPicture(await as(anna), doc.id, 1, 1))).toBe('FILE_NOT_READY');
    expect((await fileDetail(await as(anna), broken.id)).shown.preview).toBe('failed');
    expect((await openVersion(await as(anna), broken.id)).fileName).toBe('kaputt.pdf');
  });

  it('only the first pages up to the setting are drawn; the count says how many there are', async () => {
    await withScope(systemScope('test'), (tx) =>
      setSetting(tx, SYSTEM_ACTOR, FILE_SETTINGS.previewMaxPages, 2, { effectiveFrom: new Date(Date.now() - 1000), reason: 'viewer test' }),
    );
    try {
      const made = await createTask(await as(lena), newId(), task());
      const file = await put(anna, { recordType: 'Task', recordId: made.id }, samplePdf(4, `Lang ${newId().slice(-4)}`), 'Lang.pdf');
      await settle();
      expect((await fileDetail(await as(anna), file.id)).shown).toMatchObject({ previewPages: 2, pageCount: 4 });
      expect(await answer(openPicture(await as(anna), file.id, 1, 3))).toBe('NOT_FOUND');
    } finally {
      await withScope(systemScope('test'), (tx) =>
        setSetting(tx, SYSTEM_ACTOR, FILE_SETTINGS.previewMaxPages, 10, { reason: 'viewer test done' }),
      );
    }
  });
});

describe('the file in the viewer (COM-17)', () => {
  it('shows its versions, the records the reader may see and what the reader may do; an older version can be shown', async () => {
    const made = await createTask(await as(lena), newId(), task());
    const file = await put(anna, { recordType: 'Task', recordId: made.id }, samplePdf(1, `V1 ${newId()}`), 'Plan.pdf');
    await put(anna, { fileId: file.id }, samplePdf(1, `V2 ${newId()}`), 'Plan neu.pdf', 'Seite 2 korrigiert');
    await settle();
    const detail = await fileDetail(await as(anna), file.id, { fromLinkId: file.linkId });
    expect(detail.versions.map((version) => [version.versionNo, version.fileName, version.current, version.note])).toEqual([
      [2, 'Plan neu.pdf', true, 'Seite 2 korrigiert'],
      [1, 'Plan.pdf', false, null],
    ]);
    expect(detail.shown.versionNo).toBe(2);
    expect(detail.records).toEqual([{ label: expect.stringContaining(made.title), href: `/tasks/${made.id}` }]);
    expect(detail.may).toEqual({ download: true, newVersion: true, edit: true, remove: true });
    expect((await fileDetail(await as(anna), file.id, { versionNo: 1 })).shown).toMatchObject({ versionNo: 1, current: false });
    expect(await answer(fileDetail(await as(anna), file.id, { versionNo: 9 }))).toBe('NOT_FOUND');
    // Ben cannot see Anna's task, so not the file either.
    expect(await answer(fileDetail(await as(ben), file.id))).toBe('NOT_FOUND');
    expect(await answer(openPicture(await as(ben), file.id, 1, 1))).toBe('NOT_FOUND');
  });

  it('title and tags are changed by the uploader or who manages the task, with the version counter', async () => {
    const made = await createTask(await as(lena), newId(), task({ reviewRequired: true, reviewerUserId: ben }));
    const file = await put(anna, { recordType: 'Task', recordId: made.id }, samplePdf(1, `T ${newId()}`), 'scan001.pdf');
    const first = await fileDetail(await as(anna), file.id);
    const renamed = await updateFile(await as(anna), file.id, {
      version: first.version,
      title: 'Lieferschein Bäckerei',
      tags: ['Küche', 'Küche', 'März'],
    });
    expect(renamed).toMatchObject({ title: 'Lieferschein Bäckerei', tags: ['Küche', 'März'], version: first.version + 1 });
    expect(await answer(updateFile(await as(anna), file.id, { version: first.version, title: 'alt' }))).toBe('VERSION_CONFLICT');
    expect(await answer(updateFile(await as(anna), file.id, { version: renamed.version, title: '  ' }))).toBe('VALIDATION_ERROR');
    // Ben reviews the task: he sees the file, but neither uploaded it nor manages the task.
    expect((await fileDetail(await as(ben), file.id)).may.edit).toBe(false);
    expect(await answer(updateFile(await as(ben), file.id, { version: renamed.version, title: 'Ben' }))).toBe('PERMISSION_DENIED');
    expect((await updateFile(await as(lena), file.id, { version: renamed.version, tags: [] })).tags).toEqual([]);
  });

  it('"remove from this record": by who added it or who manages the task; nothing is deleted and the history keeps it', async () => {
    const made = await createTask(await as(lena), newId(), task({ reviewRequired: true, reviewerUserId: ben }));
    const file = await put(anna, { recordType: 'Task', recordId: made.id }, await png(7), 'falsch.png');
    expect(await answer(removeFromRecord(await as(ben), file.id, file.linkId))).toBe('PERMISSION_DENIED');
    await removeFromRecord(await as(anna), file.id, file.linkId, 'Falsches Foto');
    expect(await answer(removeFromRecord(await as(anna), file.id, file.linkId))).toBe('NOT_FOUND');
    expect((await recordFiles(await as(lena), 'Task', made.id)).files).toEqual([]);
    expect(await answer(fileDetail(await as(lena), file.id))).toBe('NOT_FOUND');
    const rows = await ownerQuery<{ n: number }>(owner, 'SELECT count(*)::int AS n FROM files WHERE id = $1', [file.id]);
    expect(rows[0]?.n).toBe(1);
    const history = await ownerQuery<{ action: string; reason: string }>(
      owner,
      `SELECT action, reason FROM audit.entries WHERE entity_type = 'Task' AND entity_id = $1 AND action = 'UNLINK'`,
      [made.id],
    );
    expect(history).toEqual([{ action: 'UNLINK', reason: 'Falsches Foto' }]);
    // The manager may remove a file someone else added.
    const other = await put(anna, { recordType: 'Task', recordId: made.id }, await png(8), 'noch eins.png');
    await removeFromRecord(await as(lena), other.id, other.linkId);
    expect((await recordFiles(await as(lena), 'Task', made.id)).files).toEqual([]);
  });
});
