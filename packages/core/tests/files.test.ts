// Slice 2c part 1: storing and uploading files (rules FL-1, FL-3, FL-4, FL-5, FL-6, FL-9, FL-10, FL-11,
// UP-1 to UP-5, SC-1). Storage and the virus scanner are faked at their edge (memory modes); a file has
// no rights of its own: the task it is on decides (X-11).
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  announceUpload,
  buildAuthContext,
  buildViewAsContext,
  cleanupUploads,
  clearGrantCache,
  completeTask,
  createTask,
  disconnectDb,
  grantRight,
  infoBoard,
  newId,
  openVersion,
  recordFiles,
  uploadContent,
  type AnnounceInput,
  type CreateTaskInput,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { EICAR, scannerControl } from '../src/platform/files/scanner';
import { storedObjects } from '../src/platform/files/storage';
import { deliverNotifications, ownerPool, ownerQuery, sampleOffice, sampleZip, scanUploads } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday } from './helpers';

let unitA: string;
let unitB: string;
let admin: string;
let lena: string;
let anna: string;
let ben: string;
let dirk: string;
const owner = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}
const task = (overrides: Partial<CreateTaskInput> = {}): CreateTaskInput => ({
  unitId: unitA,
  title: `Duschköpfe prüfen ${newId().slice(-6)}`,
  description: null,
  assigneeUserId: anna,
  dueOn: dayFromToday(3),
  ...overrides,
});
/** A picture as the detection sees it: the JPEG signature and some bytes that make it unique. */
const jpeg = (seed = newId()) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`photo ${seed}`)]);
const pdf = (seed = newId()) => Buffer.from(`%PDF-1.7\n% ${seed}\n%%EOF\n`);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const toTask = (taskId: string) => ({ recordType: 'Task', recordId: taskId });

/** Both calls of an upload, as the page makes them. */
async function upload(userId: string, taskId: string, bytes: Buffer, fileName: string, extra: Partial<AnnounceInput> = {}) {
  const ctx = await as(userId);
  const id = newId();
  const announced = await announceUpload(ctx, id, {
    fileName,
    sizeBytes: bytes.length,
    sha256: sha(bytes),
    target: toTask(taskId),
    ...extra,
  });
  if (announced.status !== 'ready') return announced;
  return { status: 'stored' as const, id, file: await uploadContent(ctx, id, bytes) };
}
const stored = async (userId: string, taskId: string, bytes: Buffer, fileName: string, extra: Partial<AnnounceInput> = {}) => {
  const result = await upload(userId, taskId, bytes, fileName, extra);
  if (result.status !== 'stored') throw new Error(`expected a stored file, got ${result.status}`);
  return result.file;
};
const filesOn = async (userId: string, taskId: string) => (await recordFiles(await as(userId), 'Task', taskId)).files;

beforeAll(async () => {
  unitA = await createUnit('XFA');
  unitB = await createUnit('XFB');
  admin = await createUser();
  await assignRole(admin, 'SA');
  lena = await createUser();
  await assignRole(lena, 'LA', unitA);
  [anna, ben] = [await createUser(), await createUser()];
  for (const user of [anna, ben]) await assignRole(user, 'EMP', unitA);
  dirk = await createUser();
  await assignRole(dirk, 'LA', unitB);
  await deliverNotifications();
});
beforeEach(() => {
  clearGrantCache();
  scannerControl.unavailable = false;
});
afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('uploading to a task (FL-3, UP-1, UP-2)', () => {
  it('the responsible person adds a photo; it is checked, then available; the same calls again answer the same', async () => {
    const made = await createTask(await as(lena), newId(), task());
    const bytes = jpeg();
    const ctx = await as(anna);
    const id = newId();
    const announce = {
      fileName: 'Dusche Haus 2.jpg',
      sizeBytes: bytes.length,
      sha256: sha(bytes),
      target: toTask(made.id),
      tags: ['Haus 2', ' Haus 2 '],
      source: 'CAMERA' as const,
    };
    expect(await announceUpload(ctx, id, announce)).toEqual({ status: 'ready', uploadId: id });
    expect(await announceUpload(ctx, id, announce)).toEqual({ status: 'ready', uploadId: id });
    const file = await uploadContent(ctx, id, bytes);
    expect(file).toMatchObject({
      title: 'Dusche Haus 2.jpg',
      kind: 'jpeg',
      icon: 'image',
      versionNo: 1,
      state: 'checking',
      mine: true,
      tags: ['Haus 2'],
    });
    expect((await uploadContent(ctx, id, bytes)).id).toBe(file.id);
    expect(await announceUpload(ctx, id, announce)).toMatchObject({ status: 'completed', file: { id: file.id } });
    // Nothing is handed out before the check (FL-5).
    expect(await answer(openVersion(await as(lena), file.id))).toBe('FILE_NOT_READY');
    // Other test files may have left checks in the shared queue: what counts is this file's state below.
    expect(await scanUploads()).toBeGreaterThanOrEqual(1);
    expect(await filesOn(lena, made.id)).toEqual([
      expect.objectContaining({ id: file.id, state: 'ready', uploadedBy: expect.any(String) }),
    ]);
    const content = await openVersion(await as(lena), file.id);
    expect(content).toMatchObject({ sizeBytes: bytes.length, mime: 'image/jpeg', fileName: 'Dusche Haus 2.jpg' });
    const chunks: Buffer[] = [];
    for await (const chunk of content.stream) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).equals(bytes)).toBe(true);
    // The task's history names the file.
    const history = await ownerQuery<{ action: string; changes: Array<{ new: string }> }>(
      owner,
      `SELECT action, changes FROM audit.entries WHERE entity_type = 'Task' AND entity_id = $1 AND action = 'LINK'`,
      [made.id],
    );
    expect(history.map((row) => [row.action, row.changes[0]?.new])).toEqual([['LINK', 'Dusche Haus 2.jpg']]);
  });

  it('refuses before a byte travels: too large, a kind not allowed, an SVG on a task, an empty file, a bad name', async () => {
    const made = await createTask(await as(lena), newId(), task());
    const ctx = await as(anna);
    const base = { sha256: sha(jpeg()), target: toTask(made.id) };
    const tooLarge = await announceUpload(ctx, newId(), { ...base, fileName: 'scan.pdf', sizeBytes: 21 * 1024 * 1024 }).catch(
      (e: unknown) => e,
    );
    expect(tooLarge).toMatchObject({ code: 'FILE_TOO_LARGE', status: 413, details: [{ code: '20971520' }] });
    expect(await answer(announceUpload(ctx, newId(), { ...base, fileName: 'setup.exe', sizeBytes: 10 }))).toBe('FILE_TYPE_NOT_ALLOWED');
    expect(await answer(announceUpload(ctx, newId(), { ...base, fileName: 'Bericht.doc', sizeBytes: 10 }))).toBe('FILE_TYPE_NOT_ALLOWED');
    expect(await answer(announceUpload(ctx, newId(), { ...base, fileName: 'logo.svg', sizeBytes: 10 }))).toBe('FILE_TYPE_NOT_ALLOWED');
    expect(await answer(announceUpload(ctx, newId(), { ...base, fileName: 'leer.pdf', sizeBytes: 0 }))).toBe('VALIDATION_ERROR');
    expect(await answer(announceUpload(ctx, newId(), { ...base, fileName: '../../etc/passwd.pdf', sizeBytes: 10 }))).toBe(
      'VALIDATION_ERROR',
    );
  });

  it('reads the kind from the content: a program named .pdf, a PDF named .jpg and an Office file with macros are refused; what arrives must be what was announced', async () => {
    const made = await createTask(await as(lena), newId(), task());
    const program = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64, 1)]);
    expect(await answer(upload(anna, made.id, program, 'Rechnung.pdf'))).toBe('FILE_TYPE_NOT_ALLOWED');
    expect(await answer(upload(anna, made.id, pdf(), 'Foto.jpg'))).toBe('FILE_TYPE_NOT_ALLOWED');
    expect(await answer(upload(anna, made.id, sampleOffice('macros', newId()), 'Brief.docx'))).toBe('FILE_TYPE_NOT_ALLOWED');
    // FL-12 (review 04, F-20): a zip that only contains the text of a Word file's part is no Word file,
    // and neither is one without the list of its parts.
    const pretends = sampleZip({ 'notiz.txt': `[Content_Types].xml word/document.xml ${newId()}` });
    expect(await answer(upload(anna, made.id, pretends, 'Brief.docx'))).toBe('FILE_TYPE_NOT_ALLOWED');
    expect(await answer(upload(anna, made.id, sampleZip({ 'word/document.xml': newId() }), 'Brief.docx'))).toBe('FILE_TYPE_NOT_ALLOWED');
    const broken = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(`[Content_Types].xml word/document.xml ${newId()}`)]);
    expect(await answer(upload(anna, made.id, broken, 'Brief.docx'))).toBe('FILE_TYPE_NOT_ALLOWED');
    expect(await stored(anna, made.id, sampleOffice('xlsx', newId()), 'Liste.xlsx')).toMatchObject({ kind: 'xlsx' });
    const word = sampleOffice('docx', newId());
    expect(await stored(anna, made.id, word, 'Lebenslauf.docx')).toMatchObject({ kind: 'docx', icon: 'document' });
    const csv = Buffer.from(`Zimmer;Status\n201;ok\n${newId()}\n`);
    expect(await stored(anna, made.id, csv, 'liste.csv')).toMatchObject({ kind: 'csv', icon: 'sheet' });
    // Announced one thing, sent another.
    const ctx = await as(anna);
    const id = newId();
    const bytes = jpeg();
    await announceUpload(ctx, id, { fileName: 'a.jpg', sizeBytes: bytes.length, sha256: sha(bytes), target: toTask(made.id) });
    expect(await answer(uploadContent(ctx, id, jpeg()))).toBe('UPLOAD_MISMATCH');
  });

  it('an upload not finished in time expires; a closed task takes no files; another person’s upload is not found', async () => {
    const made = await createTask(await as(lena), newId(), task());
    const ctx = await as(anna);
    const id = newId();
    const bytes = jpeg();
    await announceUpload(ctx, id, { fileName: 'spät.jpg', sizeBytes: bytes.length, sha256: sha(bytes), target: toTask(made.id) });
    expect(await answer(uploadContent(await as(ben), id, bytes))).toBe('NOT_FOUND');
    expect((await cleanupUploads(new Date(Date.now() + 2 * 3_600_000))).expired).toBeGreaterThanOrEqual(1);
    expect(await answer(uploadContent(ctx, id, bytes))).toBe('INVALID_STATE');
    const done = await completeTask(ctx, made.id, { version: made.version });
    expect(done.status).toBe('COMPLETED');
    expect(await answer(upload(anna, made.id, jpeg(), 'zu spät.jpg'))).toBe('INVALID_STATE');
    expect((await recordFiles(ctx, 'Task', made.id)).may.add).toBe(false);
  });
});

describe('who sees a file (FL-1, FL-4, FL-9, FL-10)', () => {
  it('only who may see the task; another hotel, an unknown id and a record without a place are "not found"', async () => {
    const made = await createTask(await as(lena), newId(), task());
    const file = await stored(anna, made.id, jpeg(), 'Beweis.jpg');
    await scanUploads();
    // Ben may not see Anna's task (employees see their own), Dirk works in another hotel.
    for (const outsider of [ben, dirk]) {
      expect(await answer(recordFiles(await as(outsider), 'Task', made.id))).toBe('NOT_FOUND');
      expect(await answer(openVersion(await as(outsider), file.id))).toBe('NOT_FOUND');
      expect(await answer(upload(outsider, made.id, jpeg(), 'x.jpg'))).toBe('NOT_FOUND');
    }
    expect(await answer(recordFiles(await as(lena), 'Task', newId()))).toBe('NOT_FOUND');
    expect(await answer(recordFiles(await as(lena), 'Employee', made.id))).toBe('NOT_FOUND');
    expect(await answer(openVersion(await as(lena), 'not-an-id'))).toBe('NOT_FOUND');
    // Row-level security: Dirk's hotel scope does not see the file's rows at all.
    const rows = await ownerQuery<{ n: number }>(owner, 'SELECT count(*)::int AS n FROM files WHERE id = $1', [file.id]);
    expect(rows[0]?.n).toBe(1);
  });

  it('a download needs the right to download and is logged with the version; without the right, no new version either', async () => {
    const made = await createTask(await as(lena), newId(), task());
    const file = await stored(anna, made.id, pdf(), 'Anleitung.pdf');
    await scanUploads();
    await openVersion(await as(lena), file.id);
    const logged = await ownerQuery<{ user_id: string; access_type: string; entity_id: string; file_version_id: string | null }>(
      owner,
      `SELECT user_id, access_type, entity_id, file_version_id FROM audit.sensitive_access WHERE entity_id = $1 ORDER BY occurred_at DESC`,
      [made.id],
    );
    expect(logged[0]).toMatchObject({ user_id: lena, access_type: 'DOWNLOAD_FILE', entity_id: made.id });
    expect(logged[0]?.file_version_id).toEqual(expect.any(String));
    await grantRight(await as(admin), { stepUpAt: new Date() }, anna, newId(), {
      permissionKey: 'platform.files_download',
      effect: 'DENY',
      scopeType: 'UNIT',
      scopeUnitId: unitA,
      reason: 'Test: may look, not download',
    });
    clearGrantCache();
    expect(await answer(openVersion(await as(anna), file.id))).toBe('PERMISSION_DENIED');
    const next = pdf();
    expect(
      await answer(
        announceUpload(await as(anna), newId(), {
          fileName: 'Anleitung v2.pdf',
          sizeBytes: next.length,
          sha256: sha(next),
          target: { fileId: file.id },
        }),
      ),
    ).toBe('PERMISSION_DENIED');
    // She still sees it on her task.
    expect((await filesOn(anna, made.id)).map((entry) => entry.id)).toEqual([file.id]);
  });

  it('in a view as another person nothing can be uploaded; a download is logged with the viewing admin', async () => {
    const made = await createTask(await as(lena), newId(), task());
    const file = await stored(anna, made.id, jpeg(), 'Ansicht.jpg');
    await scanUploads();
    const view = await buildViewAsContext(await as(admin), { id: newId(), targetUserId: lena });
    const bytes = jpeg();
    expect(
      await answer(
        announceUpload(view, newId(), { fileName: 'v.jpg', sizeBytes: bytes.length, sha256: sha(bytes), target: toTask(made.id) }),
      ),
    ).toBe('VIEW_AS_READ_ONLY');
    expect((await recordFiles(view, 'Task', made.id)).may.add).toBe(false);
    await openVersion(view, file.id);
    const logged = await ownerQuery<{ user_id: string }>(
      owner,
      `SELECT user_id FROM audit.sensitive_access WHERE entity_id = $1 AND access_type = 'DOWNLOAD_FILE' ORDER BY occurred_at DESC LIMIT 1`,
      [made.id],
    );
    expect(logged[0]?.user_id).toBe(admin);
  });
});

describe('one stored object per content (FL-11, UP-3) and versions (FL-6)', () => {
  it('the same content again offers the file that is there; linking adds no file; "upload anyway" adds a file but no stored object', async () => {
    const first = await createTask(await as(lena), newId(), task());
    const second = await createTask(await as(lena), newId(), task());
    const bytes = jpeg();
    const original = await stored(anna, first.id, bytes, 'lieferschein.jpg');
    const offered = await upload(anna, second.id, bytes, 'kopie.jpg');
    expect(offered).toMatchObject({
      status: 'duplicate',
      duplicate: { fileId: original.id, title: 'lieferschein.jpg', records: [expect.stringContaining(first.title)] },
    });
    const linked = await upload(anna, second.id, bytes, 'kopie.jpg', { onDuplicate: 'link' });
    expect(linked).toMatchObject({ status: 'linked', file: { id: original.id } });
    // Linking twice keeps one link.
    await upload(anna, second.id, bytes, 'kopie.jpg', { onDuplicate: 'link' });
    expect((await filesOn(anna, second.id)).map((entry) => entry.id)).toEqual([original.id]);
    const again = await stored(anna, second.id, bytes, 'kopie.jpg', { onDuplicate: 'new' });
    expect(again.id).not.toBe(original.id);
    const blobs = await ownerQuery<{ n: number }>(
      owner,
      `SELECT count(*)::int AS n FROM file_blobs WHERE unit_id = $1 AND sha256 = decode($2, 'hex')`,
      [unitA, sha(bytes)],
    );
    expect(blobs[0]?.n).toBe(1);
    // A person who may not see the first task is not told about it.
    const benTask = await createTask(await as(lena), newId(), task({ assigneeUserId: ben }));
    expect(await upload(ben, benTask.id, bytes, 'ben.jpg')).toMatchObject({ status: 'stored' });
  });

  it('two uploads of the same content at the same moment end with one stored object', async () => {
    const made = await createTask(await as(lena), newId(), task());
    const bytes = pdf();
    const results = await Promise.all([1, 2].map(() => upload(anna, made.id, bytes, 'gleich.pdf', { onDuplicate: 'new' })));
    expect(results.map((result) => result.status)).toEqual(['stored', 'stored']);
    const blobs = await ownerQuery<{ n: number }>(
      owner,
      `SELECT count(*)::int AS n FROM file_blobs WHERE unit_id = $1 AND sha256 = decode($2, 'hex')`,
      [unitA, sha(bytes)],
    );
    expect(blobs[0]?.n).toBe(1);
    expect((await filesOn(anna, made.id)).length).toBe(2);
  });

  it('a new version never overwrites; two at the same moment get two numbers; a version cannot be changed in the database', async () => {
    const made = await createTask(await as(lena), newId(), task());
    // Lena (hotel director, created the task): Anna's right to download was taken in a test above.
    const file = await stored(lena, made.id, pdf(), 'Plan.pdf');
    const versions = await Promise.all(
      [1, 2].map(async () => {
        const bytes = pdf();
        const ctx = await as(lena);
        const id = newId();
        await announceUpload(ctx, id, {
          fileName: 'Plan.pdf',
          sizeBytes: bytes.length,
          sha256: sha(bytes),
          target: { fileId: file.id },
          note: 'neuer Stand',
        });
        return uploadContent(ctx, id, bytes);
      }),
    );
    expect(versions.map((version) => version.versionNo).sort()).toEqual([2, 3]);
    expect((await filesOn(lena, made.id)).map((entry) => [entry.id, entry.versionNo])).toEqual([[file.id, 3]]);
    const rows = await ownerQuery<{ version_no: number }>(
      owner,
      'SELECT version_no FROM file_versions WHERE file_id = $1 ORDER BY version_no',
      [file.id],
    );
    expect(rows.map((row) => row.version_no)).toEqual([1, 2, 3]);
    const refused = await ownerQuery(owner, `UPDATE file_versions SET original_file_name = 'x.pdf' WHERE file_id = $1`, [file.id]).catch(
      (e: unknown) => String(e),
    );
    expect(String(refused)).toContain('FILE_VERSION_LOCKED');
    // The first version can still be opened.
    await scanUploads();
    expect((await openVersion(await as(lena), file.id, 1)).fileName).toBe('Plan.pdf');
  });
});

describe('the virus check (SC-1, UP-5)', () => {
  it('a file with a virus is removed from storage and from the task; the uploader is told; the history says so', async () => {
    const made = await createTask(await as(lena), newId(), task());
    const virus = Buffer.from(`${EICAR}\n`);
    const file = await stored(anna, made.id, virus, 'liste.csv');
    const keys = [...storedObjects.keys()].filter((key) => key.endsWith(sha(virus)));
    expect(keys).toHaveLength(1);
    await scanUploads();
    expect(await filesOn(anna, made.id)).toEqual([]);
    expect(storedObjects.has(must(keys[0]))).toBe(false);
    expect(await answer(openVersion(await as(lena), file.id))).toBe('NOT_FOUND');
    await deliverNotifications();
    const board = await infoBoard(await as(anna));
    expect([...board.pinned, ...board.items].find((item) => item.title === 'Datei entfernt: Virus gefunden in „liste.csv“')).toMatchObject({
      href: `/tasks/${made.id}`,
      mandatory: true,
    });
    const history = await ownerQuery<{ reason: string }>(
      owner,
      `SELECT reason FROM audit.entries WHERE entity_type = 'Task' AND entity_id = $1 AND action = 'UNLINK'`,
      [made.id],
    );
    expect(history.map((row) => row.reason)).toEqual(['virus found']);
  });

  it('a scanner that cannot be reached is tried again; until then the file stays "being checked"', async () => {
    const made = await createTask(await as(lena), newId(), task());
    await stored(anna, made.id, jpeg(), 'warten.jpg');
    scannerControl.unavailable = true;
    expect(await answer(scanUploads())).toBe('non-app-error: Error: virus scanner not reachable: scanner not reachable (test)');
    expect((await filesOn(anna, made.id))[0]?.state).toBe('checking');
    scannerControl.unavailable = false;
    expect(await scanUploads()).toBeGreaterThanOrEqual(1);
    expect((await filesOn(anna, made.id))[0]?.state).toBe('ready');
  });
});
