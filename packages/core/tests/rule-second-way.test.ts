// Rule X-21 (review 05 fixes, docs/plans/review-05-fixes.md): a change that has a proper way (a service
// with its rules) and a second way to the same rows runs the same checks on both. Each row below names a
// change, its ways, and what must hold after each. Review 05 found that most of its findings were such a
// second way (F-02, F-04, F-05, F-07, F-10, F-11, F-19). A new second way adds its row here (AGENT.md §4).
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  announceUpload,
  AppError,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createMasterValue,
  createPersonnelDocument,
  createTask,
  deactivateAccount,
  deactivateNow,
  linkAccount,
  startRepresentation,
  takeOverTask,
  updateTask,
  disconnectDb,
  fileDetail,
  newId,
  removeFromRecord,
  setDocumentTypeRules,
  setExitDate,
  setUnitDepartment,
  updateFile,
  updatePersonnelDocument,
  uploadContent,
  type CreateEmployeeInput,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const pool = ownerPool();
const tag = Date.now().toString(36).slice(-5);
let unit: string;
let superAdmin: string;
let director: string;
let departmentId: string;
let functionId: string;
const types: Record<string, string> = {};
const as = (userId: string) => buildAuthContext(userId);
let counter = 0;
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `X21-${tag}-${(counter += 1)}`,
  firstName: 'Xena',
  lastName: `Zweiter Weg ${counter}`,
  email: `xena-${newId()}@example.test`,
  phone: '+49 331 555 2121',
  entryDate: dayFromToday(-200),
  unitId: unit,
  unitDepartmentId: departmentId,
  functionValueId: functionId,
  ...overrides,
});

/** A personnel document with a file, filed by the Super Admin. */
async function documentOf(employeeId: string, type: string, visibility: 'EMPLOYEE_VISIBLE' | 'INTERNAL') {
  const id = newId();
  await createPersonnelDocument(await as(superAdmin), employeeId, id, { documentTypeId: types[type] as string, visibility });
  const bytes = Buffer.from(`%PDF-1.7\n% ${tag} ${newId()}\n%%EOF\n`);
  const uploadId = newId();
  const ctx = await as(superAdmin);
  await announceUpload(ctx, uploadId, {
    fileName: `${type}.pdf`,
    sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    target: { recordType: 'PersonnelDocument', recordId: id, purpose: 'file' },
    documentTypeId: types[type] as string,
    onDuplicate: 'new',
  });
  const tile = await uploadContent(ctx, uploadId, bytes);
  return { id, fileId: tile.id, linkId: tile.linkId };
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unit = await createUnit('WXA');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unit);
  clearGrantCache();
  const department = await createDepartment(await as(superAdmin), newId(), {
    code: `X${tag}`.toUpperCase().slice(0, 10),
    name: `Zweiter Weg ${tag}`,
  });
  departmentId = (await setUnitDepartment(await as(director), unit, department.id, true)).inUnit?.unitDepartmentId as string;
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

describe('X-21: a second way runs what the first way runs', () => {
  it('a formal warning: the personnel service and the file viewer refuse its subject alike (F-04)', async () => {
    // The subject is a hotel director who is also an employee of the hotel; the warning is marked for them.
    const employee = await createEmployee(await as(director), newId(), person());
    await system((tx) => tx.user.update({ where: { id: director }, data: { employeeId: employee.id } }));
    clearGrantCache();
    const warning = await documentOf(employee.id, 'abmahnung', 'EMPLOYEE_VISIBLE');
    const first = await answer(updatePersonnelDocument(await as(director), warning.id, { version: 1, visibility: 'INTERNAL' }));
    const second = await answer(removeFromRecord(await as(director), warning.fileId, warning.linkId));
    expect(first).not.toBe('ok');
    expect(second).not.toBe('ok');
    expect((await fileDetail(await as(superAdmin), warning.fileId)).id).toBe(warning.fileId);
    await system((tx) => tx.user.update({ where: { id: director }, data: { employeeId: null } }));
  });

  it('deactivation: "deactivate now" and an exit date whose deactivation day has passed need the same right (F-07)', async () => {
    const employee = await createEmployee(await as(director), newId(), person());
    const first = await answer(deactivateNow(await as(director), employee.id, { version: employee.version, reason: 'Sofort' }));
    const second = await answer(
      setExitDate(await as(director), employee.id, { version: employee.version, exitDate: dayFromToday(-30), reason: 'Nachgetragen' }),
    );
    expect([first, second]).toEqual(['PERMISSION_DENIED', 'PERMISSION_DENIED']);
  });

  it('the marks of a document type: a hotel director changes them neither on a central type nor on the hotel own type (F-05)', async () => {
    const local = await createMasterValue(await as(director), newId(), {
      listKey: 'document-type',
      label: `Eigene Art ${tag}`,
      unitId: unit,
      centralMappingId: types['personalunterlage-sonstige'] as string,
    });
    const onLocal = await answer(setDocumentTypeRules(await as(director), local.id, { validity: 'NONE', personnel: true, version: 0 }));
    const onCentral = await answer(
      setDocumentTypeRules(await as(director), types.abmahnung as string, { validity: 'NONE', sensitivity: 'NORMAL', version: 1 }),
    );
    expect(onLocal).toBe('PERMISSION_DENIED');
    expect(onCentral).not.toBe('ok');
  });

  /** A person with an account in the hotel and a representation by a colleague, started by the Super Admin. */
  async function represented(role: 'LA' | 'EMP' = 'LA') {
    const employee = await createEmployee(await as(director), newId(), person());
    const principal = await createUser();
    await assignRole(principal, role, unit);
    await linkAccount(await as(superAdmin), employee.id, { version: employee.version, userId: principal });
    const substitute = await createUser();
    await assignRole(substitute, 'EMP', unit);
    clearGrantCache();
    const representationId = newId();
    await startRepresentation(await as(superAdmin), representationId, {
      employeeId: employee.id,
      substituteUserId: substitute,
      startsAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    });
    return { employee, principal, substitute, representationId };
  }

  it('the end of a representation: offboarding and the Users page end it alike, with the summary (F-10)', async () => {
    const summaries = (userId: string) => system((tx) => tx.returnSummary.count({ where: { userId } }));
    const ends: string[] = [];
    for (const way of ['offboarding', 'users page'] as const) {
      const { employee, principal, substitute, representationId } = await represented();
      const task = await createTask(await as(director), newId(), {
        unitId: unit,
        title: `X21 ${way} ${tag}`,
        assigneeUserId: principal,
        dueOn: dayFromToday(3),
      });
      clearGrantCache();
      await takeOverTask(await as(substitute), representationId, task.id);
      if (way === 'offboarding') {
        const current = await system((tx) => tx.employee.findUniqueOrThrow({ where: { id: employee.id }, select: { version: true } }));
        await deactivateNow(await as(superAdmin), employee.id, { version: current.version, reason: 'X-21' });
      } else {
        await deactivateAccount(await as(superAdmin), principal, { reason: 'X-21' });
      }
      const row = await system((tx) => tx.representation.findUniqueOrThrow({ where: { id: representationId }, select: { status: true } }));
      ends.push(`${row.status}/${await summaries(principal)}`);
    }
    expect(ends).toEqual(['ENDED/1', 'ENDED/1']);
  });

  it('a new responsible person: changing it and taking the task over refuse the reviewer alike (F-11)', async () => {
    const { principal, substitute, representationId } = await represented();
    const task = await createTask(await as(director), newId(), {
      unitId: unit,
      title: `X21 Prüfung ${tag}`,
      assigneeUserId: principal,
      dueOn: dayFromToday(3),
      reviewRequired: true,
      reviewerUserId: substitute,
    });
    const first = await answer(updateTask(await as(director), task.id, { version: task.version, assigneeUserId: substitute }));
    const second = await answer(takeOverTask(await as(substitute), representationId, task.id));
    expect(first).not.toBe('ok');
    expect(second).not.toBe('ok');
  });

  it('the type of a personnel document: the personnel service and the file viewer refuse a warning alike (F-19)', async () => {
    const employee = await createEmployee(await as(director), newId(), person());
    const doc = await documentOf(employee.id, 'arbeitsvertrag', 'EMPLOYEE_VISIBLE');
    const row = await system((tx) => tx.personnelDocument.findUniqueOrThrow({ where: { id: doc.id }, select: { version: true } }));
    const file = await system((tx) => tx.file.findUniqueOrThrow({ where: { id: doc.fileId }, select: { version: true } }));
    const first = await answer(
      updatePersonnelDocument(await as(director), doc.id, { version: row.version, documentTypeId: types.abmahnung }),
    );
    const second = await answer(updateFile(await as(director), doc.fileId, { version: file.version, documentTypeId: types.abmahnung }));
    expect([first, second]).toEqual(['PERMISSION_DENIED', 'PERMISSION_DENIED']);
  });
});
