// Slice 2c part 3: document types (DT-1), validity dates and their reminders (VD-1, VD-2), and the logos
// of a hotel (LG-1, LG-2).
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
  documentTypeRules,
  fileDetail,
  fireDueReminders,
  infoBoard,
  newId,
  openVersion,
  recordFiles,
  removeFromRecord,
  setDocumentTypeRules,
  unitLogo,
  updateFile,
  uploadContent,
  type AnnounceInput,
  type CreateTaskInput,
} from '../src';
import { berlinDate, berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { deliverNotifications, ownerPool, ownerQuery, processUploads, scanUploads } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday } from './helpers';

let unit: string;
let other: string;
let admin: string;
let lena: string;
let anna: string;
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
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const pdf = (seed = newId()) => Buffer.from(`%PDF-1.7\n% ${seed}\n%%EOF\n`);
const png = (seed: number) =>
  sharp({ create: { width: 300, height: 120, channels: 3, background: { r: seed % 255, g: 90, b: 140 } } })
    .png()
    .toBuffer();
const task = (overrides: Partial<CreateTaskInput> = {}): CreateTaskInput => ({
  unitId: unit,
  title: `Gesundheitszeugnis ${newId().slice(-6)}`,
  description: null,
  assigneeUserId: anna,
  dueOn: dayFromToday(3),
  ...overrides,
});

async function put(userId: string, target: AnnounceInput['target'], bytes: Buffer, fileName: string, extra: Partial<AnnounceInput> = {}) {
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
  if (announced.status !== 'ready') throw new Error(announced.status);
  return uploadContent(ctx, id, bytes);
}
const typeId = async (codeName: string) => {
  const rows = await ownerQuery<{ id: string }>(
    owner,
    `SELECT id FROM master_values WHERE list_key = 'document-type' AND code = $1 AND unit_id IS NULL`,
    [codeName],
  );
  return must(rows[0]).id;
};
const remindersOf = (fileId: string) =>
  ownerQuery<{ purpose: string; fire_at: Date; state: string; recipient_user_id: string }>(
    owner,
    `SELECT purpose, fire_at, state, recipient_user_id FROM reminders WHERE entity_type = 'File' AND entity_id = $1 ORDER BY generation, position`,
    [fileId],
  );

beforeAll(async () => {
  unit = await createUnit('XFR');
  other = await createUnit('XFS');
  admin = await createUser();
  await assignRole(admin, 'SA');
  lena = await createUser();
  await assignRole(lena, 'LA', unit);
  anna = await createUser();
  await assignRole(anna, 'EMP', unit);
  dirk = await createUser();
  await assignRole(dirk, 'EMP', other);
  await deliverNotifications();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  // The starter type "proof" back to no validity date.
  const proof = await typeId('proof');
  const rules = await documentTypeRules(await as(admin), proof);
  if (rules.validity !== 'NONE') await setDocumentTypeRules(await as(admin), proof, { validity: 'NONE', version: rules.version });
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('document types (DT-1)', () => {
  it('the list starts with six types; the upload dialog gets them with the one to start with', async () => {
    const made = await createTask(await as(lena), newId(), task());
    const { limits } = await recordFiles(await as(anna), 'Task', made.id);
    expect(limits.documentTypes.map((type) => type.code)).toEqual(
      expect.arrayContaining(['photo', 'document', 'proof', 'protocol', 'logo', 'other']),
    );
    expect(limits.defaultType).toEqual({ image: await typeId('photo'), other: await typeId('document') });
  });

  it('a type that needs a validity date refuses a file without one; a type without refuses a date; only who keeps the list changes the rule', async () => {
    const proof = await typeId('proof');
    expect(await answer(setDocumentTypeRules(await as(lena), proof, { validity: 'REQUIRED', version: 0 }))).toBe('PERMISSION_DENIED');
    const before = await documentTypeRules(await as(admin), proof);
    const set = await setDocumentTypeRules(await as(admin), proof, { validity: 'REQUIRED', version: before.version });
    expect(set.validity).toBe('REQUIRED');
    expect(await answer(setDocumentTypeRules(await as(admin), proof, { validity: 'NONE', version: before.version }))).toBe(
      'VERSION_CONFLICT',
    );
    const made = await createTask(await as(lena), newId(), task());
    const target = { recordType: 'Task', recordId: made.id };
    const missing = await announceUpload(await as(anna), newId(), {
      fileName: 'Zeugnis.pdf',
      sizeBytes: 10,
      sha256: sha(pdf()),
      target,
      documentTypeId: proof,
    }).catch((error: unknown) => error);
    expect(missing).toMatchObject({ code: 'VALIDATION_ERROR', details: [{ field: 'validUntil', code: 'required' }] });
    const photo = await typeId('photo');
    expect(
      await answer(
        announceUpload(await as(anna), newId(), {
          fileName: 'a.pdf',
          sizeBytes: 10,
          sha256: sha(pdf()),
          target,
          documentTypeId: photo,
          validUntil: dayFromToday(5),
        }),
      ),
    ).toBe('VALIDATION_ERROR');
    // A value of another list is not a document type.
    expect(
      await answer(
        announceUpload(await as(anna), newId(), { fileName: 'a.pdf', sizeBytes: 10, sha256: sha(pdf()), target, documentTypeId: newId() }),
      ),
    ).toBe('VALIDATION_ERROR');
    const file = await put(anna, target, pdf(), 'Zeugnis.pdf', { documentTypeId: proof, validUntil: dayFromToday(30) });
    const detail = await fileDetail(await as(anna), file.id);
    expect(detail).toMatchObject({
      documentType: { id: proof, label: 'Nachweis', validity: 'REQUIRED' },
      validUntil: dayFromToday(30),
      expired: false,
    });
  });
});

describe('validity dates and their reminders (VD-1, VD-2)', () => {
  it('reminds the uploader 7 days, 1 day before and on the day at 08:00, and the day after; a new date plans again; removing ends them', async () => {
    const proof = await typeId('proof');
    const rules = await documentTypeRules(await as(admin), proof);
    if (rules.validity !== 'REQUIRED') await setDocumentTypeRules(await as(admin), proof, { validity: 'REQUIRED', version: rules.version });
    const made = await createTask(await as(lena), newId(), task());
    const day = dayFromToday(20);
    const file = await put(anna, { recordType: 'Task', recordId: made.id }, pdf(), 'Schulung.pdf', {
      documentTypeId: proof,
      validUntil: day,
    });
    const minus = (days: number) => new Date(Date.parse(`${day}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
    const plus = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    expect((await remindersOf(file.id)).map((row) => [row.purpose, row.fire_at.toISOString(), row.state, row.recipient_user_id])).toEqual([
      ['expiring', berlinDayTime(minus(7), '08:00').toISOString(), 'SCHEDULED', anna],
      ['expiring', berlinDayTime(minus(1), '08:00').toISOString(), 'SCHEDULED', anna],
      ['expiring', berlinDayTime(day, '08:00').toISOString(), 'SCHEDULED', anna],
      ['expired', berlinDayTime(plus, '08:00').toISOString(), 'SCHEDULED', anna],
    ]);
    // The first fires: the uploader is told on the Info Board, with the task as the link.
    // F-41 (review 05): only this file's reminders, not every one the shared test database has.
    await fireDueReminders({ now: berlinDayTime(minus(7), '08:00'), only: { entityType: 'File', entityId: file.id } });
    await deliverNotifications();
    const board = await infoBoard(await as(anna));
    expect([...board.pinned, ...board.items].find((item) => item.title === 'Läuft bald ab: Schulung.pdf')).toMatchObject({
      href: `/tasks/${made.id}`,
      line: `Gültig bis ${day.split('-').reverse().join('.')}. Lade eine neue Version hoch.`,
    });
    // A new date: the old ones are superseded.
    const detail = await fileDetail(await as(anna), file.id);
    await updateFile(await as(anna), file.id, { version: detail.version, validUntil: dayFromToday(40) });
    const rows = await remindersOf(file.id);
    expect(rows.filter((row) => row.state === 'SUPERSEDED').length).toBe(3);
    expect(rows.filter((row) => row.state === 'SCHEDULED').length).toBe(4);
    // A new version asks for its own date when the type needs one.
    expect(
      await answer(
        announceUpload(await as(anna), newId(), {
          fileName: 'Schulung 2.pdf',
          sizeBytes: 10,
          sha256: sha(pdf()),
          target: { fileId: file.id },
        }),
      ),
    ).toBe('VALIDATION_ERROR');
    // Off its only record: the reminders stop.
    await removeFromRecord(await as(anna), file.id, file.linkId);
    expect((await remindersOf(file.id)).filter((row) => row.state === 'SCHEDULED')).toEqual([]);
  });

  it('a file is "expired" from the day after its date', async () => {
    const proof = await typeId('proof');
    const made = await createTask(await as(lena), newId(), task());
    const file = await put(anna, { recordType: 'Task', recordId: made.id }, pdf(), 'Alt.pdf', {
      documentTypeId: proof,
      validUntil: dayFromToday(-1),
    });
    expect((await fileDetail(await as(anna), file.id)).expired).toBe(true);
    const today = await put(anna, { recordType: 'Task', recordId: made.id }, pdf(), 'Heute.pdf', {
      documentTypeId: proof,
      validUntil: berlinDate(new Date()),
    });
    expect((await fileDetail(await as(anna), today.id)).expired).toBe(false);
  });
});

describe('the logos of a hotel (LG-1, LG-2)', () => {
  it('only who manages hotels adds a logo; a second one is a new version; everyone of the hotel sees the picture, nobody else', async () => {
    const logoType = await typeId('logo');
    const target = { recordType: 'Unit', recordId: unit, purpose: 'logo' };
    expect(await answer(put(lena, target, await png(1), 'logo.png'))).toBe('PERMISSION_DENIED');
    expect((await recordFiles(await as(lena), 'Unit', unit, 'logo')).may.add).toBe(false);
    const first = await put(admin, target, await png(2), 'logo.png', { documentTypeId: logoType });
    const branding = await ownerQuery<{ logo_file_id: string | null }>(
      owner,
      'SELECT logo_file_id FROM unit_brandings WHERE unit_id = $1',
      [unit],
    );
    expect(branding[0]?.logo_file_id).toBe(first.id);
    const second = await put(admin, target, await png(3), 'logo-2027.png');
    expect(second).toMatchObject({ id: first.id, versionNo: 2 });
    await scanUploads();
    await processUploads();
    const picture = await unitLogo(await as(anna), unit, 'light');
    expect(picture.subarray(8, 12).toString('latin1')).toBe('WEBP');
    expect(await answer(unitLogo(await as(dirk), unit, 'light'))).toBe('NOT_FOUND');
    expect(await answer(unitLogo(await as(anna), unit, 'dark'))).toBe('NOT_FOUND');
    // Removing it brings back the group's logo.
    await removeFromRecord(await as(admin), first.id, first.linkId);
    const after = await ownerQuery<{ logo_file_id: string | null }>(owner, 'SELECT logo_file_id FROM unit_brandings WHERE unit_id = $1', [
      unit,
    ]);
    expect(after[0]?.logo_file_id).toBeNull();
  });

  it('an SVG logo is shown and downloaded only as a picture made from it', async () => {
    const svg = Buffer.from(
      `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><rect width="200" height="80" fill="#7E4B79"/><!-- ${newId()} --></svg>`,
    );
    const file = await put(admin, { recordType: 'Unit', recordId: unit, purpose: 'logo-dark' }, svg, 'logo-dunkel.svg');
    // An SVG is refused on a task.
    const made = await createTask(await as(lena), newId(), task());
    expect(await answer(put(anna, { recordType: 'Task', recordId: made.id }, svg, 'zeichnung.svg'))).toBe('FILE_TYPE_NOT_ALLOWED');
    await scanUploads();
    await processUploads();
    expect((await unitLogo(await as(anna), unit, 'dark')).subarray(8, 12).toString('latin1')).toBe('WEBP');
    const download = await openVersion(await as(admin), file.id);
    expect(download).toMatchObject({ mime: 'image/webp', fileName: 'logo-dunkel.webp' });
  });
});
