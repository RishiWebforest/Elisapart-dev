// Review 05, probes of part D (docs/reviews/2026-12-01-review-05-review-04-fixes-and-build-steps-3-4.md, appendix):
// each probe states the correct behaviour and is marked as an expected failure until its fix (decision 12).
// Review 05, temporary probes D1 to D8 (not product tests): the personnel file and the file service. Each
// asserts the CORRECT behaviour, so it fails when the suspected defect exists. Each prints one observation
// line and checks a control first ("control ..."), so a failed set-up is not mistaken for the defect.
import { createHash } from 'node:crypto';
import { strFromU8, unzipSync } from 'fflate';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  acknowledgmentFor,
  announceUpload,
  askToConfirm,
  buildAuthContext,
  changeProcessor,
  clearGrantCache,
  confirmAcknowledgment,
  createDepartment,
  createEmployee,
  createMasterValue,
  createOwnDocument,
  createPersonnelDocument,
  createTask,
  disconnectDb,
  exportContent,
  fileDetail,
  myDocuments,
  myOpenActions,
  newId,
  personnelDocument,
  personnelFile,
  processorDetail,
  recordAccess,
  removeFromRecord,
  requestPersonExport,
  runRetentionScan,
  saveProcessor,
  scanBlob,
  setDocumentTypeRules,
  setUnitDepartment,
  updateFile,
  updatePersonnelDocument,
  uploadContent,
  type AnnounceInput,
  type CreateEmployeeInput,
} from '../src';
import { berlinDate } from '../src/platform/dates';
import { FILE_REMINDERS } from '../src/platform/files/file-reminders';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery, runExports, scanUploads } from '../src/testing';
import { assignRole, atTheSameMoment, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

// The runner hides console output of tests that pass; the observation of a probe that passes must show too.
const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => {
  if (error instanceof AppError) return error.code;
  const e = error as { name?: string; code?: string; message?: string };
  const db = e.message?.match(/Code: `(\w+)`. Message: `([^`]*)`/);
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : (e.message ?? String(error)).slice(0, 200)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const pdf = (seed: string) => Buffer.from(`%PDF-1.7\n% ${seed} ${newId()}\n%%EOF\n`);
const png = (seed: number) =>
  sharp({ create: { width: 300, height: 120, channels: 3, background: { r: seed % 255, g: (seed * 7) % 255, b: 91 } } })
    .png()
    .toBuffer();
const tag = Date.now().toString(36).slice(-5);
const today = () => berlinDate(new Date());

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
  if (announced.status !== 'ready') throw new Error(`setup: upload ${fileName} answered ${announced.status}`);
  return uploadContent(ctx, id, bytes);
}

let unitA: string; // ZUA: home hotel of the probes' people
let unitL: string; // ZUB: the hotel whose logo place the race probe uses
let depA: string;
let functionId: string;
let superAdmin: string;
let directorA: string; // LA in A, no extra rights
const types: Record<string, string> = {};
let photoType: string;
let counter = 0;
const sa = () => as(superAdmin);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `ZU5-${tag}-${(counter += 1)}`,
  firstName: 'Probe',
  lastName: `Akte ${counter}`,
  email: `zu5-${newId()}@example.test`,
  phone: '+49 331 555 9100',
  entryDate: dayFromToday(-100),
  unitId: unitA,
  unitDepartmentId: depA,
  functionValueId: functionId,
  ...overrides,
});
async function link(userId: string, employeeId: string) {
  await system((tx) => tx.user.update({ where: { id: userId }, data: { employeeId } }));
  clearGrantCache();
}
/** An employee of hotel A with an account (EMP in A) linked to the record. */
async function personWithAccount() {
  const made = await createEmployee(await sa(), newId(), person());
  const userId = await createUser();
  await assignRole(userId, 'EMP', unitA);
  await link(userId, made.id);
  return { employeeId: made.id, userId };
}
async function uploadInto(userId: string, documentId: string, bytes: Buffer, fileName: string, extra: Partial<AnnounceInput> = {}) {
  const row = await system((tx) => tx.personnelDocument.findUniqueOrThrow({ where: { id: documentId }, select: { documentTypeId: true } }));
  return put(userId, { recordType: 'PersonnelDocument', recordId: documentId, purpose: 'file' }, bytes, fileName, {
    documentTypeId: row.documentTypeId,
    ...extra,
  });
}
async function documentFor(userId: string, employeeId: string, typeId: string, visibility: 'INTERNAL' | 'EMPLOYEE_VISIBLE', name: string) {
  const id = newId();
  await createPersonnelDocument(await as(userId), employeeId, id, { documentTypeId: typeId, visibility });
  const file = await uploadInto(userId, id, pdf(name), `${name}.pdf`);
  return { id, fileId: file.id, linkId: file.linkId };
}
const docRow = (id: string) =>
  system((tx) =>
    tx.personnelDocument.findUniqueOrThrow({
      where: { id },
      select: { version: true, documentTypeId: true, fileId: true, officialAt: true },
    }),
  );
const fileRow = async (fileId: string) =>
  (
    await ownerQuery<{ version: number; document_type_id: string | null; retention_category_key: string | null; title: string }>(
      pool,
      `SELECT version, document_type_id, retention_category_key, title FROM files WHERE id = $1`,
      [fileId],
    )
  )[0];

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('ZUA');
  unitL = await createUnit('ZUB');
  const central = await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }));
  if (!central) await createUnit('ZUZ', 'CENTRAL');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  clearGrantCache();
  const made = await createDepartment(await sa(), newId(), { code: `U${tag}`.toUpperCase().slice(0, 10), name: `Abteilung U ${tag}` });
  depA = (await setUnitDepartment(await sa(), unitA, made.id, true)).inUnit?.unitDepartmentId as string;
  const rows = await system((tx) =>
    tx.masterValue.findMany({
      where: { listKey: 'document-type', unitId: null, documentType: { personnel: true } },
      select: { id: true, code: true },
    }),
  );
  for (const row of rows) types[row.code] = row.id;
  if (!types.abmahnung || !types.schulungsnachweis || !types.arbeitsvertrag) throw new Error('setup: personnel types missing');
  const photo = await system((tx) =>
    tx.masterValue.findFirst({ where: { listKey: 'document-type', unitId: null, code: 'photo' }, select: { id: true } }),
  );
  if (!photo) throw new Error('setup: document type photo missing');
  photoType = photo.id;
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

const holdsLine = async (userId: string) => {
  const g = (await as(userId)).grants.units.get(unitA);
  const has = (key: string) => Boolean(g?.get(key));
  return `LA holds master_data_local=${has('admin.master_data_local')} personnel_file_view=${has('hr.personnel_file_view')} personnel_file_manage=${has('hr.personnel_file_manage')} disciplinary_view=${has('hr.disciplinary_view')} disciplinary_manage=${has('hr.disciplinary_manage')} internal_view=${has('hr.personnel_file_internal_view')}`;
};

// ── D1 ───────────────────────────────────────────────────────────────────
// X2#0 and S3a#2 (the same defect, two reviewers)
describe('D1 a hotel director switches a hotel disciplinary document type to normal', () => {
  it('D1 the director then reads the disciplinary document filed under it', async () => {
    const holds = await holdsLine(directorA);
    const local = await createMasterValue(await as(directorA), newId(), {
      listKey: 'document-type',
      label: `Abmahnung lokal ${tag}`,
      unitId: unitA,
      centralMappingId: types.abmahnung as string,
    });
    // Review 05 fixes, decision 6: the marks are Central's; the Super Admin sets them in the set-up.
    const first = await setDocumentTypeRules(await sa(), local.id, {
      validity: 'NONE',
      personnel: true,
      sensitivity: 'DISCIPLINARY',
      version: 0,
    });
    if (first.sensitivity !== 'DISCIPLINARY' || !first.personnel) throw new Error('setup: local disciplinary type');
    const employee = await createEmployee(await sa(), newId(), person());
    const doc = await documentFor(superAdmin, employee.id, local.id, 'EMPLOYEE_VISIBLE', `Abmahnung-lokal-${tag}`);
    const listedBefore = (await personnelFile(await as(directorA), employee.id)).documents.some((d) => d.id === doc.id);
    const openBefore = await answer(personnelDocument(await as(directorA), doc.id));
    const set = await answer(
      setDocumentTypeRules(await as(directorA), local.id, {
        validity: 'NONE',
        personnel: true,
        sensitivity: 'NORMAL',
        version: first.version,
      }),
    );
    clearGrantCache();
    const listedAfter = (await personnelFile(await as(directorA), employee.id)).documents.some((d) => d.id === doc.id);
    const openAfter = await answer(personnelDocument(await as(directorA), doc.id));
    const viewerAfter = await answer(fileDetail(await as(directorA), doc.fileId));
    const docHistory = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM audit.entries WHERE entity_type = 'PersonnelDocument' AND entity_id = $1 AND action = 'UPDATE'`,
      [doc.id],
    ).catch(() => [{ n: -1 }]);
    const obs = `${holds} | control(before switch) director lists=${listedBefore} opens=${openBefore} | director sets sensitivity NORMAL=${set} | after: lists=${listedAfter} personnelDocument=${openAfter} fileDetail=${viewerAfter} documentUpdateEntries=${docHistory[0]?.n}`;
    out(`D1 ${obs}`);
    expect(!listedBefore && openBefore === 'NOT_FOUND', `control ${obs}`).toBe(true);
    expect(set !== 'ok' || (!listedAfter && openAfter === 'NOT_FOUND'), `D1 ${obs}`).toBe(true);
  });
});

// ── D2 ───────────────────────────────────────────────────────────────────
describe('D2 a document made internal keeps what hangs on it for the person', () => {
  // S3a#1 and S3b#4 (the open request part)
  // KNOWN-ISSUE: review 05, F-18 (probe D2a); the fix takes this mark off.
  it.fails('D2a the open "read and understood" request stays with the title after the document is made internal', async () => {
    const { employeeId, userId } = await personWithAccount();
    const title = `Hausordnung-${tag}`;
    const doc = await documentFor(superAdmin, employeeId, types.arbeitsvertrag as string, 'EMPLOYEE_VISIBLE', title);
    const asked = await askToConfirm(await sa(), doc.fileId, { userIds: [userId] });
    const ackId = asked[0]?.id;
    if (!ackId) throw new Error('setup: askToConfirm made no request');
    const before = (await myOpenActions(await as(userId))).filter((a) => a.fileId === doc.fileId).map((a) => a.title);
    const version = (await docRow(doc.id)).version;
    await updatePersonnelDocument(await sa(), doc.id, { version, visibility: 'INTERNAL' });
    const personOpens = await answer(fileDetail(await as(userId), doc.fileId));
    const after = (await myOpenActions(await as(userId))).filter((a) => a.fileId === doc.fileId).map((a) => a.title);
    const status = (await ownerQuery<{ status: string }>(pool, `SELECT status::text FROM acknowledgments WHERE id = $1`, [ackId]))[0]
      ?.status;
    const reminders = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM reminders WHERE entity_type = 'Acknowledgment' AND entity_id = $1 AND state = 'SCHEDULED'`,
      [ackId],
    );
    let dialog: string;
    try {
      dialog = `ok(title=${(await acknowledgmentFor(await as(userId), ackId)).title})`;
    } catch (error) {
      dialog = code(error);
    }
    const confirm = await answer(confirmAcknowledgment(await as(userId), ackId));
    const obs = `control(before) openActions=${JSON.stringify(before)} | control(after) person fileDetail=${personOpens} | after INTERNAL: openActions=${JSON.stringify(after)} ackStatus=${status} scheduledReminders=${reminders[0]?.n} dialog=${dialog} personConfirms=${confirm}`;
    out(`D2a ${obs}`);
    expect(before.length === 1 && personOpens === 'NOT_FOUND', `control ${obs}`).toBe(true);
    expect({ after, status }, `D2a ${obs}`).toEqual({ after: [], status: 'CANCELLED' });
  });

  // S3b#4 (the new version part)
  // KNOWN-ISSUE: review 05, F-18 (probe D2b); the fix takes this mark off.
  it.fails('D2b a new version of the now internal document asks the person again', async () => {
    const { employeeId, userId } = await personWithAccount();
    const pendingV2 = async (fileId: string) =>
      (
        await ownerQuery<{ n: number }>(
          pool,
          `SELECT count(*)::int AS n FROM acknowledgments WHERE entity_type = 'File' AND entity_id = $1 AND user_id = $2 AND entity_version = 2 AND status = 'PENDING'`,
          [fileId, userId],
        )
      )[0]?.n ?? 0;
    const told = async (fileId: string) =>
      (
        await ownerQuery<{ n: number }>(
          pool,
          `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'event' = 'acknowledgments.requested' AND data->>'recordId' = $1`,
          [fileId],
        )
      )[0]?.n ?? 0;
    // Control: a document that stays for the person is asked again for its new version (AK-5).
    const plain = await documentFor(superAdmin, employeeId, types.arbeitsvertrag as string, 'EMPLOYEE_VISIBLE', `Plain-${tag}`);
    await askToConfirm(await sa(), plain.fileId, { userIds: [userId] });
    await put(superAdmin, { fileId: plain.fileId }, pdf('plain v2'), 'plain-v2.pdf');
    const controlV2 = await pendingV2(plain.fileId);

    const doc = await documentFor(superAdmin, employeeId, types.arbeitsvertrag as string, 'EMPLOYEE_VISIBLE', `Intern-${tag}`);
    await askToConfirm(await sa(), doc.fileId, { userIds: [userId] });
    const version = (await docRow(doc.id)).version;
    await updatePersonnelDocument(await sa(), doc.id, { version, visibility: 'INTERNAL' });
    const toldBefore = await told(doc.fileId);
    await put(superAdmin, { fileId: doc.fileId }, pdf('intern v2'), 'intern-v2.pdf');
    const probeV2 = await pendingV2(doc.fileId);
    const toldAfter = await told(doc.fileId);
    const personOpens = await answer(fileDetail(await as(userId), doc.fileId));
    const obs = `control(stays visible) pendingV2=${controlV2} | made INTERNAL then v2: person fileDetail=${personOpens} pendingV2ForPerson=${probeV2} requestedMessagesQueued before=${toldBefore} after=${toldAfter}`;
    out(`D2b ${obs}`);
    expect(controlV2 === 1 && personOpens === 'NOT_FOUND', `control ${obs}`).toBe(true);
    expect({ probeV2, newMessages: toldAfter - toldBefore }, `D2b ${obs}`).toEqual({ probeV2: 0, newMessages: 0 });
  });

  // S3b#4 (the validity reminder part)
  // KNOWN-ISSUE: review 05, F-18 (probe D2c); the fix takes this mark off.
  it.fails("D2c the person's own upload made internal keeps its validity reminders to the person, with the title", async () => {
    const { userId } = await personWithAccount();
    const id = newId();
    await createOwnDocument(await as(userId), id, { documentTypeId: types.schulungsnachweis as string });
    const file = await uploadInto(userId, id, pdf('own'), `Schulung-${tag}.pdf`, { validUntil: dayFromToday(30) });
    const scheduled = () =>
      ownerQuery<{
        id: string;
        unit_id: string;
        entity_type: string;
        entity_id: string;
        purpose: string;
        anchor_at: Date;
        recipient_user_id: string;
      }>(
        pool,
        `SELECT id, unit_id, entity_type, entity_id, purpose, anchor_at, recipient_user_id FROM reminders WHERE entity_type = 'File' AND entity_id = $1 AND state = 'SCHEDULED' ORDER BY fire_at`,
        [file.id],
      );
    const check = async (row: Awaited<ReturnType<typeof scheduled>>[number] | undefined) => {
      if (!row) return 'no reminder';
      const result = await system((tx) =>
        FILE_REMINDERS.check(
          tx,
          {
            id: row.id,
            unitId: row.unit_id,
            entityType: row.entity_type,
            entityId: row.entity_id,
            purpose: row.purpose,
            anchorAt: new Date(row.anchor_at),
            recipientUserId: row.recipient_user_id,
          },
          new Date(),
        ),
      );
      return 'event' in result ? `send ${result.event} title=${String(result.params.title)}` : `skip(${result.skip})`;
    };
    const before = await scheduled();
    const controlCheck = await check(before[0]);
    const version = (await docRow(id)).version;
    await updatePersonnelDocument(await sa(), id, { version, visibility: 'INTERNAL' });
    const personOpens = await answer(fileDetail(await as(userId), file.id));
    const after = await scheduled();
    const probeCheck = await check(after[0]);
    const toPerson = after.filter((r) => r.recipient_user_id === userId).length;
    const obs = `control(before) scheduled=${before.length} toPerson=${before.every((r) => r.recipient_user_id === userId)} check=${controlCheck} | after INTERNAL: person fileDetail=${personOpens} scheduledToPerson=${toPerson} check=${probeCheck}`;
    out(`D2c ${obs}`);
    expect(before.length > 0 && controlCheck.startsWith('send') && personOpens === 'NOT_FOUND', `control ${obs}`).toBe(true);
    expect(toPerson === 0 || probeCheck.startsWith('skip'), `D2c ${obs}`).toBe(true);
  });
});

// ── D3 ───────────────────────────────────────────────────────────────────
describe('D3 the uploader keeps changing the file of an official personnel document', () => {
  const state: { userId?: string; ownFileId?: string; ownDocId?: string; adminFileId?: string } = {};
  beforeAll(async () => {
    const { employeeId, userId } = await personWithAccount();
    state.userId = userId;
    const id = newId();
    await createOwnDocument(await as(userId), id, { documentTypeId: types.schulungsnachweis as string });
    const file = await uploadInto(userId, id, pdf('own cert'), `Zertifikat-${tag}.pdf`);
    state.ownFileId = file.id;
    state.ownDocId = id;
    const row = await docRow(id);
    await updatePersonnelDocument(await sa(), id, { version: row.version, official: true });
    if (!(await docRow(id)).officialAt) throw new Error('setup: not official');
    const filed = await documentFor(superAdmin, employeeId, types.arbeitsvertrag as string, 'EMPLOYEE_VISIBLE', `Vertrag-${tag}`);
    state.adminFileId = filed.fileId;
  });

  // S3a#3 and S3b#5 (second part: the person after official)
  // KNOWN-ISSUE: review 05, F-19 (probe D3a); the fix takes this mark off.
  it.fails('D3a the person changes title and type of their own upload after it became official', async () => {
    const userId = state.userId as string;
    const fileId = state.ownFileId as string;
    // Control: the same person on a document HR filed for them.
    const adminFile = await fileRow(state.adminFileId as string);
    const control = await answer(
      updateFile(await as(userId), state.adminFileId as string, { version: adminFile?.version ?? 0, title: 'Geändert' }),
    );
    const before = await fileRow(fileId);
    const docType = (await docRow(state.ownDocId as string)).documentTypeId;
    const consistentBefore = before?.document_type_id === docType;
    const title = await answer(updateFile(await as(userId), fileId, { version: before?.version ?? 0, title: `Umbenannt ${tag}` }));
    const mid = await fileRow(fileId);
    const type = await answer(updateFile(await as(userId), fileId, { version: mid?.version ?? 0, documentTypeId: photoType }));
    const afterFoto = await fileRow(fileId);
    // A type that names a retention category (Logo: media), to see whether the category follows (RT-7).
    const logoType = (
      await system((tx) =>
        tx.masterValue.findFirst({ where: { listKey: 'document-type', unitId: null, code: 'logo' }, select: { id: true } }),
      )
    )?.id;
    const toLogo = logoType
      ? await answer(updateFile(await as(userId), fileId, { version: afterFoto?.version ?? 0, documentTypeId: logoType }))
      : 'no logo type';
    const afterLogo = await fileRow(fileId);
    const after = afterFoto;
    const docTypeAfter = (await docRow(state.ownDocId as string)).documentTypeId;
    const obs = `control(person edits HR-filed file)=${control} consistentBefore=${consistentBefore} | official own upload: title change=${title} type change to Foto=${type} file.type=${after?.document_type_id === photoType ? 'Foto' : after?.document_type_id === docType ? 'Schulungsnachweis' : after?.document_type_id} document.type=${docTypeAfter === docType ? 'Schulungsnachweis' : docTypeAfter} file.retention=${before?.retention_category_key}->${after?.retention_category_key} title=${JSON.stringify(after?.title)} | then type Logo=${toLogo} file.retention=${afterLogo?.retention_category_key}`;
    out(`D3a ${obs}`);
    expect(control === 'PERMISSION_DENIED' && consistentBefore, `control ${obs}`).toBe(true);
    expect({ title, type }, `D3a ${obs}`).toEqual({ title: 'PERMISSION_DENIED', type: 'PERMISSION_DENIED' });
  });

  // FR-C#3
  // KNOWN-ISSUE: review 05, F-19 (probe D3b); the fix takes this mark off.
  it.fails('D3b the uploader counts as "manages the file" after the document became official', async () => {
    const userId = state.userId as string;
    const fileId = state.ownFileId as string;
    const controlEdit = (await fileDetail(await as(userId), state.adminFileId as string)).may.edit;
    const controlManage = (await recordAccess(await as(userId), 'File', state.adminFileId as string)).manage;
    const edit = (await fileDetail(await as(userId), fileId)).may.edit;
    const manage = (await recordAccess(await as(userId), 'File', fileId)).manage;
    const ask = await answer(askToConfirm(await as(userId), fileId, { userIds: [directorA] }));
    const obs = `control(HR-filed file) may.edit=${controlEdit} recordAccess.manage=${controlManage} | official own upload: may.edit=${edit} recordAccess.manage=${manage} askToConfirm(director)=${ask}`;
    out(`D3b ${obs}`);
    expect(controlEdit === false && controlManage === false, `control ${obs}`).toBe(true);
    expect({ edit, manage, ask }, `D3b ${obs}`).toEqual({ edit: false, manage: false, ask: 'PERMISSION_DENIED' });
  });
});

// ── D4 ───────────────────────────────────────────────────────────────────
// S3b#5 (first part)
describe('D4 the viewer changes a personnel file to the disciplinary type', () => {
  // KNOWN-ISSUE: review 05, F-19 (probe D4); the fix takes this mark off.
  it.fails('D4 a hotel director without the disciplinary right sets the type "Abmahnung" through updateFile', async () => {
    const holds = await holdsLine(directorA);
    const { employeeId, userId } = await personWithAccount();
    const doc = await documentFor(superAdmin, employeeId, types.arbeitsvertrag as string, 'EMPLOYEE_VISIBLE', `Normal-${tag}`);
    const row = await docRow(doc.id);
    const control = await answer(
      updatePersonnelDocument(await as(directorA), doc.id, { version: row.version, documentTypeId: types.abmahnung }),
    );
    const before = await fileRow(doc.fileId);
    const result = await answer(
      updateFile(await as(directorA), doc.fileId, { version: before?.version ?? 0, documentTypeId: types.abmahnung }),
    );
    const after = await fileRow(doc.fileId);
    const docType = (await docRow(doc.id)).documentTypeId;
    const personSees = (await myDocuments(await as(userId))).documents.find((d) => d.id === doc.id);
    const name = (id: string | null | undefined) =>
      id === types.abmahnung ? 'Abmahnung' : id === types.arbeitsvertrag ? 'Arbeitsvertrag' : id;
    const obs = `${holds} | control updatePersonnelDocument(to Abmahnung)=${control} | updateFile(to Abmahnung)=${result} file.type=${name(after?.document_type_id)} document.type=${name(docType)} personStillSees=${Boolean(personSees)} listedAs=${personSees?.type.label}`;
    out(`D4 ${obs}`);
    expect(control, `control ${obs}`).toBe('PERMISSION_DENIED');
    expect({ result, fileType: name(after?.document_type_id) }, `D4 ${obs}`).toEqual({
      result: 'PERMISSION_DENIED',
      fileType: 'Arbeitsvertrag',
    });
  });
});

// ── D5 ───────────────────────────────────────────────────────────────────
// S3b#7
describe("D5 the person export's access sheet shows internal documents exist", () => {
  // KNOWN-ISSUE: review 05, F-34 (probe D5); the fix takes this mark off.
  it.fails('D5 HR opens an internal document; the person export part "access" names hr.file.internal', async () => {
    const { employeeId, userId } = await personWithAccount();
    const doc = await documentFor(superAdmin, employeeId, types.arbeitsvertrag as string, 'INTERNAL', `Intern-${tag}`);
    await personnelDocument(await sa(), doc.id);
    const jobId = newId();
    await requestPersonExport(await sa(), userId, jobId, { parts: ['access'], tableFormat: 'CSV', reason: 'Review 05 probe' });
    await runExports();
    const zip = unzipSync(new Uint8Array((await exportContent(await sa(), jobId)).bytes));
    const texts = Object.entries(zip).map(([path, bytes]) => [path, strFromU8(bytes)] as const);
    const sheet = texts.filter(([path]) => path.endsWith('.csv'));
    const lines = sheet.flatMap(([, text]) => text.split(/\r?\n/).filter(Boolean));
    const exportRow = lines.some((line) => line.includes('EXPORT'));
    const internalRows = lines.filter((line) => line.includes('hr.file.internal'));
    const obs = `zipPaths=${JSON.stringify(Object.keys(zip))} control(EXPORT row present)=${exportRow} rowsNamingInternal=${JSON.stringify(internalRows.map((l) => l.replace(/^[^,;]*[,;]/, '…;')))}`;
    out(`D5 ${obs}`);
    expect(exportRow, `control ${obs}`).toBe(true);
    expect(internalRows, `D5 ${obs}`).toEqual([]);
  });
});

// ── D6 ───────────────────────────────────────────────────────────────────
// FR-B#2
describe('D6 two first uploads at the same moment into a one-file place', () => {
  const ROUNDS = 12;
  const activeLinks = async (entityType: string, entityId: string, purpose: string) =>
    (
      await ownerQuery<{ file_id: string }>(
        pool,
        `SELECT file_id FROM file_links WHERE entity_type = $1 AND entity_id = $2::uuid AND purpose = $3 AND unlinked_at IS NULL`,
        [entityType, entityId, purpose],
      )
    ).map((row) => row.file_id);
  const holdPlace =
    (entityType: string, entityId: string, purpose: string) =>
    (tx: { $executeRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<number> }) =>
      tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`files:${entityType}:${entityId}:${purpose}`}))`;

  /** Runs up to ROUNDS rounds; stops at the first round with more than one file on the place. */
  async function rounds(
    label: string,
    fresh: (round: number) => Promise<{
      entityType: string;
      entityId: string;
      purpose: string;
      upload: (n: number) => Promise<unknown>;
      cleanup?: (files: string[]) => Promise<void>;
      extra?: () => Promise<string>;
    }>,
  ) {
    const seen: string[] = [];
    for (let round = 1; round <= ROUNDS; round += 1) {
      const place = await fresh(round);
      const answers = await atTheSameMoment(holdPlace(place.entityType, place.entityId, place.purpose) as never, [
        () => answer(place.upload(1)),
        () => answer(place.upload(2)),
      ]);
      const files = await activeLinks(place.entityType, place.entityId, place.purpose);
      const extra = place.extra ? ` ${await place.extra()}` : '';
      seen.push(`r${round}:${answers.join('/')}:files=${files.length}${extra}`);
      if (files.length !== 1) return { bad: true, line: `${label} ${seen.join(' ')}` };
      if (place.cleanup) await place.cleanup(files);
    }
    return { bad: false, line: `${label} ${seen.join(' ')}` };
  }

  // KNOWN-ISSUE: review 05, F-23 (probe D6); the fix takes this mark off.

  it.fails('D6 personnel document, processor document and logo: one file each, the second a version or refused', async () => {
    // Control: one after the other, the second upload is a new version of the first file.
    const employee = await createEmployee(await sa(), newId(), person());
    const controlDoc = newId();
    await createPersonnelDocument(await sa(), employee.id, controlDoc, {
      documentTypeId: types.arbeitsvertrag as string,
      visibility: 'EMPLOYEE_VISIBLE',
    });
    await uploadInto(superAdmin, controlDoc, pdf('c1'), 'c1.pdf');
    await uploadInto(superAdmin, controlDoc, pdf('c2'), 'c2.pdf');
    const controlFiles = await activeLinks('PersonnelDocument', controlDoc, 'file');
    const controlVersions = (
      await ownerQuery<{ n: number }>(pool, `SELECT count(*)::int AS n FROM file_versions WHERE file_id = $1`, [controlFiles[0] ?? newId()])
    )[0]?.n;

    const personnel = await rounds('personnel', async () => {
      const id = newId();
      await createPersonnelDocument(await sa(), employee.id, id, {
        documentTypeId: types.arbeitsvertrag as string,
        visibility: 'EMPLOYEE_VISIBLE',
      });
      return {
        entityType: 'PersonnelDocument',
        entityId: id,
        purpose: 'file',
        upload: (n) => uploadInto(superAdmin, id, pdf(`race ${n}`), `race-${n}.pdf`),
        extra: async () => {
          const row = await docRow(id);
          const files = await activeLinks('PersonnelDocument', id, 'file');
          return `documentKeeps=${files.indexOf(row.fileId ?? '') + 1}of${files.length}`;
        },
      };
    });
    const processor = await rounds('processor', async () => {
      const id = newId();
      await saveProcessor(await sa(), id, {
        name: `Wettlauf ${tag} ${newId().slice(-6)}`,
        kind: 'transcription',
        purpose: 'Probe',
        dataCategories: 'Probe',
      });
      return {
        entityType: 'Processor',
        entityId: id,
        purpose: 'agreement',
        upload: (n) => put(superAdmin, { recordType: 'Processor', recordId: id, purpose: 'agreement' }, pdf(`avv ${n}`), `avv-${n}.pdf`),
      };
    });
    let seed = 10;
    const logo = await rounds('logo', async () => ({
      entityType: 'Unit',
      entityId: unitL,
      purpose: 'logo',
      upload: async (n) =>
        put(superAdmin, { recordType: 'Unit', recordId: unitL, purpose: 'logo' }, await png((seed += 1) * 3 + n), `logo-${n}.png`),
      extra: async () => {
        const branding = await ownerQuery<{ logo_file_id: string | null }>(
          pool,
          'SELECT logo_file_id FROM unit_brandings WHERE unit_id = $1',
          [unitL],
        );
        return `branding=${branding[0]?.logo_file_id ? 'set' : 'none'}`;
      },
      cleanup: async (files) => {
        for (const fileId of files) {
          const linkRow = await ownerQuery<{ id: string }>(
            pool,
            `SELECT id FROM file_links WHERE file_id = $1 AND entity_type = 'Unit' AND entity_id = $2::uuid AND purpose = 'logo' AND unlinked_at IS NULL`,
            [fileId, unitL],
          );
          if (linkRow[0]) await removeFromRecord(await sa(), fileId, linkRow[0].id);
        }
      },
    }));
    const obs = `control(sequential) files=${controlFiles.length} versions=${controlVersions} | ${personnel.line} | ${processor.line} | ${logo.line}`;
    out(`D6 ${obs}`);
    expect(controlFiles.length === 1 && controlVersions === 2, `control ${obs}`).toBe(true);
    expect({ personnel: personnel.bad, processor: processor.bad, logo: logo.bad }, `D6 ${obs}`).toEqual({
      personnel: false,
      processor: false,
      logo: false,
    });
  });
});

// ── D7 ───────────────────────────────────────────────────────────────────
// FR-B#3
describe('D7 a new version waiting for its scan makes a documented service "documentation missing"', () => {
  // KNOWN-ISSUE: review 05, F-26 (probe D7); the fix takes this mark off.
  it.fails('D7 new versions of both documents; the first scan to finish switches the interface off for good', async () => {
    const processorId = newId();
    await saveProcessor(await sa(), processorId, {
      name: `Erneuert ${tag} ${newId().slice(-6)}`,
      kind: 'transcription',
      purpose: 'Probe',
      dataCategories: 'Probe',
    });
    const agreement = await put(
      superAdmin,
      { recordType: 'Processor', recordId: processorId, purpose: 'agreement' },
      pdf('avv v1'),
      'avv.pdf',
    );
    const privacy = await put(superAdmin, { recordType: 'Processor', recordId: processorId, purpose: 'privacy' }, pdf('dsi v1'), 'dsi.pdf');
    await scanUploads();
    const detail = await processorDetail(await sa(), processorId);
    await changeProcessor(await sa(), processorId, { version: detail.version, agreementSignedOn: dayFromToday(-10) });
    const connection = newId();
    await ownerQuery(
      pool,
      `INSERT INTO interface_connections (id, interface_key, active, core, sends_personal_data, processor_id) VALUES ($1, $2, true, false, true, $3)`,
      [connection, `probe-${newId().slice(-8)}`, processorId],
    );
    const look = async () => {
      const p = await processorDetail(await sa(), processorId);
      const c = await ownerQuery<{ active: boolean }>(pool, `SELECT active FROM interface_connections WHERE id = $1`, [connection]);
      return { state: p.state, active: c[0]?.active ?? null, checking: p.checking.join(',') };
    };
    const control = await look();
    // New versions of both documents; the scanner is slow (nothing scanned yet).
    await put(superAdmin, { fileId: agreement.id }, pdf('avv v2'), 'avv-2.pdf');
    await put(superAdmin, { fileId: privacy.id }, pdf('dsi v2'), 'dsi-2.pdf');
    const blobOf = async (fileId: string) =>
      (await ownerQuery<{ blob_id: string }>(pool, `SELECT blob_id FROM file_versions WHERE file_id = $1 AND version_no = 2`, [fileId]))[0]
        ?.blob_id;
    const waiting = await look();
    const agreementBlob = await blobOf(agreement.id);
    const privacyBlob = await blobOf(privacy.id);
    if (!agreementBlob || !privacyBlob) throw new Error('setup: second versions missing');
    const first = await scanBlob({ blobId: agreementBlob });
    const mid = await look();
    const second = await scanBlob({ blobId: privacyBlob });
    const end = await look();
    const obs = `control(documented, interface on)=${JSON.stringify(control)} | both v2 uploaded=${JSON.stringify(waiting)} | agreement v2 scanned(${first.verdict})=${JSON.stringify(mid)} | privacy v2 scanned(${second.verdict})=${JSON.stringify(end)}`;
    out(`D7 ${obs}`);
    expect(control.state === 'DOCUMENTED' && control.active === true, `control ${obs}`).toBe(true);
    expect({ mid: [mid.state, mid.active], end: [end.state, end.active] }, `D7 ${obs}`).toEqual({
      mid: ['DOCUMENTED', true],
      end: ['DOCUMENTED', true],
    });
  });
});

// ── D8 ───────────────────────────────────────────────────────────────────
// FR-D#1
describe("D8 a file's retention period counts from its first version", () => {
  // KNOWN-ISSUE: review 05, F-29 (probe D8); the fix takes this mark off.
  it.fails('D8 an invoice whose version 1 is 12 years old and version 2 came today is listed due', async () => {
    const accounting = await createMasterValue(await sa(), newId(), {
      listKey: 'document-type',
      label: `Beleg ${tag} ${newId().slice(-6)}`,
    });
    await setDocumentTypeRules(await sa(), accounting.id, { validity: 'NONE', retentionCategory: 'accounting', version: 0 });
    const assignee = await createUser();
    await assignRole(assignee, 'EMP', unitA);
    clearGrantCache();
    const task = await createTask(await as(directorA), newId(), {
      unitId: unitA,
      title: `Probe D8 ${tag}`,
      description: null,
      assigneeUserId: assignee,
      dueOn: dayFromToday(3),
    });
    const target = { recordType: 'Task', recordId: task.id };
    const single = await put(directorA, target, pdf('single'), 'rechnung-alt.pdf', { documentTypeId: accounting.id });
    const twice = await put(directorA, target, pdf('v1'), 'rechnung-v1.pdf', { documentTypeId: accounting.id });
    const aged = (fileId: string) =>
      ownerQuery(pool, `UPDATE files SET created_at = now() - make_interval(years => 12) WHERE id = $1`, [fileId]);
    await aged(single.id);
    await aged(twice.id);
    await put(directorA, { fileId: twice.id }, pdf('v2 today'), 'rechnung-v2.pdf');
    await ownerQuery(
      pool,
      `UPDATE tasks SET status = 'COMPLETED', completed_at = now() - make_interval(months => 36), archived_at = now() - make_interval(months => 36) WHERE id = $1`,
      [task.id],
    );
    await runRetentionScan();
    const listed = (id: string) =>
      ownerQuery<{ category: string; state: string; anchor: string; due: string }>(
        pool,
        `SELECT category_key AS category, state::text, anchor_on::text AS anchor, due_on::text AS due FROM retention_candidates WHERE entity_id = $1`,
        [id],
      );
    const control = await listed(single.id);
    const probe = await listed(twice.id);
    const v2 = await ownerQuery<{ uploaded_at: Date }>(
      pool,
      `SELECT uploaded_at FROM file_versions WHERE file_id = $1 AND version_no = 2`,
      [twice.id],
    );
    const obs = `control(single version made 12 years ago)=${JSON.stringify(control)} | v1 12 years ago, v2 uploaded ${v2[0] ? berlinDate(v2[0].uploaded_at) : '?'} (today ${today()}): rows=${JSON.stringify(probe)}`;
    out(`D8 ${obs}`);
    expect(control.length === 1 && control[0]?.category === 'accounting' && control[0]?.state === 'DUE', `control ${obs}`).toBe(true);
    expect(probe, `D8 ${obs}`).toEqual([]);
  });
});
