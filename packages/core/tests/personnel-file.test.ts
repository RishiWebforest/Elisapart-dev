// Build step 3, part 2 (docs/plans/employees.md): the personnel file. A document with its type and its
// visibility (PF-1), seen by its own rule (PF-2, PF-3: internal and disciplinary documents, R5), the
// person's own uploads until official (PF-4), the payroll office's certificate (PF-5), the retention scan of
// the files of people who left (PF-8), the person export, and the same id twice (X-19).
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  announceUpload,
  AppError,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createOwnDocument,
  createPersonnelDocument,
  disconnectDb,
  fileCertificate,
  fileDetail,
  myDocuments,
  newId,
  personnelDocument,
  personnelFile,
  removeFromRecord,
  runRetentionScan,
  setExitDate,
  setUnitDepartment,
  updatePersonnelDocument,
  uploadContent,
  type CreateEmployeeInput,
  type PersonnelVisibility,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, atTheSameMoment, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

const day = dayFromToday;
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const reason = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    return error instanceof AppError ? `${error.code}:${error.details.map((d) => `${d.field}.${d.code}`).join(',')}` : String(error);
  }
};

const pool = ownerPool();
const tag = Date.now().toString(36).slice(-5);
let unitA: string;
let unitB: string;
let superAdmin: string;
let directorA: string;
let directorB: string;
let payroll: string;
let departmentA: string;
let functionId: string;
const types: Record<string, string> = {};
let counter = 0;
const sa = () => buildAuthContext(superAdmin);
const laA = () => buildAuthContext(directorA);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `PF-${tag}-${(counter += 1)}`,
  firstName: 'Paula',
  lastName: `Akte ${counter}`,
  email: `paula-${newId()}@example.test`,
  phone: '+49 331 555 3000',
  entryDate: day(-300),
  unitId: unitA,
  unitDepartmentId: departmentA,
  functionValueId: functionId,
  ...overrides,
});
async function employeeWithAccount(overrides: Partial<CreateEmployeeInput> = {}): Promise<{ id: string; userId: string }> {
  const made = await createEmployee(await laA(), newId(), person(overrides));
  const userId = await createUser();
  await assignRole(userId, 'EMP', unitA);
  await system((tx) => tx.user.update({ where: { id: userId }, data: { employeeId: made.id } }));
  clearGrantCache();
  return { id: made.id, userId };
}
/** Uploads a small PDF into a personnel document as this reader. */
async function uploadInto(userId: string, documentId: string, title: string) {
  const bytes = Buffer.from(`%PDF-1.7\n% ${title} ${newId()}\n%%EOF\n`);
  const ctx = await buildAuthContext(userId);
  const uploadId = newId();
  const row = await system((tx) => tx.personnelDocument.findUniqueOrThrow({ where: { id: documentId }, select: { documentTypeId: true } }));
  await announceUpload(ctx, uploadId, {
    fileName: `${title}.pdf`,
    sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    target: { recordType: 'PersonnelDocument', recordId: documentId, purpose: 'file' },
    documentTypeId: row.documentTypeId,
    onDuplicate: 'new',
  });
  return uploadContent(ctx, uploadId, bytes);
}
async function documentFor(userId: string, employeeId: string, type: string, visibility: PersonnelVisibility, title: string) {
  const id = newId();
  await createPersonnelDocument(await buildAuthContext(userId), employeeId, id, { documentTypeId: types[type] as string, visibility });
  const file = await uploadInto(userId, id, title);
  return { id, fileId: file.id, linkId: file.linkId };
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('WPA');
  unitB = await createUnit('WPB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
  payroll = await createUser({ kind: 'PAYROLL_OFFICE' });
  await assignRole(payroll, 'PO', unitA);
  // The payroll office works in the module "payroll" (live from step 9); here it is switched on for the test.
  await system(async (tx) => {
    const record = await tx.goLiveRecord.create({
      data: { id: newId(), unitId: unitA, module: 'payroll', effectiveDate: new Date(), approvedById: superAdmin, releaseVersion: 'test' },
    });
    await tx.unitModule.upsert({
      where: { unitId_module: { unitId: unitA, module: 'payroll' } },
      create: { id: newId(), unitId: unitA, module: 'payroll', stage: 'PRODUCTION', currentGoLiveId: record.id },
      update: { stage: 'PRODUCTION', currentGoLiveId: record.id },
    });
  });

  clearGrantCache();
  const front = await createDepartment(await sa(), newId(), { code: `P${tag}`.toUpperCase().slice(0, 10), name: `Akte ${tag}` });
  departmentA = (await setUnitDepartment(await laA(), unitA, front.id, true)).inUnit?.unitDepartmentId as string;
  const rows = await system((tx) =>
    tx.masterValue.findMany({
      where: { listKey: 'document-type', unitId: null, documentType: { personnel: true } },
      select: { id: true, code: true },
    }),
  );
  for (const row of rows) types[row.code] = row.id;
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('the personnel types', () => {
  it('are seeded once by their codes; a hotel director gets no disciplinary type to file', async () => {
    expect(Object.keys(types).sort()).toEqual(
      [
        'abmahnung',
        'arbeitsvertrag',
        'lohnbuero-bescheinigung',
        'personalstammblatt',
        'personalunterlage-sonstige',
        'schulungsnachweis',
        'vertragsaenderung',
      ].sort(),
    );
    // Review 06, F-24: "once": one central value per code, however often the seed ran.
    const perCode = await ownerQuery<{ code: string; n: number }>(
      pool,
      `SELECT code, count(*)::int AS n FROM master_values WHERE list_key = 'document-type' AND unit_id IS NULL AND code = ANY($1) GROUP BY code`,
      [Object.keys(types)],
    );
    expect(perCode.every((row) => row.n === 1)).toBe(true);
    const employee = await createEmployee(await laA(), newId(), person());
    const forDirector = await personnelFile(await laA(), employee.id);
    expect(forDirector.may).toEqual({ add: true, internal: false });
    expect(forDirector.types.map((type) => type.id)).not.toContain(types.abmahnung);
    expect((await personnelFile(await sa(), employee.id)).types.map((type) => type.id)).toContain(types.abmahnung);
  });
});

describe('a document of the file (PF-1, PF-2, PF-3)', () => {
  it('needs a personnel type and a visibility; the person sees only what is marked for them', async () => {
    const { id, userId } = await employeeWithAccount();
    const plain = (
      await system((tx) => tx.masterValue.findFirst({ where: { listKey: 'document-type', code: 'photo' }, select: { id: true } }))
    )?.id;
    expect(
      await reason(createPersonnelDocument(await laA(), id, newId(), { documentTypeId: plain as string, visibility: 'INTERNAL' })),
    ).toBe('VALIDATION_ERROR:documentTypeId.not_personnel');
    expect(
      await reason(
        createPersonnelDocument(await laA(), id, newId(), { documentTypeId: types.arbeitsvertrag as string, visibility: '' as never }),
      ),
    ).toBe('VALIDATION_ERROR:visibility.required');
    // A hotel director without the right to internal documents may not file one.
    expect(
      await answer(
        createPersonnelDocument(await laA(), id, newId(), { documentTypeId: types.arbeitsvertrag as string, visibility: 'INTERNAL' }),
      ),
    ).toBe('PERMISSION_DENIED');
    const contract = await documentFor(directorA, id, 'arbeitsvertrag', 'EMPLOYEE_VISIBLE', `Vertrag ${tag}`);
    const internal = await documentFor(superAdmin, id, 'personalunterlage-sonstige', 'INTERNAL', `Intern ${tag}`);

    const forDirector = await personnelFile(await laA(), id);
    expect(forDirector.documents.map((doc) => doc.id)).toEqual([contract.id]);
    expect(forDirector.hiddenInternal).toBe(1);
    expect((await personnelFile(await sa(), id)).documents.map((doc) => doc.id).sort()).toEqual([contract.id, internal.id].sort());
    // Every way to the file asks the document's rule (FL-1 with PF-3).
    expect(await answer(fileDetail(await laA(), internal.fileId))).toBe('NOT_FOUND');
    expect(await answer(fileDetail(await buildAuthContext(userId), internal.fileId))).toBe('NOT_FOUND');

    const mine = await myDocuments(await buildAuthContext(userId));
    expect(mine.documents.map((doc) => doc.id)).toEqual([contract.id]);
    expect(mine.documents[0]?.file?.title).toContain('Vertrag');
    expect(await answer(fileDetail(await buildAuthContext(userId), contract.fileId))).toBe('ok');
    // Another hotel's director does not see the person at all.
    expect(await answer(personnelFile(await buildAuthContext(directorB), id))).toBe('NOT_FOUND');
    expect(await answer(personnelDocument(await buildAuthContext(directorB), contract.id))).toBe('NOT_FOUND');
  });

  it('a disciplinary document: only with its right, the person only when it is marked for them (R5); opening it is logged', async () => {
    const { id, userId } = await employeeWithAccount();
    expect(
      await answer(
        createPersonnelDocument(await laA(), id, newId(), { documentTypeId: types.abmahnung as string, visibility: 'EMPLOYEE_VISIBLE' }),
      ),
    ).toBe('PERMISSION_DENIED');
    const warning = await documentFor(superAdmin, id, 'abmahnung', 'INTERNAL', `Abmahnung ${tag}`);
    expect((await myDocuments(await buildAuthContext(userId))).documents).toEqual([]);
    expect((await personnelFile(await laA(), id)).documents).toEqual([]);
    const row = (await personnelFile(await sa(), id)).documents[0];
    await updatePersonnelDocument(await sa(), warning.id, { version: row?.version ?? 1, visibility: 'EMPLOYEE_VISIBLE' });
    expect((await myDocuments(await buildAuthContext(userId))).documents.map((doc) => doc.id)).toEqual([warning.id]);
    expect((await personnelFile(await laA(), id)).documents).toEqual([]);

    const before = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM audit.sensitive_access WHERE user_id = $1 AND entity_id = $2`,
      [superAdmin, warning.id],
    );
    await personnelDocument(await sa(), warning.id);
    const after = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM audit.sensitive_access WHERE user_id = $1 AND entity_id = $2`,
      [superAdmin, warning.id],
    );
    expect(after[0]?.n).toBe((before[0]?.n ?? 0) + 1);
  });
});

describe("the person's own uploads (PF-4)", () => {
  it('are visible to the person and removable by them until they are official', async () => {
    const { id, userId } = await employeeWithAccount();
    const me = await buildAuthContext(userId);
    expect(await reason(createOwnDocument(me, newId(), { documentTypeId: types.abmahnung as string }))).toBe(
      'VALIDATION_ERROR:documentTypeId.not_personnel',
    );
    const first = newId();
    await createOwnDocument(me, first, { documentTypeId: types.schulungsnachweis as string });
    const firstFile = await uploadInto(userId, first, `Schulung ${tag}`);
    let mine = await myDocuments(await buildAuthContext(userId));
    expect(mine.documents[0]).toMatchObject({ id: first, source: 'EMPLOYEE', visibility: 'EMPLOYEE_VISIBLE', mayRemoveOwn: true });
    expect(mine.types.map((type) => type.id)).not.toContain(types.abmahnung);
    await removeFromRecord(await buildAuthContext(userId), firstFile.id, firstFile.linkId);
    expect((await myDocuments(await buildAuthContext(userId))).documents).toEqual([]);
    expect((await personnelFile(await laA(), id)).documents).toEqual([]);

    const second = newId();
    await createOwnDocument(me, second, { documentTypeId: types.schulungsnachweis as string });
    const secondFile = await uploadInto(userId, second, `Zertifikat ${tag}`);
    const seen = (await personnelFile(await laA(), id)).documents[0];
    // Changing the type makes it official.
    const changed = await updatePersonnelDocument(await laA(), second, {
      version: seen?.version ?? 1,
      documentTypeId: types.vertragsaenderung,
    });
    expect(changed.officialAt).not.toBeNull();
    mine = await myDocuments(await buildAuthContext(userId));
    expect(mine.documents[0]?.mayRemoveOwn).toBe(false);
    expect(await answer(removeFromRecord(await buildAuthContext(userId), secondFile.id, secondFile.linkId))).not.toBe('ok');
    expect(await answer(updatePersonnelDocument(await laA(), second, { version: seen?.version ?? 1, official: true }))).toBe(
      'VERSION_CONFLICT',
    );
  });
});

describe('the payroll office (PF-5)', () => {
  it("files a certificate in a person's file; who manages the file is told; the person sees it", async () => {
    const { id, userId } = await employeeWithAccount();
    const docId = newId();
    const created = await fileCertificate(await buildAuthContext(payroll), id, docId);
    expect(created.type.id).toBe(types['lohnbuero-bescheinigung']);
    await uploadInto(payroll, docId, `Bescheinigung ${tag}`);
    const jobs = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'event' = 'hr.personnel.certificate' AND data->>'recordId' = $1`,
      [id],
    );
    expect(jobs[0]?.n).toBe(1);
    expect((await myDocuments(await buildAuthContext(userId))).documents.map((doc) => doc.source)).toEqual(['PAYROLL_OFFICE']);
    // Without the right: a hotel director of another hotel, or an employee (review 06, F-24: both, by their answer).
    expect(await answer(fileCertificate(await buildAuthContext(userId), id, newId()))).toBe('PERMISSION_DENIED');
    expect(await answer(fileCertificate(await buildAuthContext(directorB), id, newId()))).toMatch(/^(PERMISSION_DENIED|NOT_FOUND)$/);
  });
});

describe('the same id twice (X-19)', () => {
  it('is one document; the id of another person is "not found"; at the same moment one row', async () => {
    const employee = await createEmployee(await laA(), newId(), person());
    const other = await createEmployee(await laA(), newId(), person());
    const id = newId();
    const input = { documentTypeId: types.arbeitsvertrag as string, visibility: 'EMPLOYEE_VISIBLE' as const };
    const ctx = await laA();
    const answers = await atTheSameMoment(
      (tx) => tx.$queryRaw`SELECT id FROM employees WHERE id = ${employee.id}::uuid FOR UPDATE`,
      [
        () => answer(createPersonnelDocument(ctx, employee.id, id, input)),
        () => answer(createPersonnelDocument(ctx, employee.id, id, input)),
      ],
    );
    expect(answers).toEqual(['ok', 'ok']);
    expect(await answer(createPersonnelDocument(await laA(), other.id, id, input))).toBe('NOT_FOUND');
    const rows = await ownerQuery<{ n: number }>(pool, `SELECT count(*)::int AS n FROM personnel_documents WHERE id = $1`, [id]);
    expect(rows[0]?.n).toBe(1);
  });
});

describe('the retention scan (PF-8)', () => {
  it('lists the documents of a person who left more than three years ago, from the exit date', async () => {
    const employee = await createEmployee(await laA(), newId(), person({ entryDate: day(-3000) }));
    const doc = await documentFor(directorA, employee.id, 'arbeitsvertrag', 'EMPLOYEE_VISIBLE', `Alt ${tag}`);
    // Review 05, F-07: an exit whose deactivation day has passed needs the user-management right (the Super Admin).
    await setExitDate(await sa(), employee.id, { version: employee.version, exitDate: day(-1200), reason: 'Ausgeschieden (Altdaten)' });
    await runRetentionScan();
    const due = await ownerQuery<{ category_key: string; anchor_on: string }>(
      pool,
      `SELECT category_key, anchor_on::text AS anchor_on FROM retention_candidates WHERE entity_type = 'File' AND entity_id = $1`,
      [doc.fileId],
    );
    expect(due.map((row) => row.category_key)).toEqual(['personnel-file']);
    expect(due[0]?.anchor_on).toBe(day(-1200));
  });
});
