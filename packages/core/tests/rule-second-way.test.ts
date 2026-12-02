// Rule X-21 (review 05 fixes, docs/plans/review-05-fixes.md): a change that has a proper way (a service
// with its rules) and a second way to the same rows runs the same checks on both. Each row below names a
// change, its ways, and what must hold after each. Review 05 found that most of its findings were such a
// second way (F-02, F-04, F-05, F-07, F-10, F-11, F-19); review 06 found three more (F-01, F-02, F-03).
// A new second way adds its row here (AGENT.md §4).
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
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
    const first = await answer(
      setDocumentTypeRules(await as(superAdmin), local.id, {
        validity: 'NONE',
        personnel: true,
        sensitivity: 'NORMAL',
        version: now.version,
      }),
    );
    const value = await system((tx) => tx.masterValue.findUniqueOrThrow({ where: { id: local.id }, select: { version: true } }));
    const second = await answer(
      reviewMasterValue(await as(superAdmin), local.id, {
        version: value.version,
        outcome: 'MERGE',
        mergeIntoId: types['personalunterlage-sonstige'] as string,
        note: 'X-21',
      }),
    );
    expect([first, second]).toEqual(['INVALID_STATE', 'INVALID_STATE']);
  });

  // Review 06, F-26 (entry condition 4 of review 07): the list of second ways is compared with the code. Every
  // source file that writes role assignments, rights given by hand, department heads, a document type's marks,
  // a personnel document, or deactivates someone must be named here with the rows that cover it. A new file
  // that does any of these fails this test until it has its row.
  const WRITERS: Record<string, string> = {
    'src/modules/access/granting.service.ts':
      'the first way for roles and rights (the rights page); every other way goes through it or has a row',
    'src/modules/access/accounts.service.ts':
      'deactivating an account on the Users page: rows "deactivation" and "the end of a representation"',
    'src/modules/access/support.service.ts':
      'support access gives and ends only its own roles and rights (P-1 to P-8, group-support-view.test.ts)',
    'src/modules/auth/bootstrap.ts': 'the first-admin command, before any account exists',
    'src/modules/hr/departments.service.ts':
      'department heads, and taking a department out: rows "the profiles of a department head", "the heads of a department"',
    'src/modules/hr/heads.ts': 'a head\'s profiles through the first way, ending heads: row "the profiles of a department head"',
    'src/modules/hr/lifecycle.service.ts': 'the exit and "deactivate now": rows "deactivation" (two) and "the end of a representation"',
    'src/modules/hr/personnel.service.ts':
      'the first way for a personnel document: rows "a formal warning", "the type of a personnel document"',
    'src/platform/files/document-types.ts':
      'the first way for a document type\'s marks: rows "the marks of a document type", "the protection of a document"',
    'src/platform/masterdata/masterdata.service.ts': 'a merge moves the records of a value: row "the protection of a document"',
    'src/platform/rights/seed.ts': 'the catalogue seed at deploy (no person acts)',
    'src/testing/factories.ts': 'test factories',
  };
  const WRITES =
    /tx\.(roleAssignment|permissionOverride|departmentHead)\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\b|tx\.documentType\.(create|update|upsert)\b|tx\.personnelDocument\.(create|update|updateMany)\b|status: 'DEACTIVATED'|lifecycleStatus: 'DEACTIVATED'|(UPDATE|INSERT INTO) (role_assignments|permission_overrides|department_heads|personnel_documents|document_types)\b|Prisma\.raw\(use\.table\)/;
  it('every second way is on the list: the files that write these rows are compared with it', () => {
    const root = resolve(import.meta.dirname, '..');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (name === 'generated' || name === 'node_modules') continue;
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith('.ts') && WRITES.test(readFileSync(path, 'utf8'))) files.push(relative(root, path));
      }
    };
    walk(join(root, 'src'));
    expect(files.sort()).toEqual(Object.keys(WRITERS).sort());
  });
});
