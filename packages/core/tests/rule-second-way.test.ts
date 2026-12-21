// Rule X-21 (review 05 fixes, docs/plans/review-05-fixes.md): a change that has a proper way (a service
// with its rules) and a second way to the same rows runs the same checks on both. Each row below names a
// change, its ways, and what must hold after each. Review 05 found that most of its findings were such a
// second way (F-02, F-04, F-05, F-07, F-10, F-11, F-19); review 06 found three more (F-01, F-02, F-03).
// A new second way adds its row here (AGENT.md §4).
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  announceUpload,
  AppError,
  assignRole as giveRole,
  listDepartments,
  setDepartmentActive,
  setDepartmentHead,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createMasterValue,
  reviewMasterValue,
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
import { endRoleAssignment } from '../src/modules/access/granting.service';
import { runLifecycleTick } from '../src/modules/hr/lifecycle.service';
import { endRepresentation, runRepresentationTick } from '../src/modules/hr/representation.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';
import { secondWayWriters, writersOf } from './support/second-way-scan';

const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
/** The answer with its reason: the first detail (`field.code`), else the message (review 07, F-21: exact refusals). */
const exact = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) =>
      error instanceof AppError
        ? `${error.code}:${error.details?.[0] ? `${error.details[0].field}.${error.details[0].code}` : error.message}`
        : code(error),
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
  return { id, fileId: tile.id, linkId: tile.linkId, bytes };
}

/** Announces `bytes` for `target`, as the upload dialog does. */
const announce = async (
  userId: string,
  target: Parameters<typeof announceUpload>[2]['target'],
  bytes: Buffer,
  onDuplicate: 'ask' | 'new',
) =>
  announceUpload(await as(userId), newId(), {
    fileName: 'zweiter-weg.pdf',
    sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    target,
    onDuplicate,
  });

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
    expect([first, second]).toEqual(['PERMISSION_DENIED', 'PERMISSION_DENIED']);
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
    expect(onCentral).toBe('PERMISSION_DENIED');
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

  it('the end of a representation, every way: by hand, the job, the substitute deactivated, either last role ending (review 05 table, review 07 F-07)', async () => {
    const summaries = (userId: string) => system((tx) => tx.returnSummary.count({ where: { userId } }));
    const ends: string[] = [];
    for (const way of ['by hand', 'the job', 'substitute deactivated', "substitute's last role", "person's last role"] as const) {
      const { principal, substitute, representationId } = await represented();
      const task = await createTask(await as(director), newId(), {
        unitId: unit,
        title: `X21 ${way} ${tag}`,
        assigneeUserId: principal,
        dueOn: dayFromToday(3),
      });
      clearGrantCache();
      await takeOverTask(await as(substitute), representationId, task.id);
      const roleOf = async (userId: string) =>
        (
          await system((tx) =>
            tx.roleAssignment.findFirstOrThrow({ where: { userId, scopeUnitId: unit, endedAt: null }, select: { id: true } }),
          )
        ).id;
      if (way === 'by hand') {
        const row = await system((tx) =>
          tx.representation.findUniqueOrThrow({ where: { id: representationId }, select: { version: true } }),
        );
        await endRepresentation(await as(superAdmin), representationId, { version: row.version });
      } else if (way === 'the job') {
        await system((tx) =>
          tx.representation.update({
            where: { id: representationId },
            data: { startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 60_000) },
          }),
        );
        await runRepresentationTick();
      } else if (way === 'substitute deactivated') await deactivateAccount(await as(superAdmin), substitute, { reason: 'X-21' });
      else if (way === "substitute's last role") await endRoleAssignment(await as(superAdmin), substitute, await roleOf(substitute));
      else await endRoleAssignment(await as(superAdmin), principal, await roleOf(principal));
      const row = await system((tx) => tx.representation.findUniqueOrThrow({ where: { id: representationId }, select: { status: true } }));
      ends.push(`${way}: ${row.status}/${await summaries(principal)}`);
    }
    expect(ends).toEqual([
      'by hand: ENDED/1',
      'the job: ENDED/1',
      'substitute deactivated: ENDED/1',
      "substitute's last role: ENDED/1",
      "person's last role: ENDED/1",
    ]);
  });

  it('deactivation: the hourly job and "deactivate now" end the same things (review 05 table, review 07 F-07)', async () => {
    const ends: string[] = [];
    for (const way of ['deactivate now', 'the job'] as const) {
      const employee = await createEmployee(await as(superAdmin), newId(), person());
      const account = await createUser();
      await assignRole(account, 'EMP', unit);
      await linkAccount(await as(superAdmin), employee.id, { version: employee.version, userId: account });
      const version = async () =>
        (await system((tx) => tx.employee.findUniqueOrThrow({ where: { id: employee.id }, select: { version: true } }))).version;
      if (way === 'deactivate now') await deactivateNow(await as(superAdmin), employee.id, { version: await version(), reason: 'X-21' });
      else {
        await setExitDate(await as(superAdmin), employee.id, { version: await version(), exitDate: dayFromToday(-30), reason: 'X-21' });
        await runLifecycleTick(new Date(), { only: [employee.id] });
      }
      const state = await system(async (tx) => ({
        employee: (await tx.employee.findUniqueOrThrow({ where: { id: employee.id }, select: { lifecycleStatus: true } })).lifecycleStatus,
        account: (await tx.user.findUniqueOrThrow({ where: { id: account }, select: { status: true } })).status,
        roles: await tx.roleAssignment.count({ where: { userId: account, endedAt: null } }),
      }));
      ends.push(`${way}: ${state.employee}/${state.account}/${state.roles}`);
    }
    expect(ends).toEqual(['deactivate now: DEACTIVATED/DEACTIVATED/0', 'the job: DEACTIVATED/DEACTIVATED/0']);
  });

  it('a new version of a formal warning: the personnel service and the file viewer refuse its subject alike (review 05 table, review 07 F-07)', async () => {
    const employee = await createEmployee(await as(director), newId(), person());
    await system((tx) => tx.user.update({ where: { id: director }, data: { employeeId: employee.id } }));
    clearGrantCache();
    const warning = await documentOf(employee.id, 'abmahnung', 'EMPLOYEE_VISIBLE');
    const row = await system((tx) => tx.personnelDocument.findUniqueOrThrow({ where: { id: warning.id }, select: { version: true } }));
    const next = Buffer.from(`%PDF-1.7\n% ${tag} v2 ${newId()}\n%%EOF\n`);
    const first = await answer(updatePersonnelDocument(await as(director), warning.id, { version: row.version, visibility: 'INTERNAL' }));
    const second = await answer(announce(director, { fileId: warning.fileId }, next, 'new'));
    // Control: who manages the file may give it a new version.
    const control = await answer(announce(superAdmin, { fileId: warning.fileId }, next, 'new'));
    await system((tx) => tx.user.update({ where: { id: director }, data: { employeeId: null } }));
    // Both refuse: the personnel service by the right, the viewer because the document's place takes no file
    // from its subject (the place is not open to them, FL-3).
    expect([first, second, control]).toEqual(['PERMISSION_DENIED', 'INVALID_STATE', 'ok']);
  });

  it("use the existing file: a personnel document's file is never offered for a task; a task's file is (review 05 table, review 07 F-07)", async () => {
    const employee = await createEmployee(await as(director), newId(), person());
    const doc = await documentOf(employee.id, 'arbeitsvertrag', 'EMPLOYEE_VISIBLE');
    const task = async (title: string) =>
      createTask(await as(superAdmin), newId(), {
        unitId: unit,
        title: `${title} ${tag}`,
        assigneeUserId: director,
        dueOn: dayFromToday(3),
      });
    const offered = await announce(superAdmin, { recordType: 'Task', recordId: (await task('X21 Vertrag')).id }, doc.bytes, 'ask');
    // Control: the same content on another task is offered.
    const bytes = Buffer.from(`%PDF-1.7\n% ${tag} task ${newId()}\n%%EOF\n`);
    const firstTask = await task('X21 erste');
    const uploadId = newId();
    await announceUpload(await as(superAdmin), uploadId, {
      fileName: 'aufgabe.pdf',
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      target: { recordType: 'Task', recordId: firstTask.id },
      onDuplicate: 'new',
    });
    await uploadContent(await as(superAdmin), uploadId, bytes);
    const control = await announce(superAdmin, { recordType: 'Task', recordId: (await task('X21 zweite')).id }, bytes, 'ask');
    expect([offered.status === 'duplicate' ? 'offered' : 'own file', control.status === 'duplicate' ? 'offered' : 'own file']).toEqual([
      'own file',
      'offered',
    ]);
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
    // The task answers that the reviewer cannot be responsible; taking over answers that the task is not open to it.
    expect([first, second]).toEqual(['VALIDATION_ERROR', 'INVALID_STATE']);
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

  it('the profiles of a department head: the rights page and setting a head give them by the same rules (review 06, F-01)', async () => {
    const employee = await createEmployee(await as(superAdmin), newId(), person());
    const account = await createUser();
    await assignRole(account, 'EMP', unit);
    await linkAccount(await as(superAdmin), employee.id, { version: employee.version, userId: account });
    clearGrantCache();
    const dh = await system((tx) => tx.role.findUniqueOrThrow({ where: { key: 'DH' }, select: { id: true } }));
    const first = await answer(
      giveRole(await as(director), { stepUpAt: null }, account, newId(), { roleId: dh.id, scopeType: 'UNIT', scopeUnitId: unit }),
    );
    const set = await setDepartmentHead(await as(director), newId(), {
      unitDepartmentId: departmentId,
      employeeId: employee.id,
      effectiveFrom: dayFromToday(0),
    });
    const given = await system((tx) => tx.roleAssignment.count({ where: { userId: account, source: 'DEPARTMENT_HEAD', endedAt: null } }));
    expect(first).toBe('PERMISSION_DENIED');
    // The second way sets the head and leaves the profile to who may give it.
    expect({ pending: set.profilesPending, given }).toEqual({ pending: true, given: 0 });
    // Control (review 07, F-21): who may give the profiles gives them both ways.
    const other = await createEmployee(await as(superAdmin), newId(), person());
    const otherAccount = await createUser();
    await assignRole(otherAccount, 'EMP', unit);
    await linkAccount(await as(superAdmin), other.id, { version: other.version, userId: otherAccount });
    clearGrantCache();
    const controlDepartment = await createDepartment(await as(superAdmin), newId(), {
      code: `XC${tag}`.toUpperCase().slice(0, 10),
      name: `Kontrolle ${tag}`,
    });
    const controlRow = await setUnitDepartment(await as(superAdmin), unit, controlDepartment.id, true);
    const byHead = await setDepartmentHead(await as(superAdmin), newId(), {
      unitDepartmentId: controlRow.inUnit?.unitDepartmentId as string,
      employeeId: other.id,
      effectiveFrom: dayFromToday(1),
    });
    const givenByHead = await system((tx) =>
      tx.roleAssignment.count({ where: { userId: otherAccount, source: 'DEPARTMENT_HEAD', endedAt: null } }),
    );
    expect({ pending: byHead.profilesPending ?? false, givenByHead }).toEqual({ pending: false, givenByHead: 1 });
  });

  it('the heads of a department: switching it off in the hotel and taking it out of the central list end them alike (review 06, F-03)', async () => {
    const headOf = async (id: string) =>
      (await listDepartments(await as(superAdmin), unit)).items.find((item) => item.id === id)?.inUnit?.head ?? null;
    const ways = [] as (string | null)[];
    for (const way of ['hotel', 'central'] as const) {
      const department = await createDepartment(await as(superAdmin), newId(), {
        code: `Y${way[0]}${tag}`.toUpperCase().slice(0, 10),
        name: `Weg ${way} ${tag}`,
      });
      const row = await setUnitDepartment(await as(superAdmin), unit, department.id, true);
      const head = await createEmployee(await as(superAdmin), newId(), person());
      // The head works in another department of the hotel, so the one headed stays empty and can be switched off.
      await setDepartmentHead(await as(superAdmin), newId(), {
        unitDepartmentId: row.inUnit?.unitDepartmentId as string,
        employeeId: head.id,
        effectiveFrom: dayFromToday(0),
      });
      // Control (review 07, F-21): the head is shown before the department is switched off.
      if (!(await headOf(department.id))) throw new Error(`control: no head shown before ${way}`);
      if (way === 'hotel') await setUnitDepartment(await as(superAdmin), unit, department.id, false);
      else await setDepartmentActive(await as(superAdmin), department.id, { version: row.version, active: false });
      if (way === 'central') await setDepartmentActive(await as(superAdmin), department.id, { version: row.version + 1, active: true });
      await setUnitDepartment(await as(superAdmin), unit, department.id, true);
      ways.push((await headOf(department.id))?.name ?? null);
    }
    expect(ways).toEqual([null, null]);
  });

  it('deactivation: "deactivate now" and any exit date in the past need the same right (review 06, F-02)', async () => {
    const employee = await createEmployee(await as(director), newId(), person());
    const first = await answer(deactivateNow(await as(director), employee.id, { version: employee.version, reason: 'Sofort' }));
    const second = await answer(
      setExitDate(await as(director), employee.id, { version: employee.version, exitDate: dayFromToday(-1), reason: 'Gestern' }),
    );
    expect([first, second]).toEqual(['PERMISSION_DENIED', 'PERMISSION_DENIED']);
  });

  it("the protection of a document: changing a type's marks and merging the type refuse alike while documents use it (review 06, F-07)", async () => {
    const local = await createMasterValue(await as(director), newId(), {
      listKey: 'document-type',
      label: `Hausabmahnung X21 ${tag}`,
      unitId: unit,
      centralMappingId: types['personalunterlage-sonstige'] as string,
    });
    const rules = (await system((tx) => tx.documentType.findUnique({ where: { valueId: local.id }, select: { version: true } }))) ?? {
      version: 0,
    };
    await setDocumentTypeRules(await as(superAdmin), local.id, {
      validity: 'NONE',
      personnel: true,
      sensitivity: 'DISCIPLINARY',
      version: rules.version,
    });
    const employee = await createEmployee(await as(director), newId(), person());
    await documentOf(employee.id, 'personalunterlage-sonstige', 'EMPLOYEE_VISIBLE');
    await system((tx) => tx.personnelDocument.updateMany({ where: { employeeId: employee.id }, data: { documentTypeId: local.id } }));
    const now = await system((tx) => tx.documentType.findUniqueOrThrow({ where: { valueId: local.id }, select: { version: true } }));
    const first = await exact(
      setDocumentTypeRules(await as(superAdmin), local.id, {
        validity: 'NONE',
        personnel: true,
        sensitivity: 'NORMAL',
        version: now.version,
      }),
    );
    const value = await system((tx) => tx.masterValue.findUniqueOrThrow({ where: { id: local.id }, select: { version: true } }));
    const second = await exact(
      reviewMasterValue(await as(superAdmin), local.id, {
        version: value.version,
        outcome: 'MERGE',
        mergeIntoId: types['personalunterlage-sonstige'] as string,
        note: 'X-21',
      }),
    );
    // Review 07, F-21: each for its own reason, not any "invalid state".
    expect([first, second]).toEqual([
      'INVALID_STATE:Documents are filed under this type; its sensitivity stays.',
      'INVALID_STATE:mergeIntoId.other_sensitivity',
    ]);
  });

  // Review 06, F-26 and review 07, F-07 (decision 6): the list of second ways is compared with the code, per
  // function. Every function that writes role assignments, rights given by hand, a role's rights, department
  // heads, representations, file links, document types, personnel documents, shifts or published shifts (review 08,
  // decision 9), clock events, time records, their pauses or statuses (build step 6, part 2), or deactivates someone, must
  // be named here with the rows that cover it. A new function that does any of these fails this test until it
  // has its row. What the scan cannot see is in `tests/support/second-way-scan.ts` and AGENT.md §6.
  const WRITERS: Record<string, string> = {
    // Step 6, part 3, slice 3e: the demos only. Before the roster seed publishes last week as on the Friday before it, the
    // hotel's role assignments are dated back 28 days, so that moment finds the planner's right; no rule of a role changes.
    'scripts/demo-roster.ts#seedDemoRoster': "the demos' roles in the hotel dated back (step 6, part 3; `demo-client-data.test.ts`)",
    'src/modules/access/accounts.service.ts#deactivateAccount': 'the Users page: rows "deactivation", "the end of a representation"',
    'src/modules/access/granting.service.ts#assignRoleTx':
      'the first way for roles (the rights page); setting a head goes through it: row "the profiles of a department head"',
    'src/modules/access/granting.service.ts#endAssignmentTx':
      'the first way to end a role; the last role ending: row "the end of a representation, every way"',
    'src/modules/access/granting.service.ts#grantRightTx': 'the first way for rights given by hand (the rights page)',
    'src/modules/access/granting.service.ts#revokeTx': 'the first way to end a right given by hand (the rights page)',
    'src/modules/access/granting.service.ts#runSensitiveGrantReminders':
      'marks a reminder sent (`expiry_reminder_sent_at`); changes no right',
    'src/modules/access/roles.service.ts#createRole':
      "the first way for a role's rights (the roles page; standard roles are locked by the database)",
    'src/modules/access/roles.service.ts#setRolePermissions':
      "the first way for a role's rights (the roles page; standard roles are locked by the database)",
    'src/modules/access/support.service.ts#closeGrant':
      'support access ends only its own roles and rights (P-1 to P-8, group-support-view.test.ts)',
    'src/modules/access/support.service.ts#grantSupportAccess':
      'support access gives only its own roles and rights (P-1 to P-8, group-support-view.test.ts)',
    'src/modules/auth/bootstrap.ts#bootstrap': 'the first-admin command, before any account exists',
    'src/modules/hr/departments.service.ts#endDepartmentHead':
      'the first way to end a head: rows "the profiles of a department head", "the heads of a department"',
    'src/modules/hr/departments.service.ts#setDepartmentHead': 'the first way for heads: row "the profiles of a department head"',
    'src/modules/hr/heads.ts#endHeads': 'heads ending with the facts: row "the heads of a department"',
    'src/modules/hr/heads.ts#giveHeadProfiles': 'a head\'s profiles through the first way: row "the profiles of a department head"',
    'src/modules/hr/heads.ts#takeHeadProfilesBack': 'a withdrawn head\'s profiles: row "the profiles of a department head"',
    'src/modules/hr/lifecycle.service.ts#deactivate':
      'the exit, "deactivate now" and the job: rows "deactivation" (three), "the end of a representation"',
    'src/modules/hr/personnel.service.ts#insertDocument':
      'the first way for a personnel document: rows "a formal warning", "a new version of a formal warning"',
    'src/modules/hr/personnel.service.ts#onPersonnelFileLinked': 'the place\'s step when its file arrives: row "use the existing file"',
    'src/modules/hr/personnel.service.ts#onPersonnelFileUnlinked': 'the place\'s step when its file leaves: row "a formal warning"',
    'src/modules/hr/personnel.service.ts#removeDocumentsWithoutFile': 'the clean-up of documents whose file never arrived (no person acts)',
    'src/modules/hr/personnel.service.ts#updatePersonnelDocument':
      'the first way: rows "a formal warning", "the type of a personnel document"',
    'src/modules/hr/representation.service.ts#close': 'the one way a representation ends: row "the end of a representation, every way"',
    'src/modules/hr/representation.service.ts#extendRepresentation':
      'the first way to extend (review 06): `review-06-fixes-representation.test.ts`',
    'src/modules/hr/representation.service.ts#runRepresentationTick':
      'the job starts and ends through `close`: row "the end of a representation, every way"',
    'src/modules/hr/representation.service.ts#startRepresentation': 'the first way to start one; the substitute rules (works-in)',
    // Review 08, decision 9 (F-18): the roster's shifts and published shifts; every way of writing a shift runs the
    // drawer's checks (`checkShiftFacts`), "works in this hotel" among them.
    'src/modules/roster/leavers.ts#releaseShiftsOf.run':
      "a leaver's draft shifts removed at the exit, deactivation and an assignment's end: `review-08-fixes.test.ts` (part 1)",
    'src/modules/roster/publication.service.ts#publishOne':
      'the one way a version is published; a leaver\'s draft is left out: `review-08-fixes.test.ts` (part 6, "every way of writing a shift": the leaver\'s draft written before the fix reaches the check)',
    'src/modules/roster/tools.service.ts#applyShiftModel':
      'an applied model runs the drawer\'s checks: `review-09-fixes.test.ts` (part 5, "apply asks works in this hotel": a leaver\'s draft written before the fix), probe P-RX for the rest',
    'src/modules/roster/tools.service.ts#copyShifts':
      'a copy runs the drawer\'s checks: `review-08-fixes.test.ts` (part 6, "every way of writing a shift"; part 3, the clock change)',
    'src/modules/roster/tools.service.ts#undoMassUpdate':
      'undo restores only what its mass change made or changed, in weeks not over: probes P-RE, P-RU',
    'src/modules/roster/week.service.ts#removeShift':
      'the drawer\'s removal (a person who left may lose a shift; nothing to check): `roster-draft.test.ts` ("a removed shift is in the history"), probe P-RD (editing as it is removed)',
    'src/modules/roster/week.service.ts#saveShift':
      'the first way, the drawer: `review-08-fixes.test.ts` (part 6, "every way of writing a shift"), probes P-RL-a, P-RL-b',
    // Build step 6, part 2: presses and statuses. Every way (the reception phone, the own phone, an admin, the minute
    // job) runs the one writer with the same state checks under the person's lock.
    'src/modules/time/clock.service.ts#applyPress.event': "the press's clock event, written inside `applyPress`",
    'src/modules/time/presence-store.ts#endOpenStatus':
      'ends the open status (replaced, ended, work end; one past its end as run out): `time-presence.test.ts` (T-13, T-14, T-17, T-32)',
    'src/modules/time/presence.service.ts#writeStatus':
      'the one writer of a status: the person, an admin and the reception phone, only in service: `time-presence.test.ts` (T-13, T-14, T-33, "at the same moment")',
    // Part 3: what a record version sets off by itself, called only by `writeRecordVersion`, the decision and the
    // minute job's catch-up, under the person's lock.
    'src/modules/time/automatic.ts#correctionFact':
      'the employee-caused MAX fact (T-22, T-36), from `decideCorrection` and `editRecord` only: `time-automatic.test.ts`',
    'src/modules/time/automatic.ts#latenessFacts':
      'the lateness facts and their withdrawal (T-23, T-36), from `writeRecordVersion` only: `time-automatic.test.ts`',
    'src/modules/time/automatic.ts#openAutomaticCorrections':
      'the automatic corrections (T-34), from `writeRecordVersion` and the catch-up `openMissedCorrections`, once per entry: `time-automatic.test.ts`',
    // Part 3: a correction's life; every way runs the same checks under the person's lock, the record's new version
    // through `writeRecordVersion`.
    'src/modules/time/corrections.service.ts#completeCorrection':
      'the person completes an automatic request (T-35): `time-corrections.test.ts`',
    'src/modules/time/corrections.service.ts#decideCorrection':
      'the one decision (T-20 to T-22), the version through `writeRecordVersion`: `time-corrections.test.ts`',
    'src/modules/time/corrections.service.ts#editRecord':
      "the admin's change (T-24), a correction decided in the same step, the version through `writeRecordVersion`: `time-corrections.test.ts`",
    'src/modules/time/corrections.service.ts#requestCorrection': 'the person asks (T-18): `time-corrections.test.ts`',
    'src/modules/time/corrections.service.ts#withdrawCorrection': 'the person withdraws (T-19): `time-corrections.test.ts`',
    // Part 3 (X-21): every version of a record, whoever writes it (a press through `applyPress`, an approved correction,
    // an admin's change), with the minutes, the lateness and the closing department worked out the same way.
    // Review 11 F-16: from `writeRecordVersion` only, when a version moves the record to another department.
    'src/modules/time/records.ts#moveCorrections':
      "the record's pending corrections and their My Approvals requests follow its department (F-16): probe P11-15 (`review-11-corrections.test.ts`)",
    'src/modules/time/records.ts#writeRecordVersion':
      'the one writer of a record version: presses (`clock`, `clockOwn`, `closeStaleSession` through `applyPress`): `time-clock.test.ts`, `time-presence.test.ts` (T-7, T-12, T-17, "at the same moment"), `time-records.test.ts` (X-21)',
    // Part 4 (T-26): the phone's offline presses. An applied one goes through `applyPress`; a refused one is kept as a
    // conflict event (no version) and opens the portal's correction of its day, under the person's lock.
    'src/modules/time/sync.service.ts#openConflictCorrections':
      "the offline conflict's correction (P4-4, P4-5), once per person and record or missing day, an open one joined: `time-sync.test.ts`",
    'src/modules/time/sync.service.ts#syncPerson.conflict':
      'a refused offline press kept as a conflict event, writing no version (P4-6): `time-sync.test.ts`',
    'src/modules/time/tick.ts#endRanOutStatuses': 'the minute job writes a status past its end as run out (T-32); it changes nothing else',
    'src/platform/files/attach.ts#attachFile': 'the one way a file joins a record (X-20): row "use the existing file"',
    'src/platform/files/attach.ts#detachLink': 'the one way a file leaves a record (X-20): row "a formal warning"',
    'src/platform/files/document-types.ts#setDocumentTypeRules':
      'the first way for a type\'s marks: rows "the marks of a document type", "the protection of a document"',
    'src/platform/masterdata/masterdata.service.ts#reviewMasterValue':
      'a merge moves the records of a value: row "the protection of a document"',
    'src/platform/rights/seed.ts#seedCatalogue': 'the catalogue seed at deploy (no person acts)',
    'src/testing/factories.ts#assignRole': 'test factories',
  };
  it('every second way is on the list: the functions that write these rows are compared with it', () => {
    expect(secondWayWriters(resolve(import.meta.dirname, '..'), ['src', 'scripts'])).toEqual(Object.keys(WRITERS).sort());
  });

  it('the scan sees the usual ways of writing these rows, and not a read (review 07, F-07)', () => {
    const samples: Record<string, string> = {
      plain: 'async function a(tx) { await tx.roleAssignment.create({ data: {} }); }',
      'another client name': 'async function a(t) { await t.roleAssignment.create({ data: {} }); }',
      'the client function': 'async function a() { await db().permissionOverride.updateMany({ where: {}, data: {} }); }',
      nested: 'async function a(tx) { await tx.user.update({ where: { id }, data: { roleAssignments: { create: { roleId } } } }); }',
      'documentType.updateMany': 'async function a(tx) { await tx.documentType.updateMany({ where: {}, data: {} }); }',
      'personnelDocument.upsert': 'async function a(tx) { await tx.personnelDocument.upsert({ where: {}, create: {}, update: {} }); }',
      'quoted SQL': 'async function a(tx) { await tx.$executeRaw`UPDATE "role_assignments" SET ended_at = now()`; }',
      'lower-case SQL': "async function a(tx) { await tx.$executeRawUnsafe('update role_assignments set ended_at = now()'); }",
      'SQL across lines': 'async function a(tx) { await tx.$executeRaw`UPDATE\n    department_heads\n  SET effective_to = now()`; }',
      'a status from a constant':
        'async function a(tx) { await tx.user.update({ where: { id }, data: { status: UserStatus.DEACTIVATED } }); }',
      'rolePermission.createMany': 'async function a(tx) { await tx.rolePermission.createMany({ data: [] }); }',
      'representation.create': 'async function a(tx) { await tx.representation.create({ data: {} }); }',
      'fileLink.update': 'const a = async (tx) => { await tx.fileLink.update({ where: { id }, data: {} }); };',
    };
    for (const [name, text] of Object.entries(samples)) expect(writersOf('sample.ts', text), name).toEqual(['a']);
    // Controls: reads, and a deactivated status asked for in a filter, are no writes.
    const reads = [
      'async function a(tx) { await tx.roleAssignment.findMany({ where: { endedAt: null } }); }',
      "async function a(tx) { await tx.user.findMany({ where: { status: 'DEACTIVATED' } }); }",
      'async function a(tx) { await tx.$queryRaw`SELECT 1 FROM role_assignments WHERE id = ${id}`; }',
    ];
    for (const text of reads) expect(writersOf('sample.ts', text), text).toEqual([]);
  });
});
