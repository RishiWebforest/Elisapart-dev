// Review 05 fixes, part 3b (docs/plans/review-05-fixes.md): the points of the personnel file the review only
// reported (F-20, F-34), each shown by a test, as the plan asks. The probes of the same findings are in
// review-05-b.test.ts (B8, B9) and review-05-d.test.ts (D2 to D5).
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addAssignment,
  announceUpload,
  AppError,
  buildAuthContext,
  cleanupUploads,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createPersonnelDocument,
  disconnectDb,
  fileDetail,
  getEmployee,
  newId,
  removeFromRecord,
  setUnitDepartment,
  uploadContent,
  type CreateEmployeeInput,
} from '../src';
import { FILE_REMINDERS } from '../src/platform/files/file-reminders';
import { stopSenderBoss } from '../src/platform/jobs';
import { indexSearch, ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, historyOf, readerOfTwoHotels, system } from './helpers';

const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const pool = ownerPool();
const tag = Date.now().toString(36).slice(-5);
let unitA: string;
let unitB: string;
let superAdmin: string;
let directorB: string;
let departmentA: string;
let departmentB: string;
let functionId: string;
const types: Record<string, string> = {};
let counter = 0;
const sa = () => buildAuthContext(superAdmin);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `PF5-${tag}-${(counter += 1)}`,
  firstName: 'Petra',
  lastName: `Akte ${counter}`,
  email: `petra-${newId()}@example.test`,
  phone: '+49 331 555 4000',
  entryDate: dayFromToday(-200),
  unitId: unitA,
  unitDepartmentId: departmentA,
  functionValueId: functionId,
  ...overrides,
});

/** A personnel document with a file, filed by the Super Admin. */
async function documentOf(employeeId: string, type: string, visibility: 'EMPLOYEE_VISIBLE' | 'INTERNAL', validUntil?: string) {
  const id = newId();
  await createPersonnelDocument(await sa(), employeeId, id, { documentTypeId: types[type] as string, visibility });
  const bytes = Buffer.from(`%PDF-1.7\n% ${tag} ${newId()}\n%%EOF\n`);
  const uploadId = newId();
  const ctx = await sa();
  await announceUpload(ctx, uploadId, {
    fileName: `${type}-${counter}.pdf`,
    sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    target: { recordType: 'PersonnelDocument', recordId: id, purpose: 'file' },
    documentTypeId: types[type] as string,
    onDuplicate: 'new',
    ...(validUntil ? { validUntil } : {}),
  });
  const tile = await uploadContent(ctx, uploadId, bytes);
  return { id, fileId: tile.id, linkId: tile.linkId };
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('WGA');
  unitB = await createUnit('WGB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
  clearGrantCache();
  const department = await createDepartment(await sa(), newId(), { code: `G${tag}`.toUpperCase().slice(0, 10), name: `Akte ${tag}` });
  departmentA = (await setUnitDepartment(await sa(), unitA, department.id, true)).inUnit?.unitDepartmentId as string;
  departmentB = (await setUnitDepartment(await sa(), unitB, department.id, true)).inUnit?.unitDepartmentId as string;
  for (const row of await system((tx) =>
    tx.masterValue.findMany({
      where: { listKey: 'document-type', unitId: null, documentType: { personnel: true } },
      select: { id: true, code: true },
    }),
  ))
    types[row.code] = row.id;
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('review 05 fixes, the personnel file: reported points (F-20, F-34)', () => {
  it('F-34: the viewer of an internal document writes the opening to the access log', async () => {
    const employee = await createEmployee(await sa(), newId(), person());
    const doc = await documentOf(employee.id, 'arbeitsvertrag', 'INTERNAL');
    const count = async () =>
      (
        await ownerQuery<{ n: number }>(
          pool,
          `SELECT count(*)::int AS n FROM audit.sensitive_access WHERE entity_type = 'PersonnelDocument' AND entity_id = $1 AND field_key = 'hr.file.internal'`,
          [doc.id],
        )
      )[0]?.n ?? 0;
    const before = await count();
    await fileDetail(await sa(), doc.fileId);
    expect((await count()) - before).toBe(1);
  });

  it('F-34: a removed document keeps its history for who could read it', async () => {
    const employee = await createEmployee(await sa(), newId(), person());
    const doc = await documentOf(employee.id, 'arbeitsvertrag', 'EMPLOYEE_VISIBLE');
    await removeFromRecord(await sa(), doc.fileId, doc.linkId);
    const removed = await system((tx) => tx.personnelDocument.findUniqueOrThrow({ where: { id: doc.id }, select: { removedAt: true } }));
    expect(removed.removedAt).not.toBeNull();
    expect((await historyOf(await sa(), 'PersonnelDocument', doc.id)).length).toBeGreaterThan(0);
  });

  it('F-34: a document whose file never arrived is removed a day later by the clean-up', async () => {
    const employee = await createEmployee(await sa(), newId(), person());
    const id = newId();
    await createPersonnelDocument(await sa(), employee.id, id, { documentTypeId: types.arbeitsvertrag as string, visibility: 'INTERNAL' });
    await cleanupUploads(new Date(Date.now() + 3_600_000));
    const early = await system((tx) => tx.personnelDocument.findUniqueOrThrow({ where: { id }, select: { removedAt: true } }));
    expect(early.removedAt).toBeNull();
    await cleanupUploads(new Date(Date.now() + 25 * 3_600_000));
    const late = await system((tx) => tx.personnelDocument.findUniqueOrThrow({ where: { id }, select: { removedAt: true } }));
    expect(late.removedAt).not.toBeNull();
  });

  it('F-34: the file of a personnel document is not in search', async () => {
    const employee = await createEmployee(await sa(), newId(), person());
    const doc = await documentOf(employee.id, 'abmahnung', 'INTERNAL');
    await indexSearch();
    const rows = await ownerQuery<{ n: number }>(pool, `SELECT count(*)::int AS n FROM search_documents WHERE entity_id = $1`, [
      doc.fileId,
    ]);
    expect(rows[0]?.n).toBe(0);
  });

  it("F-34: another hotel's director does not get the personnel file tab", async () => {
    const employee = await createEmployee(await sa(), newId(), person());
    await addAssignment(await sa(), employee.id, newId(), {
      unitId: unitB,
      unitDepartmentId: departmentB,
      functionValueId: functionId,
      effectiveFrom: dayFromToday(-10),
    });
    expect((await getEmployee(await buildAuthContext(directorB), employee.id)).may.personnelFile).toBe(false);
    expect((await getEmployee(await sa(), employee.id)).may.personnelFile).toBe(true);
    // Review 06, F-26: a reader of two hotels, director of B who also works in A (the person's home): the
    // directorship in B gives nothing in A, and the employee profile in A does not open the file either.
    const twoHotels = await readerOfTwoHotels(unitB, unitA);
    clearGrantCache();
    expect(
      await getEmployee(await buildAuthContext(twoHotels), employee.id).then(
        (d) => d.may.personnelFile,
        () => 'NOT_FOUND',
      ),
    ).not.toBe(true);
  });

  it('F-20: a validity reminder of a document marked for the person goes to them and to who manages the file, with a link', async () => {
    const validity = await system((tx) =>
      tx.documentType.findFirst({
        where: { personnel: true, validityDateMode: { not: 'NONE' }, value: { unitId: null } },
        select: { valueId: true, value: { select: { code: true } } },
      }),
    );
    if (!validity) throw new Error('setup: no personnel type with a validity date');
    types[validity.value.code] = validity.valueId;
    const employee = await createEmployee(await sa(), newId(), person());
    const account = await createUser();
    await assignRole(account, 'EMP', unitA);
    await system((tx) => tx.user.update({ where: { id: account }, data: { employeeId: employee.id } }));
    const doc = await documentOf(employee.id, validity.value.code, 'EMPLOYEE_VISIBLE', dayFromToday(30));
    const [row] = await ownerQuery<{ id: string; unit_id: string; purpose: string; anchor_at: Date; recipient_user_id: string }>(
      pool,
      `SELECT id, unit_id, purpose, anchor_at, recipient_user_id FROM reminders WHERE entity_type = 'File' AND entity_id = $1 AND state = 'SCHEDULED' ORDER BY fire_at LIMIT 1`,
      [doc.fileId],
    );
    expect(row?.recipient_user_id).toBe(account);
    const result = await system((tx) =>
      FILE_REMINDERS.check(
        tx,
        {
          id: row?.id ?? '',
          unitId: row?.unit_id ?? '',
          entityType: 'File',
          entityId: doc.fileId,
          purpose: row?.purpose ?? '',
          anchorAt: new Date(row?.anchor_at ?? 0),
          recipientUserId: row?.recipient_user_id ?? '',
        },
        new Date(),
      ),
    );
    expect(result).toMatchObject({
      params: { href: '/documents' },
      also: { holders: { right: 'hr.personnel_file_manage', unitId: unitA } },
      alsoParams: { href: `/admin/employees/${employee.id}?tab=file` },
    });
    expect(await answer(fileDetail(await buildAuthContext(account), doc.fileId))).toBe('ok');
  });
});
