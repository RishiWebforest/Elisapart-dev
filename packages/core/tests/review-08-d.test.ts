// Review 08, probes of file D (docs/reviews/2026-12-03-review-08-review-07-fixes-and-step-5.md, appendix; the
// review's `zzr8-f.test.ts`): the review 07 round: "deactivate now" by a director, readers of two hotels with salary and bank rights, Group structure and representations, a head's profile counted as held, the own upload on a deactivated record, the grant cache. P-DN, P-TS (a plain test: the product is right), P-GS, P-HP, P-OU, P-CA.
// Each probe states the correct behaviour and is marked as an expected failure until its fix (review 08 decision 12);
// each checks a control first ("control ..."), so a failed set-up is not mistaken for the defect, and prints one
// observation line (PROBE_LOG=1).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addAssignment,
  AppError,
  buildAuthContext,
  changeBank,
  changeHotelDirector,
  changeSalary,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createOwnDocument,
  createTask,
  deactivateNow,
  disconnectDb,
  endRoleAssignment,
  getEmployee,
  grantRight,
  newId,
  revealBank,
  revokeRight,
  setDepartmentHead,
  setExitDate,
  setFixedSubstitute,
  setUnitDepartment,
  startRepresentation,
  takeOverTask,
  type AuthContext,
  type CreateEmployeeInput,
} from '../src';
import { berlinDate } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, readerOfTwoHotels, system } from './helpers';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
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
const todayDate = () => new Date(`${today()}T00:00:00Z`);
const day = dayFromToday;
const REASON = 'Review 08 probe';

let unitA: string; // ZYM
let unitB: string; // ZYN
let unitC: string; // ZYO
let depA: string;
let depB: string;
let depC: string;
let functionId: string;
let superAdmin: string;
const types: Record<string, string> = {};
let counter = 0;
const sa = () => as(superAdmin);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `ZR8F-${tag}-${(counter += 1)}`,
  firstName: 'Probe',
  lastName: `Acht F ${counter}`,
  email: `zr8f-${newId()}@example.test`,
  phone: '+49 331 555 9808',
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
    code: `Q${depCounter}${tag}`.toUpperCase().slice(0, 10),
    name: `Abteilung Q${depCounter} ${tag}`,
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
  const overrideId = newId();
  await grantRight(await sa(), fresh, userId, overrideId, {
    permissionKey: key,
    effect: 'GRANT',
    scopeType: 'UNIT',
    scopeUnitId: unitId,
    recordScope: 'ALL',
    validTo: day(20),
    reason: REASON,
  });
  clearGrantCache();
  return overrideId;
}
async function employeeWithAccount(overrides: Partial<CreateEmployeeInput>, roles: [string, string | undefined][]) {
  const made = await createEmployee(await sa(), newId(), person(overrides));
  const userId = await createUser();
  for (const [role, unitId] of roles) await assignRole(userId, role, unitId);
  await link(userId, made.id);
  return { id: made.id, userId };
}
const holdsKey = (ctx: AuthContext, key: string, unitId: string) => {
  const info = ctx.grants.units.get(unitId)?.get(key);
  return info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
};
const employeeVersion = async (id: string) =>
  (await system((tx) => tx.employee.findUniqueOrThrow({ where: { id }, select: { version: true } }))).version;
const lifecycleOf = async (id: string) =>
  (await system((tx) => tx.employee.findUniqueOrThrow({ where: { id }, select: { lifecycleStatus: true } }))).lifecycleStatus;
const accountStatus = async (id: string) =>
  (await system((tx) => tx.user.findUniqueOrThrow({ where: { id }, select: { status: true } }))).status;
const unitName = (id: string | null) => (id === unitA ? 'A' : id === unitB ? 'B' : id === unitC ? 'C' : (id ?? 'group'));
async function rolesOf(userId: string, unitId?: string) {
  const rows = await system((tx) =>
    tx.roleAssignment.findMany({
      where: { userId, ...(unitId ? { scopeUnitId: unitId } : {}) },
      select: { id: true, source: true, endedAt: true, validTo: true, validFrom: true, scopeUnitId: true, role: { select: { key: true } } },
      orderBy: { createdAt: 'asc' },
    }),
  );
  const now = new Date();
  return rows.map((r) => ({
    id: r.id,
    role: r.role.key,
    unit: unitName(r.scopeUnitId),
    source: r.source,
    endedAt: r.endedAt,
    running: r.validFrom <= now && (r.endedAt === null || r.endedAt > now) && (r.validTo === null || r.validTo > now),
  }));
}
const roleLine = (rows: Awaited<ReturnType<typeof rolesOf>>) =>
  rows.map((r) => `${r.role}@${r.unit}:${r.source}${r.running ? (r.endedAt ? '(ends later)' : '') : '(ended)'}`).join(',') || 'none';
/** The keys of the roles that run at `at` in the unit. */
async function runningAt(userId: string, unitId: string, at: Date) {
  const rows = await system((tx) =>
    tx.roleAssignment.findMany({
      where: { userId, scopeUnitId: unitId },
      select: { validFrom: true, validTo: true, endedAt: true, role: { select: { key: true } } },
    }),
  );
  return rows
    .filter((r) => r.validFrom <= at && (r.endedAt === null || r.endedAt > at) && (r.validTo === null || r.validTo > at))
    .map((r) => r.role.key)
    .sort();
}
/** Heads of the person in the unit that run today (a withdrawn head, an empty period, does not run). */
async function runningHeads(employeeId: string, unitId: string) {
  const rows = await system((tx) =>
    tx.departmentHead.findMany({ where: { employeeId, unitId }, select: { effectiveFrom: true, effectiveTo: true } }),
  );
  const d = todayDate();
  return rows.filter((h) => h.effectiveFrom <= d && (h.effectiveTo === null || h.effectiveTo > d)).length;
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('ZYM');
  unitB = await createUnit('ZYN');
  unitC = await createUnit('ZYO');
  const central = await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }));
  if (!central) await createUnit('ZYP', 'CENTRAL');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  depA = (await department(unitA)).unitDepartmentId;
  depB = (await department(unitB)).unitDepartmentId;
  depC = (await department(unitC)).unitDepartmentId;
  const rows = await system((tx) =>
    tx.masterValue.findMany({
      where: { listKey: 'document-type', unitId: null, documentType: { personnel: true } },
      select: { id: true, code: true },
    }),
  );
  for (const row of rows) types[row.code] = row.id;
  if (!types['personalunterlage-sonstige']) throw new Error('setup: personnel types missing');
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

// ── P-DN ─────────────────────────────────────────────────────────────────

describe('P-DN "deactivate now" by a director whose account right covers one hotel', () => {
  /** P: home A, EMP in A and B, an assignment in B from -10 without an end, head of a department in B from today. */
  const setUp = async () => {
    const p = await employeeWithAccount({}, [
      ['EMP', unitA],
      ['EMP', unitB],
    ]);
    const assigned = await answer(
      addAssignment(await sa(), p.id, newId(), {
        unitId: unitB,
        unitDepartmentId: depB,
        functionValueId: functionId,
        effectiveFrom: day(-10),
      }),
    );
    const y = await department(unitB);
    const head = await answer(
      setDepartmentHead(await sa(), newId(), { unitDepartmentId: y.unitDepartmentId, employeeId: p.id, effectiveFrom: today() }),
    );
    clearGrantCache();
    return { p, assigned, head };
  };
  const state = async (p: { id: string; userId: string }) => {
    const roles = await rolesOf(p.userId);
    return {
      roles,
      inB: roles.filter((r) => r.unit === 'B' && r.running).length,
      account: await accountStatus(p.userId),
      headsInB: await runningHeads(p.id, unitB),
      employee: await lifecycleOf(p.id),
    };
  };
  const line = (s: Awaited<ReturnType<typeof state>>) =>
    `employee=${s.employee} account=${s.account} roles=${roleLine(s.roles)} running heads in B=${s.headsInB}`;
  // KNOWN-ISSUE: review 08, F-07 (P-DN)
  it.fails(
    'P-DN director D of A, with admin.users_manage in A by hand, deactivates P now',
    async () => {
      const director = await createUser();
      await assignRole(director, 'LA', unitA);
      clearGrantCache();
      await grant(director, 'admin.users_manage', unitA);
      const usersManage = holdsKey(await as(director), 'admin.users_manage', unitA);
      // Control 1: the same call by the Super Admin ends everything.
      const c = await setUp();
      const cNow = await answer(deactivateNow(await sa(), c.p.id, { version: await employeeVersion(c.p.id), reason: REASON }));
      clearGrantCache();
      const cs = await state(c.p);
      // Probe.
      const set = await setUp();
      const p = set.p;
      const before = await state(p);
      // Control 2: an exit date in the past (the same deactivation within the delay) is refused to the director.
      const exit = await answer(
        setExitDate(await as(director), p.id, { version: await employeeVersion(p.id), exitDate: day(-1), reason: REASON }),
      );
      const now = await answer(deactivateNow(await as(director), p.id, { version: await employeeVersion(p.id), reason: REASON }));
      clearGrantCache();
      const ps = await state(p);
      const obs = `director holds users_manage in A=${usersManage} | control SA: setUp assign=${c.assigned} head=${c.head} deactivateNow=${cNow} after: ${line(cs)} | control setExitDate(director, P, -1)=${exit} | probe: setUp assign=${set.assigned} head=${set.head} before: ${line(before)} | deactivateNow(director, P)=${now} after: ${line(ps)}`;
      out(`P-DN ${obs}`);
      expect(
        usersManage &&
          c.assigned === 'ok' &&
          c.head === 'ok' &&
          cNow === 'ok' &&
          cs.inB === 0 &&
          cs.account === 'DEACTIVATED' &&
          cs.headsInB === 0 &&
          set.assigned === 'ok' &&
          set.head === 'ok' &&
          before.inB >= 1 &&
          before.headsInB === 1 &&
          /^(PERMISSION_DENIED|NOT_FOUND)/.test(exit),
        `control ${obs}`,
      ).toBe(true);
      const refused = /^(PERMISSION_DENIED|NOT_FOUND)/.test(now);
      expect(refused || (ps.inB === 0 && ps.account === 'DEACTIVATED' && ps.headsInB === 0), `P-DN ${obs}`).toBe(true);
    },
    90_000,
  );
});

// ── P-TS ─────────────────────────────────────────────────────────────────

/** An IBAN with correct check digits (ISO 13616). */
function iban(n: number): string {
  const bban = `37040044${String(n).padStart(10, '0')}`;
  const digits = `${bban}DE00`.replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
  let rest = 0;
  for (const digit of digits) rest = (rest * 10 + Number(digit)) % 97;
  return `DE${String(98 - rest).padStart(2, '0')}${bban}`;
}

describe('P-TS readers of two hotels with salary and bank rights (decision 7)', () => {
  /** A person whose home is `home`, who also works in the other hotel, with an account, a salary and bank details. */
  async function personHomedIn(home: 'A' | 'B') {
    const [unitId, unitDepartmentId, other, otherDepartment] = home === 'A' ? [unitA, depA, unitB, depB] : [unitB, depB, unitA, depA];
    const employee = await createEmployee(await sa(), newId(), person({ unitId, unitDepartmentId }));
    await addAssignment(await sa(), employee.id, newId(), {
      unitId: other,
      unitDepartmentId: otherDepartment,
      functionValueId: functionId,
      effectiveFrom: day(-10),
    });
    const account = await createUser();
    await assignRole(account, 'EMP', unitId);
    await assignRole(account, 'EMP', other);
    await link(account, employee.id);
    await changeSalary(await sa(), employee.id, newId(), { effectiveFrom: day(-200), monthlyGrossCents: 310_000 });
    await changeBank(await sa(), employee.id, newId(), { accountHolder: 'Zora Zweihaus', iban: iban(8100 + counter) });
    clearGrantCache();
    return employee.id;
  }
  /** The seven answers: shown, may edit and changeSalary; holder shown, may reveal, revealBank, changeBank. */
  async function asks(userId: string, employeeId: string): Promise<Record<string, string>> {
    clearGrantCache();
    const ctx = await as(userId);
    const record = await getEmployee(ctx, employeeId).then(
      (detail) => detail,
      (error: unknown) => code(error),
    );
    const field = <T>(pick: (detail: Exclude<typeof record, string>) => T) => (typeof record === 'string' ? record : String(pick(record)));
    return {
      salaryShown: field((d) => d.salary.current !== null),
      salaryMayEdit: field((d) => d.may.editSalary),
      changeSalary: await answer(changeSalary(ctx, employeeId, newId(), { effectiveFrom: day(5), monthlyGrossCents: 320_000 })),
      bankHolderShown: field((d) => d.bank?.holder !== null && d.bank?.holder !== undefined),
      bankMayReveal: field((d) => d.may.revealBank),
      revealBank: await answer(revealBank(ctx, employeeId)),
      changeBank: await answer(
        changeBank(ctx, employeeId, newId(), { effectiveFrom: day(5), accountHolder: 'Zora Zweihaus', iban: iban(9100 + counter) }),
      ),
    };
  }
  const refusals = ['NOT_FOUND', 'PERMISSION_DENIED', 'RECORD_OUT_OF_SCOPE', 'false'];
  const allowed = ['ok', 'true'];
  const show = (answers: Record<string, string>) =>
    Object.entries(answers)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ');
  it('P-TS a director of B who works in A, and a director of B alone, both given salary and bank rights in B by hand', async () => {
    const twoHotels = await readerOfTwoHotels(unitB, unitA);
    const oneHotel = await createUser();
    await assignRole(oneHotel, 'LA', unitB);
    clearGrantCache();
    for (const reader of [twoHotels, oneHotel])
      for (const key of ['hr.salary_view', 'hr.salary_edit', 'hr.bank_view', 'hr.bank_edit']) await grant(reader, key, unitB);
    const held = async (userId: string) => {
      const ctx = await as(userId);
      return ['hr.salary_view', 'hr.salary_edit', 'hr.bank_view', 'hr.bank_edit'].every((k) => holdsKey(ctx, k, unitB));
    };
    const heldTwo = await held(twoHotels);
    const heldOne = await held(oneHotel);
    // Control: the Super Admin on a person homed in A.
    const control = await asks(superAdmin, await personHomedIn('A'));
    const twoOnA = await asks(twoHotels, await personHomedIn('A'));
    const oneOnA = await asks(oneHotel, await personHomedIn('A'));
    const twoOnB = await asks(twoHotels, await personHomedIn('B'));
    const oneOnB = await asks(oneHotel, await personHomedIn('B'));
    const obs = `readers hold the four rights in B: two hotels=${heldTwo} one hotel=${heldOne} | control SA on home A: ${show(control)} | home A, director of B working in A: ${show(twoOnA)} | home A, director of B alone: ${show(oneOnA)} | home B, director of B working in A: ${show(twoOnB)} | home B, director of B alone: ${show(oneOnB)}`;
    out(`P-TS ${obs}`);
    expect(heldTwo && heldOne && Object.values(control).every((v) => allowed.includes(v)), `control ${obs}`).toBe(true);
    const bad = [
      ...Object.entries(twoOnA)
        .filter(([, v]) => !refusals.includes(v))
        .map(([k, v]) => `two/A ${k}=${v}`),
      ...Object.entries(oneOnA)
        .filter(([, v]) => !refusals.includes(v))
        .map(([k, v]) => `one/A ${k}=${v}`),
      ...Object.entries(twoOnB)
        .filter(([, v]) => !allowed.includes(v))
        .map(([k, v]) => `two/B ${k}=${v}`),
      ...Object.entries(oneOnB)
        .filter(([, v]) => !allowed.includes(v))
        .map(([k, v]) => `one/B ${k}=${v}`),
    ];
    expect(bad, `P-TS ${obs}`).toEqual([]);
  }, 120_000);
});

// ── P-GS ─────────────────────────────────────────────────────────────────

describe('P-GS group structure ends a last role in a hotel without ending the representations (X-21)', () => {
  /** In C: the person stood in for holds only LA there; a fixed substitute from today; a representation running with a task taken over. */
  const setUp = async () => {
    const employee = await createEmployee(await sa(), newId(), person({ unitId: unitC, unitDepartmentId: depC }));
    const principal = await createUser();
    await assignRole(principal, 'LA', unitC);
    await link(principal, employee.id);
    const substitute = await createUser();
    await assignRole(substitute, 'EMP', unitC);
    clearGrantCache();
    const fixedId = newId();
    const fixed = await answer(
      setFixedSubstitute(await sa(), fixedId, {
        employeeId: employee.id,
        substituteUserId: substitute,
        validFrom: today(),
        coversTasksAndApprovals: true,
      }),
    );
    const representationId = newId();
    const started = await answer(
      startRepresentation(await sa(), representationId, {
        employeeId: employee.id,
        substituteUserId: substitute,
        startsAt: new Date().toISOString(),
        endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      }),
    );
    clearGrantCache();
    const task = await createTask(await sa(), newId(), {
      unitId: unitC,
      title: `P-GS ${tag} ${counter}`,
      description: null,
      assigneeUserId: principal,
      dueOn: day(3),
    });
    const took = await answer(takeOverTask(await as(substitute), representationId, task.id));
    const role = (
      await system((tx) =>
        tx.roleAssignment.findFirstOrThrow({ where: { userId: principal, scopeUnitId: unitC, endedAt: null }, select: { id: true } }),
      )
    ).id;
    return { principal, fixedId, fixed, representationId, started, took, role };
  };
  const after = async (s: Awaited<ReturnType<typeof setUp>>) => {
    const rep = await system((tx) =>
      tx.representation.findUniqueOrThrow({ where: { id: s.representationId }, select: { status: true, endReason: true } }),
    );
    const summaries = await system((tx) => tx.returnSummary.count({ where: { representationIds: { has: s.representationId } } }));
    const fixed = await system((tx) =>
      tx.fixedSubstitute.findUniqueOrThrow({ where: { id: s.fixedId }, select: { validTo: true, withdrawnAt: true } }),
    );
    const fixedEnded = fixed.withdrawnAt !== null || (fixed.validTo !== null && fixed.validTo <= todayDate());
    return {
      status: rep.status,
      summaries,
      fixedEnded,
      line: `representation=${rep.status}(${rep.endReason}) summaries=${summaries} fixed substitute withdrawn=${fixed.withdrawnAt !== null} validTo=${fixed.validTo?.toISOString().slice(0, 10) ?? null} principal roles=${roleLine(await rolesOf(s.principal))}`,
    };
  };
  // KNOWN-ISSUE: review 08, F-22 (P-GS)
  it.fails(
    'P-GS changeHotelDirector (today) to someone else, before any tick of the hourly job',
    async () => {
      // Control: endRoleAssignment on the same set-up.
      const c = await setUp();
      const cEnd = await answer(endRoleAssignment(await sa(), c.principal, c.role, { reason: REASON }));
      const ca = await after(c);
      // Probe.
      const p = await setUp();
      const newDirector = await createUser();
      await assignRole(newDirector, 'EMP', unitC);
      clearGrantCache();
      const changed = await answer(changeHotelDirector(await sa(), fresh, unitC, { userId: newDirector, acting: false }));
      const pa = await after(p);
      const obs = `control: setUp fixed=${c.fixed} start=${c.started} takeOver=${c.took} endRoleAssignment(LA in C)=${cEnd} ${ca.line} | probe: setUp fixed=${p.fixed} start=${p.started} takeOver=${p.took} changeHotelDirector(C, today)=${changed} ${pa.line}`;
      out(`P-GS ${obs}`);
      expect(
        [c.fixed, c.started, c.took, cEnd, p.fixed, p.started, p.took, changed].every((x) => x === 'ok') &&
          ca.status === 'ENDED' &&
          ca.summaries === 1 &&
          ca.fixedEnded,
        `control ${obs}`,
      ).toBe(true);
      expect({ status: pa.status, summaries: pa.summaries, fixedEnded: pa.fixedEnded }, `P-GS ${obs}`).toEqual({
        status: 'ENDED',
        summaries: 1,
        fixedEnded: true,
      });
    },
    90_000,
  );
});

// ── P-HP ─────────────────────────────────────────────────────────────────

describe('P-HP a head profile ended earlier today counts as held', () => {
  const setHead = async (employeeId: string) => {
    const x = await department(unitA);
    return setDepartmentHead(await sa(), newId(), { unitDepartmentId: x.unitDepartmentId, employeeId, effectiveFrom: today() }).then(
      (list) => ({ result: 'ok', pending: list.profilesPending }),
      (error: unknown) => ({ result: code(error), pending: undefined }),
    );
  };
  // KNOWN-ISSUE: review 08, F-19 (P-HP)
  it.fails(
    "P-HP P's EMP role in A ended now (variant: ending on +3); the Super Admin sets P head in A from today",
    async () => {
      // Control: P2 without any role gets DH and EMP.
      const p2 = await employeeWithAccount({}, []);
      const c = await setHead(p2.id);
      clearGrantCache();
      const cRoles = await runningAt(p2.userId, unitA, new Date());
      // Probe: EMP ended now.
      const p = await employeeWithAccount({}, [['EMP', unitA]]);
      const emp = (await rolesOf(p.userId, unitA))[0];
      if (!emp) throw new Error('setup: no EMP role');
      const ended = await answer(endRoleAssignment(await sa(), p.userId, emp.id, { reason: REASON }));
      const h = await setHead(p.id);
      clearGrantCache();
      const pRoles = await runningAt(p.userId, unitA, new Date());
      // Variant: EMP ends on +3.
      const v = await employeeWithAccount({}, [['EMP', unitA]]);
      const vEmp = (await rolesOf(v.userId, unitA))[0];
      if (!vEmp) throw new Error('setup: no EMP role');
      const vEnded = await answer(endRoleAssignment(await sa(), v.userId, vEmp.id, { endOn: day(3), reason: REASON }));
      const vh = await setHead(v.id);
      clearGrantCache();
      const vNow = await runningAt(v.userId, unitA, new Date());
      const vAt5 = await runningAt(v.userId, unitA, new Date(`${day(5)}T12:00:00Z`));
      const obs = `control P2 without roles: setHead=${c.result} pending=${c.pending} running in A=${cRoles.join(',') || 'none'} | probe: endRoleAssignment(EMP, now)=${ended} setHead=${h.result} pending=${h.pending} running in A=${pRoles.join(',') || 'none'} all=${roleLine(await rolesOf(p.userId, unitA))} | variant: endRoleAssignment(EMP, ends on +3)=${vEnded} setHead=${vh.result} pending=${vh.pending} running now=${vNow.join(',') || 'none'} at +5=${vAt5.join(',') || 'none'} all=${roleLine(await rolesOf(v.userId, unitA))}`;
      out(`P-HP ${obs}`);
      expect(
        c.result === 'ok' &&
          cRoles.includes('DH') &&
          cRoles.includes('EMP') &&
          ended === 'ok' &&
          h.result === 'ok' &&
          vEnded === 'ok' &&
          vh.result === 'ok',
        `control ${obs}`,
      ).toBe(true);
      expect(
        { endedNow: pRoles.includes('EMP') || h.pending === true, endsOnPlus3: vAt5.includes('EMP') || vh.pending === true },
        `P-HP ${obs}`,
      ).toEqual({ endedNow: true, endsOnPlus3: true });
    },
    90_000,
  );
});

// ── P-OU ─────────────────────────────────────────────────────────────────

describe("P-OU the person's own document upload on a deactivated record", () => {
  // KNOWN-ISSUE: review 08, F-20 (P-OU)
  it.fails(
    'P-OU a Super Admin linked to P files their own document after P is deactivated',
    async () => {
      const p = await employeeWithAccount({}, [
        ['EMP', unitA],
        ['SA', undefined],
      ]);
      const typeId = types['personalunterlage-sonstige'] as string;
      const before = await answer(createOwnDocument(await as(p.userId), newId(), { documentTypeId: typeId }));
      const off = await answer(deactivateNow(await sa(), p.id, { version: await employeeVersion(p.id), reason: REASON }));
      clearGrantCache();
      const status = await lifecycleOf(p.id);
      const account = await accountStatus(p.userId);
      const afterId = newId();
      const after = await answer(createOwnDocument(await as(p.userId), afterId, { documentTypeId: typeId }));
      const made = await system((tx) =>
        tx.personnelDocument.findUnique({ where: { id: afterId }, select: { source: true, visibility: true } }),
      );
      const obs = `control createOwnDocument before deactivation=${before} | deactivateNow=${off} employee=${status} account=${account} roles=${roleLine(await rolesOf(p.userId))} | createOwnDocument after=${after} row=${made ? `${made.source}/${made.visibility}` : 'none'}`;
      out(`P-OU ${obs}`);
      expect(before === 'ok' && off === 'ok' && status === 'DEACTIVATED' && account === 'ACTIVE', `control ${obs}`).toBe(true);
      expect(after, `P-OU ${obs}`).toMatch(/^INVALID_STATE/);
    },
    60_000,
  );
});

// ── P-CA ─────────────────────────────────────────────────────────────────

describe('P-CA a right taken from the person stood in for, and the cache of the substitute (R-18, F-20)', () => {
  // KNOWN-ISSUE: review 08, F-23 (P-CA)
  it.fails(
    "P-CA S stands in for P, who holds tasks.manage in A by hand; the right is revoked; S's context is built again",
    async () => {
      const key = 'tasks.manage';
      const p = await createUser();
      await assignRole(p, 'EMP', unitA);
      const s = await createUser();
      await assignRole(s, 'EMP', unitA);
      clearGrantCache();
      const pBefore = holdsKey(await as(p), key, unitA);
      const sBefore = holdsKey(await as(s), key, unitA);
      const overrideId = await grant(p, key, unitA);
      const pGranted = holdsKey(await as(p), key, unitA);
      const start = new Date();
      await system((tx) =>
        tx.representation.create({
          data: {
            id: newId(),
            unitId: unitA,
            principalUserId: p,
            substituteUserId: s,
            startsAt: new Date(start.getTime() - 60_000),
            endsAt: new Date(start.getTime() + 86_400_000),
            status: 'ACTIVE',
            activatedAt: start,
          },
        }),
      );
      clearGrantCache();
      const first = await as(s);
      const holdsFirst = holdsKey(first, key, unitA);
      const actingFirst = first.grants.units.get(unitA)?.get(key)?.actingFor === p ? 'P' : 'not P';
      const revoked = await answer(revokeRight(await sa(), p, overrideId, { reason: REASON }));
      const pAfter = holdsKey(await as(p), key, unitA);
      // Again, in the same process, without clearing the cache.
      const holdsSecond = holdsKey(await as(s), key, unitA);
      // Control: after clearing the cache.
      clearGrantCache();
      const holdsThird = holdsKey(await as(s), key, unitA);
      const obs = `P holds ${key} before=${pBefore} after the grant=${pGranted} after the revoke=${pAfter}; S on its own=${sBefore} | S acting for P: first=${holdsFirst} (acting for ${actingFirst}) | revokeRight=${revoked} | control after clearGrantCache: S holds=${holdsThird} | S again, cache not cleared: holds=${holdsSecond}`;
      out(`P-CA ${obs}`);
      expect(!pBefore && !sBefore && pGranted && holdsFirst && revoked === 'ok' && !pAfter && !holdsThird, `control ${obs}`).toBe(true);
      expect(holdsSecond, `P-CA ${obs}`).toBe(false);
    },
    60_000,
  );
});
