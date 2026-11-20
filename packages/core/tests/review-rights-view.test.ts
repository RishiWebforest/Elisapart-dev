// Review of the rights engine, part "view as user" (SA-14, rules V-1…V-6): findings R3a, R3b, R3c,
// A8 and A9 of the static review, plus the edges of starting, running and ending a view.
// Tests marked it.fails reproduce a defect: they assert the correct behaviour and fail today.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  adminEndSession,
  authenticateSession,
  authorize,
  buildAuthContext,
  canReveal,
  clearGrantCache,
  contextForSession,
  disconnectDb,
  endRoleAssignment,
  endViewAs,
  listViewLog,
  newId,
  protectedField,
  protectFields,
  recordPasses,
  runWithContext,
  scopeOf,
  signInWithPassword,
  signOut,
  startViewAs,
  withScope,
  type AuthContext,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool } from '../src/testing';
import { assignRole, createUnit, createUser, createUserWithPassword, system } from './helpers';

const PASSWORD = 'correct horse battery';
const client = { ip: '203.0.113.90', userAgent: 'Mozilla/5.0 (Macintosh) Chrome/140.0' };
const MINUTE = 60_000;
const DAY = 86_400_000;
const code = (error: unknown) => (error as { code?: string }).code;
const fails = async (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (e: unknown) => code(e),
  );

let unitA: string;
let unitB: string;
let spareSuperAdmin: string;

async function signedIn(role?: string, unit?: string) {
  const user = await createUserWithPassword(PASSWORD);
  if (role) await assignRole(user.id, role, role === 'SA' ? undefined : unit);
  const session = await signInWithPassword({ email: user.email, password: PASSWORD, client });
  return { ...user, token: session.sessionToken, state: await authenticateSession(session.sessionToken) };
}

/** An employee of a hotel with an employee id, so "own records" can be told apart. */
async function employeeIn(unitId: string) {
  const id = await createUser();
  const employeeId = newId();
  await system((tx) => tx.user.update({ where: { id }, data: { employeeId } }));
  await assignRole(id, 'EMP', unitId);
  return { id, employeeId };
}

/** admin.view_as given to someone who is not a Super Admin (an individual, time-limited, sensitive grant). */
async function giveViewAs(userId: string) {
  await system((tx) =>
    tx.permissionOverride.create({
      data: {
        id: newId(),
        userId,
        permissionKey: 'admin.view_as',
        effect: 'GRANT',
        recordScope: 'ALL',
        scopeType: 'GROUP_WIDE',
        scopeUnitId: null,
        reason: 'review test',
        validTo: new Date(Date.now() + 30 * DAY),
        grantedById: spareSuperAdmin,
      },
    }),
  );
}

async function startView(admin: Awaited<ReturnType<typeof signedIn>>, targetUserId: string, now?: Date) {
  const own = await contextForSession(admin.state, now ? { now } : {});
  const view = await startViewAs(own, admin.state, { targetUserId, reason: 'Review check' });
  const state = await authenticateSession(admin.token);
  return { view, state };
}

beforeAll(async () => {
  unitA = await createUnit('QVA');
  unitB = await createUnit('QVB');
  // A second Super Admin, so a test can end another one's assignment (LAST_SUPER_ADMIN otherwise).
  spareSuperAdmin = await createUser();
  await assignRole(spareSuperAdmin, 'SA');
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('R3a: the admin loses the right to view while a view runs', () => {
  // KNOWN-ISSUE: a running view survives the end of the admin's Super Admin role
  it.fails('a view ends (or stops applying) once the admin no longer holds admin.view_as', async () => {
    const admin = await signedIn('SA');
    const target = await employeeIn(unitA);
    const { state } = await startView(admin, target.id);
    expect((await contextForSession(state)).viewAs).toBeDefined();

    // Another Super Admin ends this admin's Super Admin assignment, through the real service.
    const assignment = await system((tx) => tx.roleAssignment.findFirstOrThrow({ where: { userId: admin.id, endedAt: null } }));
    await endRoleAssignment(await buildAuthContext(spareSuperAdmin), admin.id, assignment.id, { reason: 'Left the company' });
    clearGrantCache();

    // The admin's own context no longer holds the right …
    const own = await contextForSession(state, { own: true });
    expect(own.grants.group.has('admin.view_as')).toBe(false);
    expect(await fails(listViewLog(own))).toBe('PERMISSION_DENIED');
    // … so the next request must not run as the viewed person any more.
    const next = await contextForSession(await authenticateSession(admin.token));
    expect(next.viewAs).toBeUndefined();
    expect(next.principal.userId).toBe(admin.id);
  });
});

describe('A8: the time limit of a view', () => {
  // KNOWN-ISSUE: the 60-minute view limit is enforced only by the timeout job
  it.fails('a request after viewAs.maxDurationMinutes no longer runs as the viewed person, even before the job ran', async () => {
    const admin = await signedIn('SA');
    const target = await employeeIn(unitA);
    const started = new Date();
    const { state } = await startView(admin, target.id, started);
    expect((await contextForSession(state, { now: new Date(started.getTime() + 59 * MINUTE) })).viewAs).toBeDefined();
    // 61 minutes later, without running timeoutViewAs.
    const late = await contextForSession(state, { now: new Date(started.getTime() + 61 * MINUTE) });
    expect(late.viewAs).toBeUndefined();
  });
});

describe('R3b: "own records" in a view when both people hold a right for their own records only', () => {
  // KNOWN-ISSUE: own ∩ own in a view becomes the viewed person's own records
  it.fails('an admin who may read only their own employee record cannot read the viewed person’s record in a view', async () => {
    // The admin: an employee in hotel A (hr.employee_view for OWN) who was given admin.view_as.
    const admin = await signedIn();
    const adminEmployeeId = newId();
    await system((tx) => tx.user.update({ where: { id: admin.id }, data: { employeeId: adminEmployeeId } }));
    await assignRole(admin.id, 'EMP', unitA);
    await giveViewAs(admin.id);
    const target = await employeeIn(unitA);
    clearGrantCache();

    const own = await contextForSession(admin.state);
    expect(own.grants.units.get(unitA)?.get('hr.employee_view')?.scopes).toEqual(['OWN']);
    const targetRecord = { unitId: unitA, access: 'read' as const, detail: true, record: { ownerEmployeeIds: [target.employeeId] } };
    // In their own portal the admin cannot read the other person's record.
    await withScope(scopeOf(own), async (tx) => {
      await expect(authorize(tx, own, 'hr.employee_view', targetRecord)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    const { state } = await startView(admin, target.id);
    const view = await contextForSession(state);
    expect(view.viewAs?.adminUserId).toBe(admin.id);
    // Correct: nothing the admin could not read. Today the right is kept as OWN and read as the viewed person's own.
    const info = view.grants.units.get(unitA)?.get('hr.employee_view');
    const passes = info ? recordPasses(view, info, targetRecord) : false;
    expect(passes).toBe(false);
  });
});

describe('R3c: protected fields during a view', () => {
  type SalaryRow = { employeeId: string; userId: string; monthlyGrossCents: number };
  const salary = protectedField('hr.employee.salary');

  async function directorWithViewAs() {
    // A hotel director of A (reads every employee record there, never a salary) with admin.view_as.
    const admin = await signedIn('LA', unitA);
    await giveViewAs(admin.id);
    clearGrantCache();
    return admin;
  }

  it('without a view, a director without hr.salary_view does not see an employee’s salary; a Super Admin does', async () => {
    const director = await directorWithViewAs();
    const target = await employeeIn(unitA);
    const subject = { unitId: unitA, subjectUserId: target.id, subjectEmployeeId: target.employeeId };
    const own = await contextForSession(director.state);
    expect(own.grants.units.get(unitA)?.has('hr.salary_view')).toBe(false);
    expect(canReveal(own, salary, subject)).toBe(false);
    const superAdmin = await signedIn('SA');
    expect(canReveal(await contextForSession(superAdmin.state), salary, subject)).toBe(true);
  });

  // KNOWN-ISSUE: in a view the viewed person's "sees own value" reveals protected fields to an admin who lacks the reveal right
  it.fails('in a view, an admin without hr.salary_view still does not see the viewed person’s salary', async () => {
    const director = await directorWithViewAs();
    const target = await employeeIn(unitA);
    const { state } = await startView(director, target.id);
    const view = await contextForSession(state);
    expect(view.principal.userId).toBe(target.id);
    expect(canReveal(view, salary, { unitId: unitA, subjectUserId: target.id, subjectEmployeeId: target.employeeId })).toBe(false);
  });

  it('a full Super Admin sees the viewed person’s salary in a view as in their own portal (no difference to hide)', async () => {
    const superAdmin = await signedIn('SA');
    const target = await employeeIn(unitA);
    const subject = { unitId: unitA, subjectUserId: target.id, subjectEmployeeId: target.employeeId };
    expect(canReveal(await contextForSession(superAdmin.state), salary, subject)).toBe(true);
    const { state } = await startView(superAdmin, target.id);
    expect(canReveal(await contextForSession(state), salary, subject)).toBe(true);
    await endViewAs(state);
  });

  // KNOWN-ISSUE: a reveal during a view is logged under the viewed person's account, not the admin's
  it.fails('a salary revealed during a view is logged as read by the admin, with the view', async () => {
    const superAdmin = await signedIn('SA');
    const target = await employeeIn(unitA);
    const { view, state } = await startView(superAdmin, target.id);
    const context: AuthContext = await contextForSession(state);
    const rows: SalaryRow[] = [{ employeeId: target.employeeId, userId: target.id, monthlyGrossCents: 324_000 }];
    const entityId = newId();
    // As the route wrapper does: the request context carries the view.
    await runWithContext({ requestId: newId(), userId: superAdmin.id, viewAsSessionId: view.id }, () =>
      withScope(scopeOf(context), (tx) =>
        protectFields(tx, context, rows, [
          {
            fieldKey: 'hr.employee.salary',
            paths: ['monthlyGrossCents'],
            subject: (row) => ({
              unitId: unitA,
              subjectUserId: row.userId,
              subjectEmployeeId: row.employeeId,
              entityType: 'EmployeeSalary',
              entityId,
            }),
          },
        ]),
      ),
    );
    const logged = await system((tx) => tx.sensitiveAccess.findMany({ where: { entityId, fieldKey: 'hr.employee.salary' } }));
    expect(logged).toHaveLength(1);
    expect(logged[0]?.viewAsSessionId).toBe(view.id);
    expect(logged[0]?.userId).toBe(superAdmin.id);
  });
});

describe('A9: two starts at the same moment', () => {
  // KNOWN-ISSUE: two simultaneous starts of a view: the loser gets an unmapped database error (500), not 409
  it.fails('the second of two simultaneous starts answers VIEW_AS_ALREADY_ACTIVE', async () => {
    const admin = await signedIn('SA');
    const first = await employeeIn(unitA);
    const second = await employeeIn(unitA);
    const own = await contextForSession(admin.state);

    // Hold back every insert into view_as_sessions until both starts have passed their "is one running?" check.
    const pool = ownerPool();
    const lock = await pool.connect();
    const waiting = await pool.connect();
    let results: PromiseSettledResult<unknown>[] = [];
    try {
      await lock.query('BEGIN');
      await lock.query('LOCK TABLE view_as_sessions IN SHARE MODE');
      const both = Promise.allSettled([
        startViewAs(own, admin.state, { targetUserId: first.id, reason: 'one' }),
        startViewAs(own, admin.state, { targetUserId: second.id, reason: 'two' }),
      ]);
      // Wait (by condition, not by time) until both transactions block on the insert.
      for (let i = 0; i < 500; i += 1) {
        const { rows } = await waiting.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_locks WHERE relation = 'view_as_sessions'::regclass AND NOT granted`,
        );
        if ((rows[0]?.n ?? 0) >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const { rows } = await waiting.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_locks WHERE relation = 'view_as_sessions'::regclass AND NOT granted`,
      );
      expect(rows[0]?.n).toBe(2);
      await lock.query('COMMIT');
      results = await both;
    } finally {
      lock.release();
      waiting.release();
      await pool.end();
    }
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(refused?.reason).toMatchObject({ code: 'VIEW_AS_ALREADY_ACTIVE', status: 409 });
  });
});

describe('view targets, a second view, ending', () => {
  it('refuses an invited account and a support account as targets (V-2)', async () => {
    const admin = await signedIn('SA');
    const invited = await createUser();
    await assignRole(invited, 'EMP', unitA);
    await system((tx) => tx.user.update({ where: { id: invited }, data: { status: 'INVITED' } }));
    const support = await createUser({ kind: 'SUPPORT' });
    const own = await contextForSession(admin.state);
    for (const targetUserId of [invited, support]) {
      expect(await fails(startViewAs(own, admin.state, { targetUserId, reason: 'x' }))).toBe('VIEW_AS_TARGET_NOT_ALLOWED');
    }
  });

  it('a hotel the viewed person does not have cannot be the view’s starting hotel', async () => {
    const admin = await signedIn('SA');
    const target = await employeeIn(unitA);
    const own = await contextForSession(admin.state);
    expect(await fails(startViewAs(own, admin.state, { targetUserId: target.id, reason: 'x', unitId: unitB }))).toBe('VALIDATION_ERROR');
    const ok = await startViewAs(own, admin.state, { targetUserId: target.id, reason: 'x', unitId: unitA });
    expect(ok.endedAt).toBeNull();
    await endViewAs(admin.state);
  });

  it('a second start while a view runs is refused, and ending twice says nothing runs', async () => {
    const admin = await signedIn('SA');
    const target = await employeeIn(unitA);
    const other = await employeeIn(unitA);
    const { state } = await startView(admin, target.id);
    // With the admin's own context (as the start route does during a view).
    expect(await fails(startViewAs(await contextForSession(state, { own: true }), state, { targetUserId: other.id, reason: 'x' }))).toBe(
      'VIEW_AS_ALREADY_ACTIVE',
    );
    // With the view context, the start is a write and is refused before anything else.
    expect(await fails(startViewAs(await contextForSession(state), state, { targetUserId: other.id, reason: 'x' }))).toBe(
      'VIEW_AS_READ_ONLY',
    );
    expect((await endViewAs(state)).endReason).toBe('ENDED_BY_ADMIN');
    expect(await fails(endViewAs(state))).toBe('NOT_FOUND');
  });

  it('every write through authorize is refused during a view, in any hotel, whatever the right', async () => {
    const admin = await signedIn('SA');
    const target = await employeeIn(unitA);
    const { state } = await startView(admin, target.id);
    const view = await contextForSession(state);
    await withScope(scopeOf(view), async (tx) => {
      for (const [key, unitId] of [
        ['hr.profile_edit_own', unitA],
        ['hr.employee_edit', unitA],
        ['hr.employee_edit', unitB],
        ['admin.units_manage', null],
        ['admin.view_as', null],
      ] as const) {
        await expect(authorize(tx, view, key, { unitId, access: 'write' }), `${key} ${unitId}`).rejects.toMatchObject({
          code: 'VIEW_AS_READ_ONLY',
          status: 403,
        });
      }
      // Reading follows the viewed person's rights.
      await authorize(tx, view, 'hr.employee_view', { unitId: unitA, access: 'read', record: { ownerEmployeeIds: [target.employeeId] } });
    });
    await endViewAs(state);
  });

  it('the view ends when the admin signs out', async () => {
    const admin = await signedIn('SA');
    const target = await employeeIn(unitA);
    const { view } = await startView(admin, target.id);
    await signOut(admin.token, client);
    const row = await system((tx) => tx.viewAsSession.findUniqueOrThrow({ where: { id: view.id } }));
    expect(row.endReason).toBe('SESSION_ENDED');
    expect(row.endedAt).not.toBeNull();
  });

  it('a view ends when another admin ends the sign-in session (SA-07)', async () => {
    const admin = await signedIn('SA');
    const target = await employeeIn(unitA);
    const { view } = await startView(admin, target.id);
    await adminEndSession(await buildAuthContext(spareSuperAdmin), admin.state.sessionId, client);
    const row = await system((tx) => tx.viewAsSession.findUniqueOrThrow({ where: { id: view.id } }));
    expect(row.endReason).toBe('SESSION_ENDED');
    await expect(authenticateSession(admin.token)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  // KNOWN-ISSUE: a running view continues after the viewed person becomes a Super Admin
  it.fails('a view of someone who becomes a Super Admin meanwhile stops on the next request (V-2)', async () => {
    const admin = await signedIn('SA');
    const target = await employeeIn(unitA);
    const { state } = await startView(admin, target.id);
    await assignRole(target.id, 'SA');
    clearGrantCache();
    try {
      const next = await contextForSession(await authenticateSession(admin.token));
      expect(next.viewAs).toBeUndefined();
    } finally {
      await endViewAs(state).catch(() => undefined);
    }
  });
});
