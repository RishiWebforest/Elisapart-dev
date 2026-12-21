// Review 06 fixes, part 3 (docs/plans/review-06-fixes.md): the points of F-16 and F-18 the review only
// reported, each shown by a test before its fix, as the plan asks. A point that does not reproduce is
// written down in the plan's status block and not changed.
import { createHash } from 'node:crypto';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  announceUpload,
  AppError,
  askToConfirm,
  buildAuthContext,
  changeOwnBank,
  changeSalary,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createPersonnelDocument,
  deactivateNow,
  grantRight,
  assignRole as assignRoleWith,
  reactivateEmployee,
  setFixedSubstitute,
  disconnectDb,
  exportContent,
  getEmployee,
  linkAccount,
  locationChoices,
  newId,
  requestPersonExport,
  runExport,
  setExitDate,
  setUnitDepartment,
  updateEmployee,
  updatePersonnelDocument,
  uploadContent,
  type CreateEmployeeInput,
  type EmployeeDetail,
} from '../src';
import { runLifecycleTick } from '../src/modules/hr/lifecycle.service';
import { runHrTick } from '../src/modules/hr/tick';
import { renderNotification } from '../src/platform/notifications/events';
import { withScope } from '../src/db/scope';
import { stopSenderBoss } from '../src/platform/jobs';
import { scopeOf } from '../src/platform/rights/engine/context';
import { seedCatalogue } from '../src/platform/rights/seed';
import { ownerPool, ownerQuery, scanUploads } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

const day = dayFromToday;
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const pdf = (seed: string) => Buffer.from(`%PDF-1.7\n% ${seed} ${newId()}\n%%EOF\n`);
const tag = Date.now().toString(36).slice(-5);
let unitA: string;
let unitB: string;
let depA: string;
let depB: string;
let functionId: string;
let superAdmin: string;
let directorA: string;
let otherType: string;
let counter = 0;
const as = (userId: string, now?: Date) => buildAuthContext(userId, now ? { now } : {});
const sa = () => as(superAdmin);
const laA = () => as(directorA);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `S6-${tag}-${(counter += 1)}`,
  firstName: 'Sina',
  lastName: `Klein ${counter}`,
  email: `sina-${newId()}@example.test`,
  phone: '+49 331 555 6161',
  entryDate: day(-200),
  unitId: unitA,
  unitDepartmentId: depA,
  functionValueId: functionId,
  ...overrides,
});
const master = (employee: EmployeeDetail) => ({
  employeeNumber: employee.employeeNumber,
  firstName: employee.firstName,
  lastName: employee.lastName,
  email: employee.email,
  phone: employee.phone,
  entryDate: employee.entryDate,
  version: employee.version,
});

async function withAccount(roles: Array<[string, string]>, overrides: Partial<CreateEmployeeInput> = {}) {
  const employee = await createEmployee(await sa(), newId(), person(overrides));
  const userId = await createUser();
  for (const [role, unit] of roles) await assignRole(userId, role, unit);
  await linkAccount(await sa(), employee.id, { version: employee.version, userId });
  clearGrantCache();
  return { id: employee.id, userId };
}

async function upload(ctx: Awaited<ReturnType<typeof sa>>, target: Parameters<typeof announceUpload>[2]['target'], name: string) {
  const bytes = pdf(name);
  const id = newId();
  await announceUpload(ctx, id, { fileName: name, sizeBytes: bytes.length, sha256: sha(bytes), target, onDuplicate: 'new' });
  return uploadContent(ctx, id, bytes);
}

async function documentOf(employeeId: string, name: string) {
  const id = newId();
  await createPersonnelDocument(await sa(), employeeId, id, { documentTypeId: otherType, visibility: 'EMPLOYEE_VISIBLE' });
  const file = await upload(await sa(), { recordType: 'PersonnelDocument', recordId: id, purpose: 'file' }, name);
  await scanUploads();
  return { id, fileId: file.id };
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('XQG');
  unitB = await createUnit('XQH');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  clearGrantCache();
  const department = await createDepartment(await sa(), newId(), { code: `S${tag}`.toUpperCase().slice(0, 10), name: `Klein ${tag}` });
  depA = (await setUnitDepartment(await sa(), unitA, department.id, true)).inUnit?.unitDepartmentId as string;
  depB = (await setUnitDepartment(await sa(), unitB, department.id, true)).inUnit?.unitDepartmentId as string;
  otherType = (
    await system((tx) =>
      tx.masterValue.findFirstOrThrow({
        where: { listKey: 'document-type', unitId: null, code: 'personalunterlage-sonstige' },
        select: { id: true },
      }),
    )
  ).id;
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('review 06 fixes, part 3: the reported points of F-16 and F-18', () => {
  it('F-16: a colleague asked earlier is not asked again for a new version once the document is internal', async () => {
    const employee = await createEmployee(await sa(), newId(), person());
    const doc = await documentOf(employee.id, `Sonstige-${tag}-1.pdf`);
    const colleague = await withAccount([['LA', unitA]]);
    await askToConfirm(await sa(), doc.fileId, { userIds: [colleague.userId] });
    const row = await system((tx) => tx.personnelDocument.findUniqueOrThrow({ where: { id: doc.id }, select: { version: true } }));
    await updatePersonnelDocument(await sa(), doc.id, { version: row.version, visibility: 'INTERNAL' });
    const ctx = await sa();
    const bytes = pdf('v2');
    const id = newId();
    await announceUpload(ctx, id, {
      fileName: `Sonstige-${tag}-1b.pdf`,
      sizeBytes: bytes.length,
      sha256: sha(bytes),
      target: { fileId: doc.fileId },
      onDuplicate: 'new',
    });
    await uploadContent(ctx, id, bytes);
    await scanUploads();
    const pending = await system((tx) =>
      tx.acknowledgment.count({ where: { entityId: doc.fileId, userId: colleague.userId, status: 'PENDING' } }),
    );
    expect(pending).toBe(0);
  });

  it("F-16: a person's export does not name another person's personnel document they were asked to confirm", async () => {
    const employee = await createEmployee(await sa(), newId(), person());
    const title = `Fremdakte-${tag}`;
    const doc = await documentOf(employee.id, `${title}.pdf`);
    const colleague = await withAccount([['LA', unitA]]);
    await askToConfirm(await sa(), doc.fileId, { userIds: [colleague.userId] });
    const exportId = newId();
    await requestPersonExport(await sa(), colleague.userId, exportId, { parts: ['files'], tableFormat: 'CSV', reason: 'Auskunft' });
    await runExport({ jobId: exportId });
    const files = unzipSync(new Uint8Array((await exportContent(await sa(), exportId)).bytes));
    const all = Object.values(files)
      .map((bytes) => strFromU8(bytes))
      .join('\n');
    expect(all).toContain('Lesebest');
    expect(all).not.toContain(title);
  });

  // Review 07, F-13: this leaver loses every right to see the record, so the refusal is "not found". A leaver
  // who keeps the right through a wider role is refused as `INVALID_STATE`: probe P-E4 in review-07-a.test.ts.
  it("F-18: the person's own bank change is refused on a deactivated record they no longer see", async () => {
    const leaver = await withAccount([
      ['EMP', unitA],
      ['EMP', unitB],
    ]);
    await deactivateNow(await sa(), leaver.id, { version: (await getEmployee(await sa(), leaver.id)).version, reason: 'Ausgeschieden' });
    const status = (await system((tx) => tx.user.findUniqueOrThrow({ where: { id: leaver.userId }, select: { status: true } }))).status;
    expect(status).toBe('ACTIVE');
    clearGrantCache();
    expect(
      await answer(changeOwnBank(await as(leaver.userId), newId(), { accountHolder: 'Selbst', iban: 'DE89 3704 0044 0532 0130 00' })),
    ).toBe('NOT_FOUND');
  });

  it('F-18: the exit ends no role in a hotel the person left long before', async () => {
    const p = await withAccount([
      ['EMP', unitA],
      ['EMP', unitB],
    ]);
    // An assignment in B that ended long ago (made directly: the screens do not end one in the past).
    await system((tx) =>
      tx.employeeUnit.create({
        data: {
          id: newId(),
          employeeId: p.id,
          unitId: unitB,
          unitDepartmentId: depB,
          functionValueId: functionId,
          effectiveFrom: new Date(`${day(-190)}T00:00:00Z`),
          effectiveTo: new Date(`${day(-150)}T00:00:00Z`),
          isHome: false,
        },
      }),
    );
    await setExitDate(await sa(), p.id, {
      version: (await getEmployee(await sa(), p.id)).version,
      exitDate: day(-30),
      reason: 'Nachgetragen',
    });
    await runLifecycleTick(new Date(), { only: [p.id] });
    const inB = await system((tx) => tx.roleAssignment.count({ where: { userId: p.userId, scopeUnitId: unitB, endedAt: null } }));
    expect(inB).toBe(1);
  });

  it('F-18: correcting the entry date does not move the first salary without the salary right, and the history says so', async () => {
    const created = await createEmployee(await sa(), newId(), person({ entryDate: day(-200) }));
    await changeSalary(await sa(), created.id, newId(), { effectiveFrom: day(-200), monthlyGrossCents: 290_000 });
    const before = await getEmployee(await laA(), created.id);
    const moved = await answer(updateEmployee(await laA(), created.id, { ...master(before), entryDate: day(-190) }));
    const salaryFrom = (
      await system((tx) => tx.employeeSalary.findFirstOrThrow({ where: { employeeId: created.id }, orderBy: { effectiveFrom: 'asc' } }))
    ).effectiveFrom
      .toISOString()
      .slice(0, 10);
    expect({ moved, salaryFrom }).toEqual({ moved: 'PERMISSION_DENIED', salaryFrom: day(-200) });
    // With the salary right the row moves along, and the history has a line for it.
    const again = await getEmployee(await sa(), created.id);
    await updateEmployee(await sa(), created.id, { ...master(again), entryDate: day(-190) });
    const entries = await system((tx) =>
      tx.auditEntry.findMany({ where: { entityType: 'Employee', entityId: created.id, action: 'UPDATE' }, select: { changes: true } }),
    );
    const lines = entries.filter((entry) =>
      (entry.changes as Array<{ field: string; old: unknown; new: unknown }>).some(
        (change) => change.field === 'salaryFrom' && change.old === day(-200) && change.new === day(-190),
      ),
    ).length;
    expect(lines).toBe(1);
  });

  it('F-16: a payroll certificate type the seed finds by its name gets the code the portal looks for', async () => {
    const ownerUrl = process.env.DATABASE_OWNER_URL;
    if (!ownerUrl) throw new Error('DATABASE_OWNER_URL is not set');
    const pool = ownerPool();
    // A central value of that name made by hand before the type was seeded: it carries a code of its own.
    const [row] = await ownerQuery<{ id: string }>(
      pool,
      `UPDATE master_values SET code = 'handgemacht-${tag}' WHERE list_key = 'document-type' AND unit_id IS NULL AND code = 'lohnbuero-bescheinigung' RETURNING id`,
    );
    try {
      await seedCatalogue(ownerUrl);
      const found = await ownerQuery<{ id: string }>(
        pool,
        `SELECT id FROM master_values WHERE list_key = 'document-type' AND unit_id IS NULL AND code = 'lohnbuero-bescheinigung'`,
      );
      expect(found.map((r) => r.id)).toEqual([row?.id]);
    } finally {
      await ownerQuery(pool, `UPDATE master_values SET code = 'lohnbuero-bescheinigung' WHERE id = $1`, [row?.id]);
      await pool.end();
    }
  });

  it('F-18: the hourly job runs each of its parts even when one fails', async () => {
    const ran: string[] = [];
    const summary = await runHrTick(new Date(), {
      lifecycle: async () => {
        throw new Error('the first part fails');
      },
      representation: async () => {
        ran.push('representation');
        return { representationsEnded: 0 };
      },
      sensitiveGrants: async () => {
        ran.push('sensitiveGrants');
        return { sensitiveReminded: 0 };
      },
    });
    expect(ran).toEqual(['representation', 'sensitiveGrants']);
    expect(summary).toMatchObject({ lifecycleFailed: 'the first part fails', representationsEnded: 0, sensitiveReminded: 0 });
  });

  it('F-18: the salary rows are read through an assignment that runs, is planned or is the home one, not one ended long ago', async () => {
    const created = await createEmployee(await sa(), newId(), person());
    await changeSalary(await sa(), created.id, newId(), { effectiveFrom: day(-200), monthlyGrossCents: 280_000 });
    await system((tx) =>
      tx.employeeUnit.create({
        data: {
          id: newId(),
          employeeId: created.id,
          unitId: unitB,
          unitDepartmentId: depB,
          functionValueId: functionId,
          effectiveFrom: new Date(`${day(-190)}T00:00:00Z`),
          effectiveTo: new Date(`${day(-150)}T00:00:00Z`),
          isHome: false,
        },
      }),
    );
    const readerB = await createUser();
    await assignRole(readerB, 'LA', unitB);
    clearGrantCache();
    const ctxB = await as(readerB);
    const rows = await withScope(scopeOf(ctxB), (tx) => tx.employeeSalary.count({ where: { employeeId: created.id } }));
    const homeRows = await withScope(scopeOf(await laA()), (tx) => tx.employeeSalary.count({ where: { employeeId: created.id } }));
    expect({ leftLongAgo: rows, home: homeRows }).toEqual({ leftLongAgo: 0, home: 1 });
  });

  it('F-26: "Reactivate" brings a deactivated record back for who may, and refuses the rest', async () => {
    const leaver = await createEmployee(await sa(), newId(), person());
    const version = async () => (await getEmployee(await sa(), leaver.id)).version;
    expect(await answer(reactivateEmployee(await sa(), leaver.id, { version: await version(), reason: 'Zurück' }))).toBe('INVALID_STATE');
    await deactivateNow(await sa(), leaver.id, { version: await version(), reason: 'Ausgeschieden' });
    expect(await answer(reactivateEmployee(await laA(), leaver.id, { version: await version(), reason: 'Zurück' }))).toMatch(
      /^(PERMISSION_DENIED|NOT_FOUND)$/,
    );
    expect(await answer(reactivateEmployee(await sa(), leaver.id, { version: await version(), reason: ' ' }))).toBe('VALIDATION_ERROR');
    const back = await reactivateEmployee(await sa(), leaver.id, { version: await version(), reason: 'Zurück' });
    expect([back.status, back.exitDate]).toEqual(['ONBOARDING', null]);
  });

  it('F-26: a fixed substitute from an earlier day withdraws the one planned later (the "overlap" answer is the database\'s last line only)', async () => {
    const principal = await withAccount([['EMP', unitA]]);
    const [s1, s2] = [await createUser(), await createUser()];
    await assignRole(s1, 'EMP', unitA);
    await assignRole(s2, 'EMP', unitA);
    clearGrantCache();
    const input = (substituteUserId: string, from: number) => ({
      employeeId: principal.id,
      substituteUserId,
      validFrom: day(from),
      coversTasksAndApprovals: true,
    });
    const planned = newId();
    await setFixedSubstitute(await sa(), planned, input(s1, 5));
    const earlier = await answer(setFixedSubstitute(await sa(), newId(), input(s2, 3)));
    const first = await system((tx) => tx.fixedSubstitute.findUniqueOrThrow({ where: { id: planned }, select: { withdrawnAt: true } }));
    expect({ earlier, withdrawn: first.withdrawnAt !== null }).toEqual({ earlier: 'ok', withdrawn: true });
  });

  it('F-17: a role with sensitive rights for a time needs the right to give a sensitive right for a time, as a single right does', async () => {
    const fresh = { stepUpAt: new Date() };
    const grantor = await createUser();
    await assignRole(grantor, 'LA', unitA);
    clearGrantCache();
    for (const key of ['admin.rights_manage', 'payroll.export_download', 'payroll.documents_upload'])
      await grantRight(await sa(), fresh, grantor, newId(), {
        permissionKey: key,
        effect: 'GRANT',
        scopeType: 'UNIT',
        scopeUnitId: unitA,
        validTo: day(60),
        reason: 'Vertretung Lohnbüro',
      });
    clearGrantCache();
    // The office account holds the role in this hotel until the day after tomorrow, so it is in the grantor's area.
    const office = await createUser({ kind: 'PAYROLL_OFFICE' });
    await assignRole(office, 'PO', unitA);
    await system((tx) => tx.roleAssignment.updateMany({ where: { userId: office }, data: { validTo: new Date(`${day(2)}T22:00:00Z`) } }));
    clearGrantCache();
    const po = (await system((tx) => tx.role.findUniqueOrThrow({ where: { key: 'PO' }, select: { id: true } }))).id;
    const timed = await answer(
      assignRoleWith(await as(grantor), fresh, office, newId(), {
        roleId: po,
        scopeType: 'UNIT',
        scopeUnitId: unitA,
        validFrom: day(4),
        validTo: day(10),
      }),
    );
    expect(timed).toBe('PERMISSION_DENIED');
  });

  it('F-17: a message about a right names it by its name, not its key', () => {
    const de = renderNotification('account.rights.sensitive-ending', { right: 'hr.salary_view', until: '31.12.2026' }, 'de');
    expect(de.line).not.toContain('hr.salary_view');
    expect(de.line).toContain('31.12.2026');
  });

  it("F-23: the apartments sheet's person picker searches by e-mail too and hands out a part at a time", async () => {
    const hotel = await createUnit('XQN');
    const people: string[] = [];
    for (let n = 0; n < 35; n += 1) {
      const id = await createUser({ email: `picker-${tag}-${n}@example.test` });
      await assignRole(id, 'EMP', hotel);
      people.push(id);
    }
    clearGrantCache();
    const first = await locationChoices(await sa(), hotel);
    // Group-wide accounts of other test files work in every hotel too: page to the end.
    const shown = first.people.map((p) => p.userId);
    for (let cursor = first.nextCursor, n = 0; cursor && n < 100; n += 1) {
      const next = await locationChoices(await sa(), hotel, null, cursor);
      shown.push(...next.people.map((p) => p.userId));
      cursor = next.nextCursor;
    }
    expect({ first: first.people.length, more: first.nextCursor !== null, all: people.every((id) => shown.includes(id)) }).toEqual({
      first: 30,
      more: true,
      all: true,
    });
    const byMail = await locationChoices(await sa(), hotel, `picker-${tag}-7@`);
    expect(byMail.people.map((p) => p.userId)).toEqual([people[7]]);
  });
});
