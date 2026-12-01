// Review 05, probes of part C (docs/reviews/2026-12-01-review-05-review-04-fixes-and-build-steps-3-4.md, appendix):
// each probe states the correct behaviour and is marked as an expected failure until its fix (decision 12).
// Review 05, temporary probes C1 to C11 (not product tests): onboarding, offboarding, deactivation and
// representation. Each asserts the CORRECT behaviour, so it fails when the suspected defect exists. Each
// prints one observation line and checks a control first ("control ..."), so a failed set-up is not
// mistaken for the defect.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  clearGrantCache,
  completeTask,
  createDepartment,
  createEmployee,
  createTask,
  deactivateAccount,
  deactivateNow,
  disconnectDb,
  endFixedSubstitute,
  endRepresentation,
  endRoleAssignment,
  endSupportAccess,
  grantSupportAccess,
  myRepresentations,
  newId,
  representationOf,
  reviewTask,
  runLifecycleTick,
  runRepresentationTick,
  setExitDate,
  setFixedSubstitute,
  setUnitDepartment,
  startRepresentation,
  takeOverTask,
  updateTask,
  type CreateEmployeeInput,
} from '../src';
import { assertMaySignIn } from '../src/modules/auth/password.service';
import { berlinDate } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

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
const tag = Date.now().toString(36).slice(-5);
const today = () => berlinDate(new Date());
const day = dayFromToday;

let unitA: string; // ZTA: home hotel of the probes' people
let unitB: string; // ZTB: a further hotel
let depA: string;
let functionId: string;
let superAdmin: string;
let directorA: string; // LA in A
let counter = 0;
const sa = () => as(superAdmin);
const la = () => as(directorA);
const personInput = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `ZT5-${tag}-${(counter += 1)}`,
  firstName: 'Probe',
  lastName: `C ${counter}`,
  email: `zt5-${newId()}@example.test`,
  phone: '+49 331 555 9100',
  entryDate: day(-200),
  unitId: unitA,
  unitDepartmentId: depA,
  functionValueId: functionId,
  ...overrides,
});
/** An account with a role (in A unless `unitId` is given; group-wide for SA or GROUP_MANAGER without a unit), linked to an employee homed in A. */
async function staff(roleKey: string, unitId: string | null = unitA) {
  const user = await createUser();
  await assignRole(user, roleKey, unitId ?? undefined);
  const employee = await createEmployee(await sa(), newId(), personInput());
  await system((tx) => tx.user.update({ where: { id: user }, data: { employeeId: employee.id } }));
  clearGrantCache();
  return { user, employee: employee.id };
}
/** A plain account with a role in a hotel, no employee record. */
async function account(roleKey: string, unitId: string) {
  const user = await createUser();
  await assignRole(user, roleKey, unitId);
  clearGrantCache();
  return user;
}
const employeeVersion = async (id: string) =>
  (await system((tx) => tx.employee.findUniqueOrThrow({ where: { id }, select: { version: true } }))).version;
const userRow = (id: string) =>
  system((tx) =>
    tx.user.findUniqueOrThrow({ where: { id }, select: { status: true, rightsVersion: true, kind: true, lockedUntil: true, id: true } }),
  );
const openAssignments = (userId: string) =>
  system((tx) =>
    tx.roleAssignment.findMany({
      where: { userId, endedAt: null },
      select: { id: true, scopeType: true, scopeUnitId: true, role: { select: { key: true } } },
    }),
  );
const where = (unitId: string | null) => (unitId === unitA ? 'A' : unitId === unitB ? 'B' : unitId === null ? 'group' : 'other');
const describeRoles = (rows: Awaited<ReturnType<typeof openAssignments>>) =>
  `[${rows.map((r) => `${r.role.key}@${r.scopeType === 'UNIT' ? where(r.scopeUnitId) : r.scopeType}`).join(',')}]`;
async function setExitPast(ctxUser: string, employeeId: string) {
  return answer(
    setExitDate(await as(ctxUser), employeeId, {
      version: await employeeVersion(employeeId),
      exitDate: day(-20),
      reason: 'Review 05 probe',
    }),
  );
}
async function lifecycleTick() {
  try {
    return `ok ${JSON.stringify(await runLifecycleTick())}`;
  } catch (error) {
    return `threw ${code(error)}`;
  }
}
/** The substitute's delegated rights in a hotel: keys marked as acting for this person. */
async function actingKeys(userId: string, unitId: string, principal: string) {
  const ctx = await as(userId);
  return [...(ctx.grants.units.get(unitId)?.entries() ?? [])]
    .filter(([, info]) => (info as { actingFor?: string }).actingFor === principal)
    .map(([key]) => key)
    .sort();
}
// Review 05 fixes, decision 14: a representation has an end; the probes give it 30 days.
async function represent(
  principalEmployee: string,
  substituteUserId: string | null,
  starter = superAdmin,
  endsAt: string | null = new Date(Date.now() + 30 * 86_400_000).toISOString(),
) {
  const id = newId();
  await startRepresentation(await as(starter), id, {
    employeeId: principalEmployee,
    ...(substituteUserId ? { substituteUserId } : {}),
    startsAt: new Date().toISOString(),
    endsAt,
  });
  clearGrantCache();
  return id;
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('ZTA');
  unitB = await createUnit('ZTB');
  const central = await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }));
  if (!central) await createUnit('ZTZ', 'CENTRAL');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  clearGrantCache();
  const made = await createDepartment(await sa(), newId(), { code: `C${tag}`.toUpperCase().slice(0, 10), name: `Abteilung C ${tag}` });
  depA = (await setUnitDepartment(await sa(), unitA, made.id, true)).inUnit?.unitDepartmentId as string;
  if (!depA) throw new Error('setup: department in A');
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

// ── S4#0 ────────────────────────────────────────────────────────────────
describe('C1 an exit set by a hotel director deactivates accounts outside their area', () => {
  // Review 05 fixes, decision 7: an exit whose deactivation day has passed needs the right of "deactivate
  // now", so the control (a plain employee) is let go by the Super Admin; the probe stays the director's.
  async function scenario(label: string, roleKey: string, roleUnit: string | null, actor = directorA) {
    const target = await staff(roleKey, roleUnit);
    const before = describeRoles(await openAssignments(target.user));
    const set = await setExitPast(actor, target.employee);
    const tick = await lifecycleTick();
    const after = await userRow(target.user);
    const rolesAfter = describeRoles(await openAssignments(target.user));
    return {
      set,
      tick,
      status: after.status,
      rolesBefore: before,
      rolesAfter,
      line: `${label}: setExitDate(LA of A)=${set} tick=${tick} status=${after.status} roles ${before} -> ${rolesAfter}`,
    };
  }

  // S4#0 (group manager variant)
  it('C1 group manager linked to an employee of A', async () => {
    const control = await scenario('control EMP@A', 'EMP', unitA, superAdmin);
    const probe = await scenario('probe GROUP_MANAGER@group', 'GROUP_MANAGER', null);
    const obs = `${control.line} | ${probe.line}`;
    out(`C1 ${obs}`);
    expect(control.set === 'ok' && control.status === 'DEACTIVATED' && control.rolesAfter === '[]', `control ${obs}`).toBe(true);
    expect(probe.set !== 'ok' || (probe.status === 'ACTIVE' && probe.rolesAfter === probe.rolesBefore), `C1 ${obs}`).toBe(true);
  });

  // S4#0 (role in another hotel variant)
  it('C1b account with an LA role in hotel B, linked to an employee of A', async () => {
    const target = await staff('LA', unitB);
    await assignRole(target.user, 'EMP', unitA);
    clearGrantCache();
    const before = describeRoles(await openAssignments(target.user));
    const set = await setExitPast(directorA, target.employee);
    const tick = await lifecycleTick();
    const after = await userRow(target.user);
    const rows = await openAssignments(target.user);
    const obs = `setExitDate(LA of A)=${set} tick=${tick} status=${after.status} roles ${before} -> ${describeRoles(rows)}`;
    out(`C1b ${obs}`);
    expect(before.includes('LA@B') && before.includes('EMP@A'), `control (set-up roles) ${obs}`).toBe(true);
    expect(set !== 'ok' || rows.some((r) => r.scopeUnitId === unitB), `C1b ${obs}`).toBe(true);
  });

  // S4#0 (Super Admin variant)
  it('C1c Super Admin linked to an employee of A', async () => {
    const target = await staff('SA', null);
    const before = describeRoles(await openAssignments(target.user));
    const set = await setExitPast(directorA, target.employee);
    const tick = await lifecycleTick();
    const after = await userRow(target.user);
    const rolesAfter = describeRoles(await openAssignments(target.user));
    const obs = `setExitDate(LA of A)=${set} tick=${tick} status=${after.status} roles ${before} -> ${rolesAfter}`;
    out(`C1c ${obs}`);
    expect(before, `control (set-up roles) ${obs}`).toBe('[SA@GROUP_WIDE]');
    expect(set !== 'ok' || (after.status === 'ACTIVE' && rolesAfter === before), `C1c ${obs}`).toBe(true);
  });
});

// ── S4#1 ────────────────────────────────────────────────────────────────
describe('C2 one failing leaver stops the hourly job hr.tick for everyone', () => {
  // S4#1
  // KNOWN-ISSUE: review 05, F-21 (probe C2); the fix takes this mark off.
  it.fails('C2 a leaver whose account cannot be deactivated (LAST_SUPER_ADMIN raised) and a second leaver', async () => {
    // Control: without the failure, a leaver is deactivated by the job.
    const plain = await staff('EMP', unitA);
    if ((await setExitPast(superAdmin, plain.employee)) !== 'ok') throw new Error('setup: exit of control leaver');
    const controlTick = await lifecycleTick();
    const controlStatus = (await userRow(plain.user)).status;

    const broken = await staff('EMP', unitA);
    const second = await staff('EMP', unitA);
    if ((await setExitPast(superAdmin, broken.employee)) !== 'ok') throw new Error('setup: exit of broken leaver');
    if ((await setExitPast(superAdmin, second.employee)) !== 'ok') throw new Error('setup: exit of second leaver');
    // A representation that is due to start.
    const principal = await staff('LA', unitA);
    const sub = await account('EMP', unitA);
    const repId = newId();
    await startRepresentation(await sa(), repId, {
      employeeId: principal.employee,
      substituteUserId: sub,
      startsAt: new Date(Date.now() + 3_600_000).toISOString(),
      endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    });
    await system((tx) => tx.representation.update({ where: { id: repId }, data: { startsAt: new Date(Date.now() - 60_000) } }));

    // The database refuses to deactivate this one account, as app.keep_last_super_admin_account does for the last Super Admin.
    const fn = `zzr5_c2_${tag}`;
    await pool.query(`
      CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id = '${broken.user}'::uuid AND NEW.status = 'DEACTIVATED' THEN RAISE EXCEPTION 'LAST_SUPER_ADMIN' USING ERRCODE = 'check_violation'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER ${fn} BEFORE UPDATE OF status ON users FOR EACH ROW EXECUTE FUNCTION ${fn}();`);
    let handler: string;
    try {
      // The worker's handler for hr.tick (apps/worker/src/handlers.ts): the lifecycle part, then the representation part.
      try {
        const result = { ...(await runLifecycleTick()), ...(await runRepresentationTick()) };
        handler = `ok ${JSON.stringify(result)}`;
      } catch (error) {
        handler = `threw ${code(error)}`;
      }
    } finally {
      await pool.query(`DROP TRIGGER ${fn} ON users; DROP FUNCTION ${fn}();`);
    }
    const secondStatus = (await userRow(second.user)).status;
    const brokenStatus = (await userRow(broken.user)).status;
    const rep = await system((tx) => tx.representation.findUniqueOrThrow({ where: { id: repId }, select: { status: true } }));
    const obs = `controlTick=${controlTick} controlLeaver=${controlStatus} | with failure: handler=${handler} brokenLeaver=${brokenStatus} secondLeaver=${secondStatus} dueRepresentation=${rep.status}`;
    out(`C2 ${obs}`);
    // Clean-up for later runs: the representation is closed through the tick now that nothing fails.
    await runRepresentationTick();
    expect(controlTick.startsWith('ok') && controlStatus === 'DEACTIVATED', `control ${obs}`).toBe(true);
    expect({ handlerThrew: handler.startsWith('threw'), second: secondStatus, representation: rep.status }, `C2 ${obs}`).toEqual({
      handlerThrew: false,
      second: 'DEACTIVATED',
      representation: 'ACTIVE',
    });
  });
});

// ── S4#3 ────────────────────────────────────────────────────────────────
describe('C3 deactivation leaves fixed-substitute entries that start today or later open', () => {
  // S4#3
  // KNOWN-ISSUE: review 05, F-10 (probe C3); the fix takes this mark off.
  it.fails('C3 Lea is fixed substitute from the past (control), from today and from a later day; Lea is deactivated', async () => {
    const lea = await staff('EMP', unitA);
    const pPast = await staff('EMP', unitA);
    const pToday = await staff('EMP', unitA);
    const pLater = await staff('EMP', unitA);
    const pastId = newId();
    await system((tx) =>
      tx.fixedSubstitute.create({
        data: {
          id: pastId,
          unitId: unitA,
          principalUserId: pPast.user,
          substituteUserId: lea.user,
          coversTasksAndApprovals: true,
          validFrom: new Date(`${day(-3)}T00:00:00Z`),
          setById: superAdmin,
        },
      }),
    );
    const todayId = newId();
    const laterId = newId();
    await setFixedSubstitute(await sa(), todayId, {
      employeeId: pToday.employee,
      substituteUserId: lea.user,
      validFrom: today(),
      coversTasksAndApprovals: true,
    });
    await setFixedSubstitute(await sa(), laterId, {
      employeeId: pLater.employee,
      substituteUserId: lea.user,
      validFrom: day(2),
      coversTasksAndApprovals: true,
    });
    await deactivateNow(await sa(), lea.employee, { version: await employeeVersion(lea.employee), reason: 'Review 05 probe' });
    const rows = await system((tx) =>
      tx.fixedSubstitute.findMany({ where: { id: { in: [pastId, todayId, laterId] } }, select: { id: true, validTo: true } }),
    );
    const to = (id: string) => {
      const row = rows.find((r) => r.id === id);
      return row?.validTo ? row.validTo.toISOString().slice(0, 10) : null;
    };
    const page = await representationOf(await sa(), pToday.employee);
    const start = await answer(
      startRepresentation(await sa(), newId(), {
        employeeId: pToday.employee,
        startsAt: new Date().toISOString(),
        endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      }),
    );
    const obs = `validTo: past-entry=${to(pastId)} today-entry=${to(todayId)} later-entry=${to(laterId)} | ADM-24 of today-principal shows fixed=${page.fixed?.substitute.userId === lea.user ? 'deactivated Lea' : JSON.stringify(page.fixed)} | startRepresentation without substitute=${start}`;
    out(`C3 ${obs}`);
    expect(to(pastId), `control ${obs}`).toBe(today());
    expect({ today: to(todayId) !== null, later: to(laterId) !== null }, `C3 ${obs}`).toEqual({ today: true, later: true });
  });
});

// ── S4#4 ────────────────────────────────────────────────────────────────
describe('C4 deactivation ends representations by bulk update', () => {
  // S4#4 (return summary)
  // KNOWN-ISSUE: review 05, F-10 (probe C4); the fix takes this mark off.
  it.fails('C4 the substitute who took over a task is deactivated: the person gets no return summary', async () => {
    const summaries = (userId: string) => system((tx) => tx.returnSummary.count({ where: { userId } }));
    // Control: ended by hand, a summary is written.
    const k = await staff('LA', unitA);
    const m = await staff('EMP', unitA);
    const kTask = await createTask(await la(), newId(), {
      unitId: unitA,
      title: `C4 Kontrolle ${tag}`,
      assigneeUserId: k.user,
      dueOn: day(3),
    });
    const kRep = await represent(k.employee, m.user);
    await takeOverTask(await as(m.user), kRep, kTask.id);
    const kVersion = (await representationOf(await sa(), k.employee)).representations.find((r) => r.id === kRep)?.version ?? 1;
    await endRepresentation(await sa(), kRep, { version: kVersion });
    const controlSummaries = await summaries(k.user);

    const jonas = await staff('LA', unitA);
    const lea = await staff('EMP', unitA);
    const task = await createTask(await la(), newId(), { unitId: unitA, title: `C4 ${tag}`, assigneeUserId: jonas.user, dueOn: day(3) });
    const rep = await represent(jonas.employee, lea.user);
    await takeOverTask(await as(lea.user), rep, task.id);
    await deactivateNow(await sa(), lea.employee, { version: await employeeVersion(lea.employee), reason: 'Review 05 probe' });
    const row = await system((tx) =>
      tx.representation.findUniqueOrThrow({ where: { id: rep }, select: { status: true, endReason: true } }),
    );
    const t = await system((tx) => tx.task.findUniqueOrThrow({ where: { id: task.id }, select: { assigneeUserId: true } }));
    const got = await summaries(jonas.user);
    const obs = `control(endRepresentation) summaries=${controlSummaries} | after deactivateNow(substitute): representation=${row.status}/${row.endReason} returnSummaries(principal)=${got} task.assignee=${t.assigneeUserId === lea.user ? 'deactivated substitute' : t.assigneeUserId}`;
    out(`C4 ${obs}`);
    expect(controlSummaries, `control ${obs}`).toBe(1);
    expect(got, `C4 ${obs}`).toBe(1);
  });

  // S4#4 (rights version)
  // KNOWN-ISSUE: review 05, F-10 (probe C4b); the fix takes this mark off.
  it.fails(
    "C4b the person is deactivated: the substitute's rights version is not raised and the cached grants keep the delegated rights",
    async () => {
      // Control: ending by hand raises the substitute's rights version.
      const k = await staff('LA', unitA);
      const m = await account('EMP', unitA);
      const kRep = await represent(k.employee, m);
      const mBefore = (await userRow(m)).rightsVersion;
      const kVersion = (await representationOf(await sa(), k.employee)).representations.find((r) => r.id === kRep)?.version ?? 1;
      await endRepresentation(await sa(), kRep, { version: kVersion });
      const mAfter = (await userRow(m)).rightsVersion;

      const p = await staff('LA', unitA);
      const s = await account('EMP', unitA);
      await represent(p.employee, s);
      const during = await actingKeys(s, unitA, p.user); // fills the cache
      if (!during.includes('tasks.manage')) throw new Error(`setup: substitute holds ${during.join(',')}`);
      const sBefore = (await userRow(s)).rightsVersion;
      await deactivateNow(await sa(), p.employee, { version: await employeeVersion(p.employee), reason: 'Review 05 probe' });
      const sAfter = (await userRow(s)).rightsVersion;
      const cached = await actingKeys(s, unitA, p.user); // no clearGrantCache: what the next request within 60 s gets
      clearGrantCache();
      const fresh = await actingKeys(s, unitA, p.user);
      const obs = `control(endRepresentation) rightsVersion ${mBefore}->${mAfter} | deactivateNow(principal): substitute rightsVersion ${sBefore}->${sAfter} cachedActingKeys=${cached.length}${cached.includes('tasks.manage') ? '(incl. tasks.manage)' : ''} afterCacheClear=${fresh.length}`;
      out(`C4b ${obs}`);
      expect(mAfter, `control ${obs}`).toBeGreaterThan(mBefore);
      expect({ raised: sAfter > sBefore, cached: cached.length }, `C4b ${obs}`).toEqual({ raised: true, cached: 0 });
    },
  );
});

// ── S5b#0 ───────────────────────────────────────────────────────────────
describe('C5 a support account named substitute', () => {
  // S5b#0
  it('C5 a support account substitutes a director with an open end and keeps acting after its access ended', async () => {
    const fresh = { stepUpAt: new Date() };
    // Control: a support account whose access ended, without a representation, may not act.
    const plain = await createUser({ kind: 'SUPPORT' });
    const plainGrant = await grantSupportAccess(await sa(), fresh, newId(), {
      supportUserId: plain,
      unitId: unitA,
      areas: ['tasks'],
      endsAt: new Date(Date.now() + 2 * 3_600_000),
      reason: 'Review 05 probe',
    });
    await endSupportAccess(await sa(), plainGrant.id);
    clearGrantCache();
    const controlCtx = await answer(as(plain));
    const controlSignIn = await answer(assertMaySignIn(await userRow(plain), new Date()));

    const support = await createUser({ kind: 'SUPPORT' });
    const grant = await grantSupportAccess(await sa(), fresh, newId(), {
      supportUserId: support,
      unitId: unitA,
      areas: ['tasks'],
      endsAt: new Date(Date.now() + 2 * 3_600_000),
      reason: 'Review 05 probe',
    });
    clearGrantCache();
    const director = await staff('LA', unitA);
    let start: string;
    try {
      await represent(director.employee, support, directorA);
      start = 'ok';
    } catch (error) {
      start = code(error);
    }
    await endSupportAccess(await sa(), grant.id);
    clearGrantCache();
    let ctxAfter: string;
    let keys: string[] = [];
    try {
      const ctx = await as(support);
      keys = [...(ctx.grants.units.get(unitA)?.keys() ?? [])].sort();
      ctxAfter = `ok (unitIds has A=${ctx.grants.unitIds.includes(unitA)})`;
    } catch (error) {
      ctxAfter = code(error);
    }
    const signIn = await answer(assertMaySignIn(await userRow(support), new Date()));
    const obs = `control(no representation, access ended): context=${controlCtx} signIn=${controlSignIn} | probe: startRepresentation(LA of A, substitute=support, no end)=${start} after access ended: context=${ctxAfter} signIn=${signIn} keysInA=${keys.length} tasks.manage=${keys.includes('tasks.manage')}`;
    out(`C5 ${obs}`);
    expect(controlCtx === 'SUPPORT_ACCESS_INACTIVE' && controlSignIn === 'SUPPORT_ACCESS_INACTIVE', `control ${obs}`).toBe(true);
    expect(start !== 'ok' || (ctxAfter === 'SUPPORT_ACCESS_INACTIVE' && signIn === 'SUPPORT_ACCESS_INACTIVE'), `C5 ${obs}`).toBe(true);
  });
});

// ── S5b#1 ───────────────────────────────────────────────────────────────
describe('C6 a director starts a representation with themselves as substitute', () => {
  // S5b#1
  // KNOWN-ISSUE: review 05, F-09 (probe C6); the fix takes this mark off.
  it.fails("C6 the director of A stands in for a Super Admin homed in A, open-ended, and gets the SA's unit rights", async () => {
    const director = await createUser();
    await assignRole(director, 'LA', unitA);
    clearGrantCache();
    const principal = await staff('SA', null);
    const beforeKeys = new Set((await as(director)).grants.units.get(unitA)?.keys() ?? []);
    if (beforeKeys.has('tasks.multi_unit')) throw new Error('setup: LA holds tasks.multi_unit already');
    // Control: the person cannot be their own substitute.
    const self = await answer(
      startRepresentation(await as(director), newId(), {
        employeeId: principal.employee,
        substituteUserId: principal.user,
        startsAt: new Date().toISOString(),
        endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      }),
    );
    let start: string;
    try {
      await represent(principal.employee, director, director);
      start = 'ok';
    } catch (error) {
      start = code(error);
    }
    const gained = (await actingKeys(director, unitA, principal.user)).filter((key) => !beforeKeys.has(key));
    const obs = `control(principal as own substitute)=${self} | startRepresentation(starter=substitute=LA, endsAt=null)=${start} gainedKeysTheLALacked=[${gained.join(',')}]`;
    out(`C6 ${obs}`);
    expect(self, `control ${obs}`).toBe('VALIDATION_ERROR');
    expect({ start: start === 'ok' ? 'ok' : 'refused', gained }, `C6 ${obs}`).toEqual({ start: 'refused', gained: [] });
  });
});

// ── S5b#3 ───────────────────────────────────────────────────────────────
describe('C7 a representation keeps giving rights after the person is deactivated on Users & rights', () => {
  // S5b#3 (deactivateAccount part; the "substitute leaves the hotel" variant is C8, the same defect as S5a#0)
  it('C7 deactivateAccount on the principal; the substitute keeps the delegated rights', async () => {
    // Control: offboarding's deactivation ends the representation and the delegated rights.
    const k = await staff('LA', unitA);
    const m = await account('EMP', unitA);
    await represent(k.employee, m);
    await deactivateNow(await sa(), k.employee, { version: await employeeVersion(k.employee), reason: 'Review 05 probe' });
    clearGrantCache();
    const controlKeys = await actingKeys(m, unitA, k.user);

    const p = await staff('LA', unitA);
    const s = await account('EMP', unitA);
    const rep = await represent(p.employee, s);
    const during = await actingKeys(s, unitA, p.user);
    if (!during.includes('tasks.manage')) throw new Error(`setup: substitute holds ${during.join(',')}`);
    await deactivateAccount(await sa(), p.user, { reason: 'Review 05 probe' });
    clearGrantCache();
    const after = await actingKeys(s, unitA, p.user);
    const status = (await userRow(p.user)).status;
    const row = await system((tx) => tx.representation.findUniqueOrThrow({ where: { id: rep }, select: { status: true } }));
    const roles = describeRoles(await openAssignments(p.user));
    const obs = `control(deactivateNow) actingKeys=${controlKeys.length} | deactivateAccount: principal=${status} principalRolesOpen=${roles} representation=${row.status} substituteActingKeys=${after.length}${after.includes('tasks.manage') ? ' (incl. tasks.manage)' : ''}`;
    out(`C7 ${obs}`);
    expect(controlKeys, `control ${obs}`).toEqual([]);
    expect(after, `C7 ${obs}`).toEqual([]);
  });
});

// ── S5a#0 (and S5b#3 variant) ───────────────────────────────────────────
describe('C8 a substitute keeps the rights in a hotel after they stop working there', () => {
  // S5a#0, also S5b#3 variant (same defect, probed once)
  it("C8 the substitute's only role in A ends and they get a role in B", async () => {
    const p = await staff('LA', unitA);
    const s = await account('EMP', unitA);
    await represent(p.employee, s);
    const during = await actingKeys(s, unitA, p.user);
    if (!during.includes('tasks.manage')) throw new Error(`setup: substitute holds ${during.join(',')}`);
    await assignRole(s, 'EMP', unitB);
    const roleInA = (await openAssignments(s)).find((r) => r.scopeUnitId === unitA);
    if (!roleInA) throw new Error('setup: role in A');
    await endRoleAssignment(await sa(), s, roleInA.id, { reason: 'Review 05 probe' });
    clearGrantCache();
    // Control: someone else with only a role in B has nothing in A.
    const onlyB = await account('EMP', unitB);
    const controlCtx = await as(onlyB);
    const controlHasA = controlCtx.grants.unitIds.includes(unitA);
    const ctx = await as(s);
    const after = await actingKeys(s, unitA, p.user);
    const obs = `control(EMP only in B) unitIds has A=${controlHasA} | substitute after role in A ended: roles=${describeRoles(await openAssignments(s))} unitIds has A=${ctx.grants.unitIds.includes(unitA)} actingKeysInA=${after.length}${after.includes('tasks.manage') ? ' (incl. tasks.manage)' : ''}`;
    out(`C8 ${obs}`);
    expect(controlHasA, `control ${obs}`).toBe(false);
    expect({ hasA: ctx.grants.unitIds.includes(unitA), keys: after }, `C8 ${obs}`).toEqual({ hasA: false, keys: [] });
  });
});

// ── S5a#1 ───────────────────────────────────────────────────────────────
describe('C9 "covers tasks and approvals: no" only hides the Home list', () => {
  // S5a#1
  // KNOWN-ISSUE: review 05, F-09 (probe C9); the fix takes this mark off.
  it.fails('C9 fixed substitute with covers off; representation started with the fixed substitute', async () => {
    const p = await staff('LA', unitA);
    const s = await account('EMP', unitA);
    await setFixedSubstitute(await sa(), newId(), {
      employeeId: p.employee,
      substituteUserId: s,
      validFrom: today(),
      coversTasksAndApprovals: false,
    });
    await createTask(await la(), newId(), { unitId: unitA, title: `C9 ${tag}`, assigneeUserId: p.user, dueOn: day(3) });
    const rep = await represent(p.employee, null);
    const row = await system((tx) =>
      tx.representation.findUniqueOrThrow({ where: { id: rep }, select: { fixedSubstituteId: true, substituteUserId: true } }),
    );
    if (row.substituteUserId !== s || !row.fixedSubstituteId) throw new Error('setup: representation with the fixed substitute');
    const mine = (await myRepresentations(await as(s))).find((r) => r.id === rep);
    const keys = await actingKeys(s, unitA, p.user);
    const taskKeys = keys.filter((key) => key.startsWith('tasks.'));
    const obs = `control(Home list tasks with covers off)=${mine?.tasks.length} | substitute's delegated task rights=[${taskKeys.join(',')}] allActing=${keys.length}`;
    out(`C9 ${obs}`);
    expect(mine?.tasks.length, `control ${obs}`).toBe(0);
    expect(taskKeys, `C9 ${obs}`).toEqual([]);
  });
});

// ── S5a#2 ───────────────────────────────────────────────────────────────
describe('C10 "take over" skips the reviewer rule', () => {
  // S5a#2
  // KNOWN-ISSUE: review 05, F-11 (probe C10); the fix takes this mark off.
  it.fails('C10 the reviewer takes over the task and becomes the responsible person', async () => {
    const jonas = await staff('LA', unitA);
    const lea = await account('EMP', unitA);
    const task = await createTask(await la(), newId(), {
      unitId: unitA,
      title: `C10 ${tag}`,
      assigneeUserId: jonas.user,
      dueOn: day(3),
      reviewRequired: true,
      reviewerUserId: lea,
    });
    // Control: reassigning to the reviewer is refused.
    const control = await answer(updateTask(await la(), task.id, { version: task.version, assigneeUserId: lea }));
    const rep = await represent(jonas.employee, lea);
    const take = await answer(takeOverTask(await as(lea), rep, task.id));
    const row = await system((tx) =>
      tx.task.findUniqueOrThrow({ where: { id: task.id }, select: { assigneeUserId: true, reviewerUserId: true, version: true } }),
    );
    let flow = 'not tried';
    if (take === 'ok') {
      const done = await answer(completeTask(await as(lea), task.id, { version: row.version }));
      const v = await system((tx) => tx.task.findUniqueOrThrow({ where: { id: task.id }, select: { version: true, status: true } }));
      const review = await answer(reviewTask(await as(lea), task.id, { version: v.version, decision: 'APPROVE' }));
      const end = await system((tx) => tx.task.findUniqueOrThrow({ where: { id: task.id }, select: { status: true } }));
      flow = `complete=${done} (status ${v.status}) reviewApprove=${review} statusNow=${end.status}`;
    }
    const same = row.assigneeUserId === row.reviewerUserId;
    const obs = `control(updateTask assignee=reviewer)=${control} | takeOverTask=${take} assignee===reviewer=${same} ${flow}`;
    out(`C10 ${obs}`);
    expect(control, `control ${obs}`).toBe('VALIDATION_ERROR');
    expect({ take: take === 'ok' ? 'ok' : 'refused', same }, `C10 ${obs}`).toEqual({ take: 'refused', same: false });
  });
});

// ── S5a#4 ───────────────────────────────────────────────────────────────
describe('C11 a wrong fixed substitute cannot be corrected the same day, a future one never withdrawn', () => {
  // S5a#4
  // KNOWN-ISSUE: review 05, F-36 (probe C11); the fix takes this mark off.
  it.fails('C11 change today after setting today; withdraw an entry for a later day', async () => {
    const lea = await account('EMP', unitA);
    const max = await account('EMP', unitA);
    // Control: an entry from today is replaced by one from tomorrow, and ends from a later day.
    const c = await staff('EMP', unitA);
    const cFirst = newId();
    await setFixedSubstitute(await sa(), cFirst, {
      employeeId: c.employee,
      substituteUserId: lea,
      validFrom: today(),
      coversTasksAndApprovals: true,
    });
    const controlChange = await answer(
      setFixedSubstitute(await sa(), newId(), {
        employeeId: c.employee,
        substituteUserId: max,
        validFrom: day(1),
        coversTasksAndApprovals: true,
      }),
    );

    const p = await staff('EMP', unitA);
    await setFixedSubstitute(await sa(), newId(), {
      employeeId: p.employee,
      substituteUserId: lea,
      validFrom: today(),
      coversTasksAndApprovals: true,
    });
    const sameDay = await answer(
      setFixedSubstitute(await sa(), newId(), {
        employeeId: p.employee,
        substituteUserId: max,
        validFrom: today(),
        coversTasksAndApprovals: true,
      }),
    );
    const shown = (await representationOf(await sa(), p.employee)).fixed?.substitute.userId;

    const q = await staff('EMP', unitA);
    const laterId = newId();
    await setFixedSubstitute(await sa(), laterId, {
      employeeId: q.employee,
      substituteUserId: lea,
      validFrom: day(3),
      coversTasksAndApprovals: true,
    });
    const laterRow = await system((tx) => tx.fixedSubstitute.findUniqueOrThrow({ where: { id: laterId }, select: { version: true } }));
    const withdraw = await answer(endFixedSubstitute(await sa(), laterId, { version: laterRow.version, validTo: day(3) }));
    const obs = `control(today, then change from tomorrow)=${controlChange} | change on the same day=${sameDay} fixedShownNow=${shown === max ? 'Max' : shown === lea ? 'Lea' : shown} | withdraw entry from day+3 (end=day+3)=${withdraw}`;
    out(`C11 ${obs}`);
    expect(controlChange, `control ${obs}`).toBe('ok');
    expect({ sameDay, withdraw }, `C11 ${obs}`).toEqual({ sameDay: 'ok', withdraw: 'ok' });
  });
});
