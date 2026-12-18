// Rule X-20 (review 04, decision 7): a file comes onto a record through one function and leaves through
// one function. This test walks every place a file can sit (`FILE_PLACES`): an upload and "use the
// existing file" leave the record in the same state; a removal by a person and a removal because a virus
// was found leave it in the same state. A place without a row in the table below fails the first test,
// so a new place cannot leave itself out.
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  announceUpload,
  AppError,
  askToConfirm,
  buildAuthContext,
  changeProcessor,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createPersonnelDocument,
  createTask,
  createTemplate,
  disconnectDb,
  getChecklist,
  newId,
  processorDetail,
  recordFiles,
  removeFromRecord,
  saveProcessor,
  setUnitDepartment,
  uploadContent,
  writeComment,
  type AnnounceInput,
} from '../src';
import { FILE_PLACES } from '../src/platform/files/places';
import { EICAR } from '../src/platform/files/scanner';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery, scanUploads } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const tag = Date.now().toString(36).slice(-5);
let seed = 0;
const next = () => (seed += 1);

/** Content of a kind, clean or carrying the scanner's test signature. */
const pdf = (virus = false) => Buffer.from(`%PDF-1.7\n% ${tag} ${next()} ${virus ? EICAR : ''}\n%%EOF\n`);
const png = async (virus = false) => {
  const n = next();
  const picture = await sharp({ create: { width: 64 + (n % 40), height: 48, channels: 3, background: { r: n % 255, g: 90, b: 140 } } })
    .png()
    .toBuffer();
  return virus ? Buffer.concat([picture, Buffer.from(EICAR)]) : picture;
};

let unit: string;
let admin: string;
let director: string;
let anna: string;
let checklistTemplate: string;
/** Step 3, part 2: a department of the hotel and a function, for the people whose files get documents. */
let unitDepartment: string;
let functionId: string;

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
  if (announced.status !== 'ready') throw new Error(`announce: ${announced.status}`);
  return uploadContent(ctx, id, bytes);
}

const newTask = async () =>
  (await createTask(await as(director), newId(), { unitId: unit, title: `Probe ${next()}`, assigneeUserId: anna, dueOn: dayFromToday(2) }))
    .id;

interface Fixture {
  /** A fresh record of this place, and who adds and removes its files. */
  record: () => Promise<{ id: string; by: string }>;
  content: (virus?: boolean) => Buffer | Promise<Buffer>;
  fileName: string;
  /** What the place's own step leaves behind on the record (a logo set, a processor's state), or nothing. */
  step: (recordId: string) => Promise<unknown>;
}

const fixtures: Record<string, Fixture> = {
  // Step 6 part 3: a time correction waiting for a decision (a missing day, as the person asked it); the director
  // decides it, so adds and removes its files.
  'CorrectionRequest/attachment': {
    record: async () => {
      const employee = await createEmployee(await as(director), newId(), {
        employeeNumber: `FK-${tag}-${next()}`,
        firstName: 'Klara',
        lastName: `Korrektur ${next()}`,
        email: `klara-${newId()}@example.test`,
        phone: '+49 331 555 0103',
        entryDate: dayFromToday(-30),
        unitId: unit,
        unitDepartmentId: unitDepartment,
        functionValueId: functionId,
      });
      const id = newId();
      await system((tx) =>
        tx.correctionRequest.create({
          data: {
            id,
            unitId: unit,
            number: `FP-COR-2099-${tag}${next()}`,
            employeeId: employee.id,
            workDate: new Date(`${dayFromToday(-2)}T00:00:00Z`),
            unitDepartmentId: unitDepartment,
            origin: 'EMPLOYEE',
            target: 'MISSING_RECORD',
            requestedValue: { startAt: '2026-01-01T08:00:00Z', endAt: '2026-01-01T16:00:00Z', pauses: [] },
            reason: 'Vergessen',
            requestedById: anna,
          },
        }),
      );
      return { id, by: director };
    },
    content: (virus) => pdf(virus),
    fileName: 'beleg.pdf',
    step: async () => null,
  },
  'PersonnelDocument/file': {
    record: async () => {
      const employee = await createEmployee(await as(director), newId(), {
        employeeNumber: `FP-${tag}-${next()}`,
        firstName: 'Fritz',
        lastName: `Akte ${next()}`,
        email: `fritz-${newId()}@example.test`,
        phone: '+49 331 555 0102',
        entryDate: dayFromToday(-30),
        unitId: unit,
        unitDepartmentId: unitDepartment,
        functionValueId: functionId,
      });
      const type = await system((tx) =>
        tx.masterValue.findFirstOrThrow({ where: { listKey: 'document-type', code: 'arbeitsvertrag' }, select: { id: true } }),
      );
      const id = newId();
      await createPersonnelDocument(await as(director), employee.id, id, { documentTypeId: type.id, visibility: 'EMPLOYEE_VISIBLE' });
      return { id, by: director };
    },
    content: (virus) => pdf(virus),
    fileName: 'vertrag.pdf',
    // The document holds its file; the file leaving it removes the document (the history keeps it).
    step: async (id) => {
      const row = await system((tx) => tx.personnelDocument.findUnique({ where: { id }, select: { fileId: true, removedAt: true } }));
      return { file: row?.fileId !== null, removed: row?.removedAt !== null };
    },
  },
  'Task/attachment': {
    record: async () => ({ id: await newTask(), by: anna }),
    content: (virus) => pdf(virus),
    fileName: 'nachweis.pdf',
    step: async () => null,
  },
  'ChecklistItem/photo': {
    record: async () => {
      const task = await createTask(await as(director), newId(), {
        unitId: unit,
        title: `Liste ${next()}`,
        assigneeUserId: anna,
        dueOn: dayFromToday(2),
        templateId: checklistTemplate,
      });
      const run = await getChecklist(await as(anna), task.id);
      return { id: run.items[0]?.id ?? '', by: anna };
    },
    content: (virus) => png(virus),
    fileName: 'regal.png',
    step: async () => null,
  },
  'Comment/attachment': {
    record: async () => {
      const id = newId();
      await writeComment(await as(anna), id, { record: { type: 'Task', id: await newTask() }, body: 'Mit Anhang' });
      return { id, by: anna };
    },
    content: (virus) => pdf(virus),
    fileName: 'anhang.pdf',
    step: async () => null,
  },
  'Unit/logo': {
    record: async () => ({ id: await newHotel(), by: admin }),
    content: (virus) => png(virus),
    fileName: 'logo.png',
    step: async (unitId) =>
      Boolean((await system((tx) => tx.unitBranding.findFirst({ where: { unitId }, select: { logoFileId: true } })))?.logoFileId),
  },
  'Unit/logo-dark': {
    record: async () => ({ id: await newHotel(), by: admin }),
    content: (virus) => png(virus),
    fileName: 'logo-dunkel.png',
    step: async (unitId) =>
      Boolean((await system((tx) => tx.unitBranding.findFirst({ where: { unitId }, select: { logoDarkFileId: true } })))?.logoDarkFileId),
  },
  'Processor/agreement': {
    record: async () => {
      const id = newId();
      await saveProcessor(await as(admin), id, {
        name: `Dienst ${tag} ${next()}`,
        kind: 'other',
        purpose: 'Probe',
        dataCategories: 'Namen',
      });
      return { id, by: admin };
    },
    content: (virus) => pdf(virus),
    fileName: 'vertrag.pdf',
    step: async (id) => (await processorDetail(await as(admin), id)).documents,
  },
  'Processor/privacy': {
    record: async () => {
      const id = newId();
      await saveProcessor(await as(admin), id, {
        name: `Dienst ${tag} ${next()}`,
        kind: 'other',
        purpose: 'Probe',
        dataCategories: 'Namen',
      });
      return { id, by: admin };
    },
    content: (virus) => pdf(virus),
    fileName: 'datenschutz.pdf',
    step: async (id) => (await processorDetail(await as(admin), id)).documents,
  },
};

/** Three letters no hotel has yet: a code is unique for ever, also across test files and earlier runs. */
async function freeCode(): Promise<string> {
  const taken = new Set((await ownerQuery<{ code: string }>(pool, 'SELECT code FROM units')).map((row) => row.code));
  // "N" starts no other test's hotel code.
  for (let n = 0; n < 26 * 26; n += 1) {
    const code = `N${String.fromCharCode(65 + Math.floor(n / 26))}${String.fromCharCode(65 + (n % 26))}`;
    if (!taken.has(code)) return code;
  }
  throw new Error('no free hotel code left: reset the test database (pnpm check does)');
}

/** A new hotel; what a person may reach is remembered for a moment, so that memory is dropped. */
async function newHotel(): Promise<string> {
  const id = await createUnit(await freeCode());
  clearGrantCache();
  return id;
}

/** The state of a record's files as its screens and its history see it. */
async function observe(key: string, recordType: string, purpose: string, record: { id: string; by: string }) {
  const files = (await recordFiles(await as(record.by), recordType, record.id, purpose)).files;
  const history = await ownerQuery<{ action: string; module: string; reason: string | null }>(
    pool,
    `SELECT action, module, reason FROM audit.entries WHERE entity_type = $1 AND entity_id = $2 AND action IN ('LINK', 'UNLINK') ORDER BY occurred_at, id`,
    [recordType, record.id],
  );
  return {
    files: files.length,
    step: await (fixtures[key] as Fixture).step(record.id),
    linked: history.filter((row) => row.action === 'LINK').map((row) => row.module),
    unlinked: history.filter((row) => row.action === 'UNLINK').map((row) => row.module),
  };
}

beforeAll(async () => {
  unit = await createUnit(await freeCode());
  if (!(await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }))))
    await createUnit(await freeCode(), 'CENTRAL');
  admin = await createUser();
  await assignRole(admin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unit);
  anna = await createUser();
  await assignRole(anna, 'EMP', unit);
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  const department = await createDepartment(await as(admin), newId(), { code: `F${tag}`.toUpperCase().slice(0, 10), name: `Akte ${tag}` });
  unitDepartment = (await setUnitDepartment(await as(director), unit, department.id, true)).inUnit?.unitDepartmentId as string;
  // Step 6 part 3: the time module, for the corrections' files.
  await moduleLive(unit, ['time'], admin);
  checklistTemplate = newId();
  await createTemplate(await as(admin), checklistTemplate, {
    kind: 'CHECKLIST',
    name: `Regalprüfung ${tag}`,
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
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await pool.end();
  await disconnectDb();
});

describe('X-20: one way in and one way out for a file', () => {
  it('every place a file can sit is in this test', () => {
    expect(FILE_PLACES.map((place) => `${place.recordType}/${place.purpose}`).sort()).toEqual(Object.keys(fixtures).sort());
  });

  for (const place of FILE_PLACES) {
    const key = `${place.recordType}/${place.purpose}`;
    const fixture = fixtures[key];
    if (!fixture) continue;

    it(`${key}: removed by a person and removed for a virus leave the record in the same state`, async () => {
      // By a person.
      const first = await fixture.record();
      const tile = await put(
        first.by,
        { recordType: place.recordType, recordId: first.id, purpose: place.purpose },
        await fixture.content(),
        fixture.fileName,
      );
      await scanUploads();
      const uploaded = await observe(key, place.recordType, place.purpose, first);
      expect(uploaded).toMatchObject({ files: 1, linked: ['platform'], unlinked: [] });
      await removeFromRecord(await as(first.by), tile.id, tile.linkId);
      const byPerson = await observe(key, place.recordType, place.purpose, first);
      expect(byPerson).toMatchObject({ files: 0, unlinked: [place.module] });
      expect(byPerson.step).not.toEqual(uploaded.step === null ? 'never' : uploaded.step);

      // Because a virus was found.
      const second = await fixture.record();
      await put(
        second.by,
        { recordType: place.recordType, recordId: second.id, purpose: place.purpose },
        await fixture.content(true),
        fixture.fileName,
      );
      await scanUploads();
      const byVirus = await observe(key, place.recordType, place.purpose, second);
      expect(byVirus).toEqual(byPerson);
    });

    if (place.many) {
      it(`${key}: "use the existing file" leaves the record as an upload does`, async () => {
        const source = await fixture.record();
        const bytes = await fixture.content();
        await put(source.by, { recordType: place.recordType, recordId: source.id, purpose: place.purpose }, bytes, fixture.fileName);
        const viaUpload = await observe(key, place.recordType, place.purpose, source);

        const target = await fixture.record();
        const announced = await announceUpload(await as(target.by), newId(), {
          fileName: fixture.fileName,
          sizeBytes: bytes.length,
          sha256: sha(bytes),
          target: { recordType: place.recordType, recordId: target.id, purpose: place.purpose },
          onDuplicate: 'link',
        });
        expect(announced.status).toBe('linked');
        expect(await observe(key, place.recordType, place.purpose, target)).toEqual(viaUpload);
      });
    } else {
      it(`${key}: a place with one file is never offered another record's file`, async () => {
        const source = await fixture.record();
        const bytes = await fixture.content();
        const original = await put(
          source.by,
          { recordType: place.recordType, recordId: source.id, purpose: place.purpose },
          bytes,
          fixture.fileName,
        );
        const target = await fixture.record();
        const ctx = await as(target.by);
        const id = newId();
        const announced = await announceUpload(ctx, id, {
          fileName: fixture.fileName,
          sizeBytes: bytes.length,
          sha256: sha(bytes),
          target: { recordType: place.recordType, recordId: target.id, purpose: place.purpose },
          onDuplicate: 'link',
        });
        expect(announced.status).toBe('ready');
        const copy = await uploadContent(ctx, id, bytes);
        expect(copy.id).not.toBe(original.id);
        expect((await observe(key, place.recordType, place.purpose, target)).step).toEqual(
          (await observe(key, place.recordType, place.purpose, source)).step,
        );
      });
    }
  }

  it('the same picture as light and as dark logo: both are set, each its own file (F-12)', async () => {
    const hotel = await newHotel();
    const picture = await png();
    const light = await put(admin, { recordType: 'Unit', recordId: hotel, purpose: 'logo' }, picture, 'logo.png');
    const ctx = await as(admin);
    const id = newId();
    const announced = await announceUpload(ctx, id, {
      fileName: 'logo.png',
      sizeBytes: picture.length,
      sha256: sha(picture),
      target: { recordType: 'Unit', recordId: hotel, purpose: 'logo-dark' },
    });
    expect(announced.status).toBe('ready');
    const dark = await uploadContent(ctx, id, picture);
    const branding = await system((tx) =>
      tx.unitBranding.findFirstOrThrow({ where: { unitId: hotel }, select: { logoFileId: true, logoDarkFileId: true } }),
    );
    expect(branding).toEqual({ logoFileId: light.id, logoDarkFileId: dark.id });
    expect(dark.id).not.toBe(light.id);
  });

  it('"use the existing file" checks the content, not the name that was announced', async () => {
    const taskId = await newTask();
    const document = pdf();
    await put(anna, { recordType: 'Task', recordId: taskId }, document, 'liste.pdf');
    const item = await (fixtures['ChecklistItem/photo'] as Fixture).record();
    const announced = announceUpload(await as(anna), newId(), {
      fileName: 'foto.png',
      sizeBytes: document.length,
      sha256: sha(document),
      target: { recordType: 'ChecklistItem', recordId: item.id, purpose: 'photo' },
      onDuplicate: 'link',
    });
    expect(await answer(announced)).toBe('FILE_TYPE_NOT_ALLOWED');
  });

  it('the limit of files on a comment holds when two arrive at the same moment (F-21)', async () => {
    for (let round = 0; round < 4; round += 1) {
      const comment = await (fixtures['Comment/attachment'] as Fixture).record();
      const target = { recordType: 'Comment', recordId: comment.id };
      for (let n = 0; n < 4; n += 1) await put(anna, target, pdf(), `anhang-${n}.pdf`);
      const answers = await Promise.all([answer(put(anna, target, pdf(), 'fünf.pdf')), answer(put(anna, target, pdf(), 'sechs.pdf'))]);
      expect(answers.sort()).toEqual(['INVALID_STATE', 'ok']);
      expect((await recordFiles(await as(anna), 'Comment', comment.id)).files).toHaveLength(5);
    }
  });

  it('two "use the existing file" at the same moment link the file once and neither fails (F-18)', async () => {
    for (let round = 0; round < 6; round += 1) {
      const bytes = pdf();
      await put(anna, { recordType: 'Task', recordId: await newTask() }, bytes, 'plan.pdf');
      const taskId = await newTask();
      const link = async () =>
        announceUpload(await as(anna), newId(), {
          fileName: 'plan.pdf',
          sizeBytes: bytes.length,
          sha256: sha(bytes),
          target: { recordType: 'Task', recordId: taskId },
          onDuplicate: 'link',
        });
      expect(await Promise.all([answer(link()), answer(link())])).toEqual(['ok', 'ok']);
      expect((await recordFiles(await as(anna), 'Task', taskId)).files).toHaveLength(1);
    }
  });

  it('a virus in a new version: only that version goes, the document stays and the processor stays documented (FL-13, PR-2)', async () => {
    const id = newId();
    await saveProcessor(await as(admin), id, { name: `Dienst ${tag} ${next()}`, kind: 'other', purpose: 'Probe', dataCategories: 'Namen' });
    const agreement = await put(admin, { recordType: 'Processor', recordId: id, purpose: 'agreement' }, pdf(), 'vertrag.pdf');
    await put(admin, { recordType: 'Processor', recordId: id, purpose: 'privacy' }, pdf(), 'datenschutz.pdf');
    let detail = await processorDetail(await as(admin), id);
    // PR-2: a document counts once its virus check is done.
    expect(detail.documents).toEqual({ agreement: false, privacy: false });
    await scanUploads();
    detail = await changeProcessor(await as(admin), id, {
      version: (await processorDetail(await as(admin), id)).version,
      agreementSignedOn: '2026-11-12',
    });
    expect(detail).toMatchObject({ state: 'DOCUMENTED', documents: { agreement: true, privacy: true } });

    // This year's agreement carries a virus: the file returns to last year's version.
    await put(admin, { recordType: 'Processor', recordId: id, purpose: 'agreement' }, pdf(true), 'vertrag-2027.pdf');
    await scanUploads();
    detail = await processorDetail(await as(admin), id);
    expect(detail).toMatchObject({ state: 'DOCUMENTED', documents: { agreement: true, privacy: true } });
    const files = (await recordFiles(await as(admin), 'Processor', id, 'agreement')).files;
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ id: agreement.id, versionNo: 1 });
    const told = await ownerQuery<{ data: { params: { kept: string }; recordType: string } }>(
      pool,
      `SELECT data FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'event' = 'files.upload.infected' AND data->'params'->>'name' = 'vertrag-2027.pdf'`,
    );
    expect(told.map((row) => [row.data.recordType, row.data.params.kept]).sort()).toEqual([
      ['Processor', 'yes'],
      ['User', 'yes'],
    ]);

    // The only version of the privacy information carries one: the document is gone and so is "documented".
    const other = newId();
    await saveProcessor(await as(admin), other, {
      name: `Dienst ${tag} ${next()}`,
      kind: 'other',
      purpose: 'Probe',
      dataCategories: 'Namen',
    });
    await put(admin, { recordType: 'Processor', recordId: other, purpose: 'agreement' }, pdf(), 'vertrag.pdf');
    await put(admin, { recordType: 'Processor', recordId: other, purpose: 'privacy' }, pdf(true), 'datenschutz.pdf');
    await scanUploads();
    expect(await processorDetail(await as(admin), other)).toMatchObject({
      state: 'DOCUMENTATION_MISSING',
      documents: { agreement: true, privacy: false },
    });
  });

  it('a file removed for a virus closes its open "read and understood" requests, as a removal does (F-09)', async () => {
    const taskId = await newTask();
    const reader = await createUser();
    await assignRole(reader, 'EMP', unit);
    await createTask(await as(director), newId(), {
      unitId: unit,
      title: 'Damit der Leser die Aufgabe sieht',
      assigneeUserId: reader,
      dueOn: dayFromToday(2),
    });
    const clean = await put(director, { recordType: 'Task', recordId: taskId }, pdf(), 'hinweis.pdf');
    await scanUploads();
    await askToConfirm(await as(director), clean.id, { userIds: [anna] } as never);
    const open = () =>
      ownerQuery<{ status: string }>(pool, `SELECT status FROM acknowledgments WHERE entity_type = 'File' AND entity_id = $1`, [clean.id]);
    expect((await open()).map((row) => row.status)).toEqual(['PENDING']);
    // A new version asks again (AK-5); it carries a virus and is taken out: nobody confirms a version that
    // is gone, and the file is still on the task with its first version.
    await put(director, { fileId: clean.id }, pdf(true), 'hinweis-neu.pdf');
    expect((await open()).map((row) => row.status).sort()).toEqual(['CANCELLED', 'PENDING']);
    await scanUploads();
    expect((await open()).map((row) => row.status)).toEqual(['CANCELLED', 'CANCELLED']);
    expect((await recordFiles(await as(director), 'Task', taskId)).files).toMatchObject([{ id: clean.id, versionNo: 1 }]);

    // A file whose only version is infected leaves the task, and its request is closed.
    const second = await newTask();
    const bad = await put(director, { recordType: 'Task', recordId: second }, pdf(true), 'verseucht.pdf');
    await askToConfirm(await as(director), bad.id, { userIds: [anna] } as never);
    await scanUploads();
    const after = await ownerQuery<{ status: string }>(
      pool,
      `SELECT status FROM acknowledgments WHERE entity_type = 'File' AND entity_id = $1`,
      [bad.id],
    );
    expect(after.map((row) => row.status)).toEqual(['CANCELLED']);
    expect((await recordFiles(await as(director), 'Task', second)).files).toHaveLength(0);
  });
});
