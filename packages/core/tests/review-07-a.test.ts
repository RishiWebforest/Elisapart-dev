// Review 07, probes of file A (docs/reviews/2026-12-02-review-07-review-06-fixes.md, appendix): each probe
// states the correct behaviour and is marked as an expected failure until its fix (review 07 decision 10).
// P-H1, P-E1 to P-E4, P-R1, P-L1. Each prints one observation line (PROBE_LOG=1) and checks a control first
// ("control ..."), so a failed set-up is not mistaken for the defect.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  assignRole as giveRole,
  buildAuthContext,
  changeOwnBank,
  clearGrantCache,
  createDepartment,
  createEmployee,
  deactivateAccount,
  deactivateNow,
  disconnectDb,
  endDepartmentHead,
  getEmployee,
  grantRight,
  listDepartments,
  locationChoices,
  newId,
  setDepartmentHead,
  setExitDate,
  setUnitDepartment,
  type CreateEmployeeInput,
} from '../src';
import { endRoleAssignment } from '../src/modules/access/granting.service';
import { runLifecycleTick } from '../src/modules/hr/lifecycle.service';
import { berlinDate } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => {
  if (error instanceof AppError) {
    const details = error.details?.map((d) => `${d.field}.${d.code}`).join(',');
    return details ? `${error.code}:${details}` : error.code;
  }
  const e = error as { name?: string; code?: string; message?: string };
  const db = e.message?.match(/Code: `(\w+)`. Message: `([^`]*)`/);
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : (e.message ?? String(error)).slice(0, 200)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const fresh = { stepUpAt: new Date() };
const tag = Date.now().toString(36).slice(-5);
const today = () => berlinDate(new Date());
const day = dayFromToday;

let unitA: string; // ZUK
let unitB: string; // ZUL
let depA: string;
let functionId: string;
let superAdmin: string;
let counter = 0;
const sa = () => as(superAdmin);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `ZU7-${tag}-${(counter += 1)}`,
  firstName: 'Probe',
  lastName: `Sieben A ${counter}`,
  email: `zu7-${newId()}@example.test`,
  phone: '+49 331 555 9700',
  entryDate: day(-200),
  unitId: unitA,
  unitDepartmentId: depA,
  functionValueId: functionId,
  ...overrides,
});
let depCounter = 0;
async function department(unitId: string): Promise<{ departmentId: string; unitDepartmentId: string }> {
  depCounter += 1;
  const made = await createDepartment(await sa(), newId(), {
    code: `U${depCounter}${tag}`.toUpperCase().slice(0, 10),
    name: `Abteilung U${depCounter} ${tag}`,
  });
  const row = await setUnitDepartment(await sa(), unitId, made.id, true);
  const unitDepartmentId = row.inUnit?.unitDepartmentId;
  if (!unitDepartmentId) throw new Error('setup: department not switched on');
  return { departmentId: made.id, unitDepartmentId };
}
async function link(userId: string, employeeId: string) {
  await system((tx) => tx.user.update({ where: { id: userId }, data: { employeeId } }));
  clearGrantCache();
}
async function grant(userId: string, key: string, unitId: string) {
  await grantRight(await sa(), fresh, userId, newId(), {
    permissionKey: key,
    effect: 'GRANT',
    scopeType: 'UNIT',
    scopeUnitId: unitId,
    recordScope: 'ALL',
    validTo: day(20),
    reason: 'Review 07 probe',
  });
  clearGrantCache();
}
async function employeeWithAccount(overrides: Partial<CreateEmployeeInput>, roles: [string, string | undefined][]) {
  const made = await createEmployee(await sa(), newId(), person(overrides));
  const userId = await createUser();
  for (const [role, unitId] of roles) await assignRole(userId, role, unitId);
  await link(userId, made.id);
  return { id: made.id, userId };
}
const holdsIn = async (userId: string, key: string, unitId: string) => Boolean((await as(userId)).grants.units.get(unitId)?.get(key));
const employeeVersion = async (id: string) =>
  (await system((tx) => tx.employee.findUniqueOrThrow({ where: { id }, select: { version: true } }))).version;
const accountStatus = async (id: string) =>
  (await system((tx) => tx.user.findUniqueOrThrow({ where: { id }, select: { status: true } }))).status;
async function rolesOf(userId: string, unitId?: string) {
  const rows = await system((tx) =>
    tx.roleAssignment.findMany({
      where: { userId, ...(unitId ? { scopeUnitId: unitId } : {}) },
      select: { id: true, source: true, sourceId: true, endedAt: true, validTo: true, scopeUnitId: true, role: { select: { key: true } } },
      orderBy: { createdAt: 'asc' },
    }),
  );
  const now = new Date();
  return rows.map((r) => ({
    id: r.id,
    role: r.role.key,
    unit: r.scopeUnitId === unitA ? 'A' : r.scopeUnitId === unitB ? 'B' : (r.scopeUnitId ?? 'group'),
    source: r.source,
    sourceId: r.sourceId,
    endedAt: r.endedAt,
    running: (r.endedAt === null || r.endedAt > now) && (r.validTo === null || r.validTo > now),
  }));
}
const roleLine = (rows: Awaited<ReturnType<typeof rolesOf>>) =>
  rows.map((r) => `${r.role}@${r.unit}:${r.source}${r.running ? (r.endedAt ? '(ends later)' : '') : '(ended)'}`).join(',') || 'none';
async function headOf(unitId: string, departmentId: string) {
  return (await listDepartments(await sa(), unitId)).items.find((item) => item.id === departmentId)?.inUnit?.head ?? null;
}
/** An IBAN with correct check digits (ISO 13616). */
function ibanFor(country: string, bban: string): string {
  const digits = `${bban}${country}00`.replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
  let rest = 0;
  for (const digit of digits) rest = (rest * 10 + Number(digit)) % 97;
  return `${country}${String(98 - rest).padStart(2, '0')}${bban}`;
}
const iban = (n: number) => ibanFor('DE', `37040044${String(n).padStart(10, '0')}`);
/** An assignment of the employee to hotel B, made directly (the screens do not end one in the past). */
async function assignmentInB(employeeId: string, from: string, to: string | null) {
  const unitDepartmentId = (
    await system((tx) => tx.unitDepartment.findFirstOrThrow({ where: { unitId: unitB, active: true }, select: { id: true } }))
  ).id;
  await system((tx) =>
    tx.employeeUnit.create({
      data: {
        id: newId(),
        employeeId,
        unitId: unitB,
        unitDepartmentId,
        functionValueId: functionId,
        effectiveFrom: new Date(`${from}T00:00:00Z`),
        effectiveTo: to ? new Date(`${to}T00:00:00Z`) : null,
        isHome: false,
      },
    }),
  );
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('ZUK');
  unitB = await createUnit('ZUL');
  const central = await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }));
  if (!central) await createUnit('ZUY', 'CENTRAL');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  depA = (await department(unitA)).unitDepartmentId;
  await department(unitB);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

// ── P-H1 ─────────────────────────────────────────────────────────────────

describe('P-H1 two heads of one person, one withdrawn', () => {
  const setUp = async () => {
    // Works in A (home), the account holds only a role in B.
    const p = await employeeWithAccount({}, [['EMP', unitB]]);
    const x = await department(unitA);
    const headA = newId();
    await setDepartmentHead(await sa(), headA, { unitDepartmentId: x.unitDepartmentId, employeeId: p.id, effectiveFrom: today() });
    return { p, x, headA };
  };
  // KNOWN-ISSUE: review 07, F-03 (P-H1)
  it.fails('P-H1 head A of X and head B of Y from today; head A withdrawn on its first day', async () => {
    // Control: one head only; its withdrawal takes the two profiles back.
    const c = await setUp();
    const cGiven = (await rolesOf(c.p.userId, unitA)).filter((r) => r.source === 'DEPARTMENT_HEAD' && r.running);
    const cSet = await headOf(unitA, c.x.departmentId);
    const cWithdraw = await answer(endDepartmentHead(await sa(), c.headA, { version: cSet?.version ?? 0, effectiveTo: today() }));
    const cLeft = (await rolesOf(c.p.userId, unitA)).filter((r) => r.source === 'DEPARTMENT_HEAD' && r.running);
    const control = `control one head: given=${cGiven.map((r) => r.role).join(',')} withdraw=${cWithdraw} left from head=${cLeft.length}`;

    // Probe.
    const { p, x, headA } = await setUp();
    const afterA = await rolesOf(p.userId, unitA);
    const y = await department(unitA);
    const headB = newId();
    const jobsBefore = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'event' = 'hr.department.head-profiles' AND data::text LIKE '%' || $1 || '%'`,
      [headB],
    );
    const setB = await answer(
      setDepartmentHead(await sa(), headB, { unitDepartmentId: y.unitDepartmentId, employeeId: p.id, effectiveFrom: today() }),
    );
    const afterB = await rolesOf(p.userId, unitA);
    const shownA = await headOf(unitA, x.departmentId);
    const withdraw = await answer(endDepartmentHead(await sa(), headA, { version: shownA?.version ?? 0, effectiveTo: today() }));
    clearGrantCache();
    const after = await rolesOf(p.userId, unitA);
    const shownB = await headOf(unitA, y.departmentId);
    const jobsAfter = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'event' = 'hr.department.head-profiles' AND data::text LIKE '%' || $1 || '%'`,
      [headB],
    );
    const asked = (jobsAfter[0]?.n ?? 0) - (jobsBefore[0]?.n ?? 0);
    const runningDH = after.some((r) => r.role === 'DH' && r.running && r.endedAt === null);
    const runningEMP = after.some((r) => r.role === 'EMP' && r.running && r.endedAt === null);
    const headedB = ((await as(p.userId)).headedDepartments.get(unitA) ?? []).includes(y.unitDepartmentId);
    const obs = `${control} | probe: roles in A after head A=${roleLine(afterA)} setHead B=${setB} roles after head B=${roleLine(afterB)} withdraw A=${withdraw} | head of Y shown=${shownB ? shownB.name : 'none'} headedDepartments has Y=${headedB} roles in A after=${roleLine(after)} runningDH=${runningDH} runningEMP=${runningEMP} head-profiles requests for B=${asked}`;
    out(`P-H1 ${obs}`);
    expect(cGiven.length === 2 && cWithdraw === 'ok' && cLeft.length === 0 && setB === 'ok' && withdraw === 'ok', `control ${obs}`).toBe(
      true,
    );
    expect(shownB !== null && ((runningDH && runningEMP) || asked > 0), `P-H1 ${obs}`).toBe(true);
  });
});

// ── P-E1 ─────────────────────────────────────────────────────────────────

describe('P-E1 an exit beyond the area through a role with a planned end', () => {
  it('P-E1 a director of A sets the exit of P, whose EMP role in B ends in 60 days', async () => {
    const director = await createUser();
    await assignRole(director, 'LA', unitA);
    clearGrantCache();
    await grant(director, 'admin.users_manage', unitA);
    // Control 2: the B role without a planned end.
    const q = await employeeWithAccount({}, [
      ['EMP', unitA],
      ['EMP', unitB],
    ]);
    const controlOpen = await answer(setExitDate(await as(director), q.id, { version: await employeeVersion(q.id), exitDate: day(2) }));
    // Probe.
    const p = await employeeWithAccount({}, [
      ['EMP', unitA],
      ['EMP', unitB],
    ]);
    const bRole = (await rolesOf(p.userId, unitB))[0];
    if (!bRole) throw new Error('setup: no role in B');
    const ended = await answer(endRoleAssignment(await sa(), p.userId, bRole.id, { endOn: day(60), reason: 'Review 07 probe' }));
    clearGrantCache();
    const controlDeactivate = await answer(deactivateAccount(await as(director), p.userId, { reason: 'Review 07 probe' }));
    const set = await answer(setExitDate(await as(director), p.id, { version: await employeeVersion(p.id), exitDate: day(2) }));
    const obs = `director holds users_manage in A=${await holdsIn(director, 'admin.users_manage', unitA)} | endRoleAssignment(B role, ends on +60)=${ended} roles=${roleLine(await rolesOf(p.userId))} | control deactivateAccount(director, P)=${controlDeactivate} setExitDate(director, Q with open B role)=${controlOpen} | setExitDate(director, P, +2)=${set}`;
    out(`P-E1 ${obs}`);
    expect(ended === 'ok' && controlDeactivate !== 'ok' && controlOpen !== 'ok', `control ${obs}`).toBe(true);
    expect(set, `P-E1 ${obs}`).toMatch(/^(PERMISSION_DENIED|NOT_FOUND)/);
  });
});

// ── P-E2 ─────────────────────────────────────────────────────────────────

describe('P-E2 "deactivate now" when an exit date is set for later', () => {
  const setUp = async () => {
    const p = await employeeWithAccount({}, [
      ['EMP', unitA],
      ['EMP', unitB],
    ]);
    await assignmentInB(p.id, day(-50), day(10));
    return p;
  };
  it('P-E2 assignment in B to +10, exit +30, deactivateNow', async () => {
    // Control: no exit date.
    const c = await setUp();
    const cNow = await answer(deactivateNow(await sa(), c.id, { version: await employeeVersion(c.id), reason: 'Review 07 probe' }));
    const cRoles = await rolesOf(c.userId);
    const cAccount = await accountStatus(c.userId);
    // Probe.
    const p = await setUp();
    const exit = await answer(
      setExitDate(await sa(), p.id, { version: await employeeVersion(p.id), exitDate: day(30), reason: 'Review 07 probe' }),
    );
    const now = await answer(deactivateNow(await sa(), p.id, { version: await employeeVersion(p.id), reason: 'Review 07 probe' }));
    const roles = await rolesOf(p.userId);
    const account = await accountStatus(p.userId);
    const runningInB = roles.filter((r) => r.unit === 'B' && r.running);
    const obs = `control (no exit date): deactivateNow=${cNow} roles=${roleLine(cRoles)} account=${cAccount} | probe: setExitDate(+30)=${exit} deactivateNow=${now} roles=${roleLine(roles)} account=${account}`;
    out(`P-E2 ${obs}`);
    expect(
      cNow === 'ok' && !cRoles.some((r) => r.unit === 'B' && r.running) && cAccount === 'DEACTIVATED' && exit === 'ok' && now === 'ok',
      `control ${obs}`,
    ).toBe(true);
    expect({ runningInB: runningInB.length, account }, `P-E2 ${obs}`).toEqual({ runningInB: 0, account: 'DEACTIVATED' });
  });
});

// ── P-E3 ─────────────────────────────────────────────────────────────────

describe('P-E3 a hotel left shortly before the exit', () => {
  // Review 07 fixes, decision 2: a role given in a hotel after the person's assignment there ended stays (it
  // was given again on purpose). The probe's role in B is therefore dated from the start of the assignment
  // there, as it would be when given with it; `givenAfterEnd` keeps today's date for the second control.
  const run = async (bTo: string, givenAfterEnd = false) => {
    const p = await employeeWithAccount({}, [
      ['EMP', unitA],
      ['EMP', unitB],
    ]);
    await assignmentInB(p.id, day(-100), bTo);
    if (!givenAfterEnd) {
      const given = new Date(`${day(-100)}T08:00:00Z`);
      await system((tx) =>
        tx.roleAssignment.updateMany({ where: { userId: p.userId, scopeUnitId: unitB }, data: { createdAt: given, validFrom: given } }),
      );
    }
    const exit = await answer(
      setExitDate(await sa(), p.id, { version: await employeeVersion(p.id), exitDate: day(-20), reason: 'Review 07 probe' }),
    );
    const tick = JSON.stringify(await runLifecycleTick());
    const roles = await rolesOf(p.userId);
    return {
      exit,
      tick,
      roles,
      account: await accountStatus(p.userId),
      status: (await getEmployee(await sa(), p.id)).status,
      inB: roles.filter((r) => r.unit === 'B' && r.running).length,
    };
  };
  it('P-E3 assignment in B from -100 to -27, exit -20, the lifecycle tick', async () => {
    const c = await run(day(-20));
    const p = await run(day(-27));
    const again = await run(day(-27), true);
    const obs = `control (B to -20): exit=${c.exit} tick=${c.tick} employee=${c.status} roles=${roleLine(c.roles)} account=${c.account} | control (B role given after B ended): inB=${again.inB} account=${again.account} | probe (B to -27): exit=${p.exit} tick=${p.tick} employee=${p.status} roles=${roleLine(p.roles)} account=${p.account}`;
    out(`P-E3 ${obs}`);
    expect(
      c.exit === 'ok' &&
        c.inB === 0 &&
        c.status === 'DEACTIVATED' &&
        p.exit === 'ok' &&
        p.status === 'DEACTIVATED' &&
        again.inB === 1 &&
        again.account === 'ACTIVE',
      `control ${obs}`,
    ).toBe(true);
    expect({ inB: p.inB, account: p.account }, `P-E3 ${obs}`).toEqual({ inB: 0, account: 'DEACTIVATED' });
  });
});

// ── P-E4 ─────────────────────────────────────────────────────────────────

describe("P-E4 the person's own bank change on a deactivated record", () => {
  it('P-E4 a Super Admin linked to P changes their own bank after P is deactivated', async () => {
    const p = await employeeWithAccount({}, [
      ['EMP', unitA],
      ['SA', undefined],
    ]);
    const before = await answer(changeOwnBank(await as(p.userId), newId(), { accountHolder: 'Selbst', iban: iban(71) }));
    const off = await answer(deactivateNow(await sa(), p.id, { version: await employeeVersion(p.id), reason: 'Review 07 probe' }));
    clearGrantCache();
    const status = (await getEmployee(await sa(), p.id)).status;
    const account = await accountStatus(p.userId);
    const after = await answer(changeOwnBank(await as(p.userId), newId(), { accountHolder: 'Selbst', iban: iban(72) }));
    const obs = `control changeOwnBank before deactivation=${before} | deactivateNow=${off} employee=${status} account=${account} roles=${roleLine(await rolesOf(p.userId))} | changeOwnBank after=${after}`;
    out(`P-E4 ${obs}`);
    expect(before === 'ok' && off === 'ok' && status === 'DEACTIVATED' && account === 'ACTIVE', `control ${obs}`).toBe(true);
    expect(after, `P-E4 ${obs}`).toMatch(/^INVALID_STATE/);
  });
});

// ── P-R1 ─────────────────────────────────────────────────────────────────

describe('P-R1 a timed sensitive role through "ends on"', () => {
  // KNOWN-ISSUE: review 07, F-11 (P-R1)
  it.fails('P-R1 a grantor without the delegation right gives PO without an end, then ends it on a later day', async (context) => {
    const grantor = await createUser();
    await assignRole(grantor, 'LA', unitA);
    clearGrantCache();
    for (const key of ['admin.rights_manage', 'payroll.export_download', 'payroll.documents_upload']) await grant(grantor, key, unitA);
    const delegation = await holdsIn(grantor, 'admin.delegation_sensitive_grant', unitA);
    if (delegation) {
      out('P-R1 NOT BUILT: the grantor holds admin.delegation_sensitive_grant in A');
      context.skip();
      return;
    }
    // The office account holds PO in A until the day after tomorrow, so it is in the grantor's area.
    const office = await createUser({ kind: 'PAYROLL_OFFICE' });
    await assignRole(office, 'PO', unitA);
    await system((tx) => tx.roleAssignment.updateMany({ where: { userId: office }, data: { validTo: new Date(`${day(2)}T22:00:00Z`) } }));
    clearGrantCache();
    const po = (await system((tx) => tx.role.findUniqueOrThrow({ where: { key: 'PO' }, select: { id: true } }))).id;
    const timed = await answer(
      giveRole(await as(grantor), fresh, office, newId(), {
        roleId: po,
        scopeType: 'UNIT',
        scopeUnitId: unitA,
        validFrom: day(4),
        validTo: day(10),
      }),
    );
    const assignmentId = newId();
    const open = await answer(
      giveRole(await as(grantor), fresh, office, assignmentId, { roleId: po, scopeType: 'UNIT', scopeUnitId: unitA, validFrom: day(4) }),
    );
    const endsOn = open === 'ok' ? await answer(endRoleAssignment(await as(grantor), office, assignmentId, { endOn: day(7) })) : 'not run';
    const row = await system((tx) =>
      tx.roleAssignment.findUnique({ where: { id: assignmentId }, select: { validFrom: true, validTo: true, endedAt: true } }),
    );
    const obs = `grantor holds delegation_sensitive_grant=${delegation} | control assignRole(PO, +4 to +10)=${timed} | assignRole(PO from +4, no end)=${open} endRoleAssignment(ends on +7)=${endsOn} row from=${row?.validFrom.toISOString()} validTo=${row?.validTo?.toISOString() ?? null} endedAt=${row?.endedAt?.toISOString() ?? null}`;
    out(`P-R1 ${obs}`);
    expect(timed.startsWith('PERMISSION_DENIED') && open === 'ok', `control ${obs}`).toBe(true);
    expect(endsOn, `P-R1 ${obs}`).not.toBe('ok');
  });
});

// ── P-L1 ─────────────────────────────────────────────────────────────────

describe("P-L1 the apartments picker's e-mail search", () => {
  // KNOWN-ISSUE: review 07, F-12 (P-L1)
  it.fails(
    'P-L1 a reader of A with admin.locations_manage and without admin.users_view searches an e-mail of a group-wide account',
    async () => {
      const reader = await createUser();
      await assignRole(reader, 'LA', unitA);
      clearGrantCache();
      let built = 'LA of A';
      if (!(await holdsIn(reader, 'admin.locations_manage', unitA))) {
        await grant(reader, 'admin.locations_manage', unitA);
        built += ' + admin.locations_manage by hand';
      }
      if (await holdsIn(reader, 'admin.users_view', unitA)) {
        await grantRight(await sa(), fresh, reader, newId(), {
          permissionKey: 'admin.users_view',
          effect: 'DENY',
          scopeType: 'UNIT',
          scopeUnitId: unitA,
          validTo: day(20),
          reason: 'Review 07 probe',
        });
        clearGrantCache();
        built += ' + DENY admin.users_view';
      }
      const usersView = await holdsIn(reader, 'admin.users_view', unitA);
      const locationsManage = await holdsIn(reader, 'admin.locations_manage', unitA);
      const secret = await createUser({ email: `zz-secret-${tag}@example.test` });
      await assignRole(secret, 'SA');
      const colleague = await createUser();
      await assignRole(colleague, 'EMP', unitA);
      await system((tx) => tx.user.update({ where: { id: colleague }, data: { displayName: `Kollegin ${tag}` } }));
      clearGrantCache();
      const byName = await locationChoices(await as(reader), unitA, `Kollegin ${tag}`).then(
        (r) => r.people.map((p) => (p.userId === colleague ? 'colleague' : p.userId)).join(',') || 'none',
        (error: unknown) => code(error),
      );
      const byMail = await locationChoices(await as(reader), unitA, `zz-secret-${tag}`).then(
        (r) => r.people.map((p) => (p.userId === secret ? `secret(${p.displayName})` : p.userId)).join(',') || 'none',
        (error: unknown) => code(error),
      );
      const obs = `reader=${built} holds users_view=${usersView} locations_manage=${locationsManage} | control search by name=${byName} | search q=zz-secret-${tag} (group-wide SA account's e-mail)=${byMail}`;
      out(`P-L1 ${obs}`);
      expect(!usersView && locationsManage && byName === 'colleague', `control ${obs}`).toBe(true);
      expect(byMail, `P-L1 ${obs}`).toBe('none');
    },
  );
});
