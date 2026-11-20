// Review of 20 Nov 2026, finding AC4: the last Super Admin rule (G-9) in the services and in the
// trigger app.keep_last_super_admin. Each test first takes every other Super Admin out of the count
// (their accounts are marked deactivated), so the test decides who the remaining ones are.
// A test marked `it.fails` asserts the correct behaviour and fails today because of the defect
// named in the KNOWN-ISSUE line above it.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppError, berlinDate, buildAuthContext, clearGrantCache, deactivateAccount, disconnectDb, endRoleAssignment, newId } from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { permissionByKey } from '../src/platform/rights/catalogue';
import { ownerPool } from '../src/testing';
import { createUnit, createUser, system } from './helpers';

const owner = ownerPool();
const DAY = 86_400_000;
const ctx = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error as { code?: string }).code;
const fails = async (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (e: unknown) => (e instanceof AppError ? e.code : `non-app-error ${code(e) ?? ''}`.trim()),
  );

let saRole: string;
/** Not a Super Admin: manages rights and users group-wide through individual rights. */
let groupManager: string;

async function superAdmin(options: { validTo?: Date; status?: 'ACTIVE' | 'INVITED' } = {}) {
  const userId = await createUser();
  if (options.status === 'INVITED') await system((tx) => tx.user.update({ where: { id: userId }, data: { status: 'INVITED' } }));
  const assignmentId = newId();
  await system((tx) =>
    tx.roleAssignment.create({
      data: {
        id: assignmentId,
        userId,
        roleId: saRole,
        scopeType: 'GROUP_WIDE',
        reason: 'review test',
        assignedById: userId,
        validTo: options.validTo ?? null,
      },
    }),
  );
  return { userId, assignmentId };
}

/** Takes every Super Admin except `keep` out of the count: their accounts are deactivated. */
async function onlySuperAdmins(...keep: string[]) {
  await system((tx) =>
    tx.user.updateMany({
      where: { id: { notIn: keep }, status: { not: 'DEACTIVATED' }, roleAssignments: { some: { roleId: saRole } } },
      data: { status: 'DEACTIVATED', deactivatedAt: new Date() },
    }),
  );
  clearGrantCache();
}

const openAssignment = async (id: string) => {
  const row = await system((tx) => tx.roleAssignment.findUniqueOrThrow({ where: { id } }));
  return row.endedAt === null || row.endedAt > new Date();
};

/** Super Admins who can sign in and whose assignment counts now and has no end. */
const lastingSuperAdmins = () =>
  system((tx) =>
    tx.roleAssignment.count({
      where: {
        roleId: saRole,
        scopeType: 'GROUP_WIDE',
        endedAt: null,
        validTo: null,
        validFrom: { lte: new Date() },
        user: { status: 'ACTIVE' },
      },
    }),
  );

type Outcome = { ok: true } | { ok: false; error: unknown };

/**
 * Runs the calls at the same moment: the owner locks the given account rows, each call makes its
 * checks and then waits on that lock (the rights version or status update), then the lock is let go.
 */
async function race(userIds: string[], runs: (() => Promise<unknown>)[]): Promise<Outcome[]> {
  const lock = await owner.connect();
  try {
    await lock.query('BEGIN');
    await lock.query('SELECT 1 FROM users WHERE id = ANY($1::uuid[]) FOR UPDATE', [userIds]);
    let settled = 0;
    const outcomes = runs.map((run) =>
      run().then(
        (): Outcome => {
          settled += 1;
          return { ok: true };
        },
        (error: unknown): Outcome => {
          settled += 1;
          return { ok: false, error };
        },
      ),
    );
    const deadline = Date.now() + 10_000;
    for (;;) {
      const { rows } = await owner.query<{ n: number }>(
        `SELECT count(DISTINCT l.pid)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
         WHERE NOT l.granted AND a.datname = current_database()`,
      );
      if ((rows[0]?.n ?? 0) + settled >= runs.length) break;
      if (Date.now() > deadline) throw new Error('race: the calls never reached the lock');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await lock.query('COMMIT');
    return await Promise.all(outcomes);
  } catch (error) {
    await lock.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    lock.release();
  }
}

beforeAll(async () => {
  await createUnit('RLA');
  saRole = (await system((tx) => tx.role.findUniqueOrThrow({ where: { key: 'SA' } }))).id;
  groupManager = await createUser();
  for (const key of ['admin.rights_manage', 'admin.rights_cross_property', 'admin.users_view', 'admin.users_manage']) {
    await system((tx) =>
      tx.permissionOverride.create({
        data: {
          id: newId(),
          userId: groupManager,
          permissionKey: key,
          effect: 'GRANT',
          recordScope: 'ALL',
          scopeType: 'GROUP_WIDE',
          reason: 'review test',
          validTo: permissionByKey(key)?.sensitive ? new Date(Date.now() + 30 * DAY) : null,
          grantedById: groupManager,
        },
      }),
    );
  }
});

beforeEach(() => clearGrantCache());

afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('the service rule (G-9) for one remaining Super Admin', () => {
  it("someone else can neither end the only Super Admin's assignment nor deactivate the account", async () => {
    const only = await superAdmin();
    await onlySuperAdmins(only.userId);
    const manager = await ctx(groupManager);
    expect(await fails(endRoleAssignment(manager, only.userId, only.assignmentId, { reason: 'review' }))).toBe('LAST_SUPER_ADMIN');
    expect(await fails(deactivateAccount(manager, only.userId, { reason: 'review' }))).toBe('LAST_SUPER_ADMIN');
    expect(await openAssignment(only.assignmentId)).toBe(true);
  });

  it('with a second permanent Super Admin, one may end the other (control)', async () => {
    const first = await superAdmin();
    const second = await superAdmin();
    await onlySuperAdmins(first.userId, second.userId);
    await endRoleAssignment(await ctx(second.userId), first.userId, first.assignmentId, { reason: 'review' });
    expect(await openAssignment(first.assignmentId)).toBe(false);
  });
});

describe('AC4: ways around the last Super Admin rule', () => {
  // KNOWN-ISSUE: a Super Admin whose role ends soon can end the last permanent one
  it.fails('(a) a Super Admin whose role ends in 5 days cannot end the only open-ended one now', async () => {
    const permanent = await superAdmin();
    const leaving = await superAdmin({ validTo: new Date(Date.now() + 5 * DAY) });
    await onlySuperAdmins(permanent.userId, leaving.userId);
    const result = await fails(
      endRoleAssignment(await ctx(leaving.userId), permanent.userId, permanent.assignmentId, { reason: 'review' }),
    );
    expect(result).toBe('LAST_SUPER_ADMIN');
  });

  describe('(b) ending each other in sequence: B ends A from tomorrow, then A ends B now', () => {
    let first: { userId: string; assignmentId: string };
    let second: { userId: string; assignmentId: string };

    beforeAll(async () => {
      first = await superAdmin();
      second = await superAdmin();
      await onlySuperAdmins(first.userId, second.userId);
      const tomorrow = berlinDate(new Date(Date.now() + DAY));
      await endRoleAssignment(await ctx(second.userId), first.userId, first.assignmentId, { endOn: tomorrow, reason: 'review' });
    });

    it("the second end is refused, and B's assignment stays (the database rule stops it)", async () => {
      await endRoleAssignment(await ctx(first.userId), second.userId, second.assignmentId, { reason: 'review' }).catch(() => undefined);
      expect(await openAssignment(second.assignmentId)).toBe(true);
    });

    // KNOWN-ISSUE: the trigger's LAST_SUPER_ADMIN reaches the caller as a raw database error (500), not the AppError
    it.fails('the refusal is the AppError LAST_SUPER_ADMIN (409), not a server error', async () => {
      clearGrantCache();
      const result = await fails(endRoleAssignment(await ctx(first.userId), second.userId, second.assignmentId, { reason: 'review' }));
      expect(result).toBe('LAST_SUPER_ADMIN');
    });
  });

  // KNOWN-ISSUE: an invited, never activated Super Admin counts as a remaining one
  it.fails('(c) an invited Super Admin who never signed in does not count: ending the active one is refused', async () => {
    const active = await superAdmin();
    const invited = await superAdmin({ status: 'INVITED' });
    await onlySuperAdmins(active.userId, invited.userId);
    const result = await fails(endRoleAssignment(await ctx(groupManager), active.userId, active.assignmentId, { reason: 'review' }));
    expect(result).toBe('LAST_SUPER_ADMIN');
  });

  // KNOWN-ISSUE: an invited, never activated Super Admin counts as a remaining one
  it.fails('(c) an invited Super Admin who never signed in does not count: deactivating the active one is refused', async () => {
    const active = await superAdmin();
    const invited = await superAdmin({ status: 'INVITED' });
    await onlySuperAdmins(active.userId, invited.userId);
    expect(await fails(deactivateAccount(await ctx(groupManager), active.userId, { reason: 'review' }))).toBe('LAST_SUPER_ADMIN');
  });

  // KNOWN-ISSUE: no database rule keeps the last Super Admin's account active
  it.fails("(d) the database refuses to deactivate the only remaining Super Admin's account", async () => {
    const only = await superAdmin();
    await onlySuperAdmins(only.userId);
    const result = await system((tx) =>
      tx.user.update({ where: { id: only.userId }, data: { status: 'DEACTIVATED', deactivatedAt: new Date() } }),
    ).then(
      () => 'resolved',
      () => 'refused',
    );
    expect(result).toBe('refused');
  });

  // KNOWN-ISSUE: two Super Admins ending each other's assignment at the same moment both succeed
  it.fails("(e) two Super Admins ending each other's assignment at the same moment: one is refused", async () => {
    const first = await superAdmin();
    const second = await superAdmin();
    await onlySuperAdmins(first.userId, second.userId);
    const [one, two] = [await ctx(first.userId), await ctx(second.userId)];
    const outcomes = await race(
      [first.userId, second.userId],
      [
        () => endRoleAssignment(one, second.userId, second.assignmentId, { reason: 'race' }),
        () => endRoleAssignment(two, first.userId, first.assignmentId, { reason: 'race' }),
      ],
    );
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(await lastingSuperAdmins()).toBe(1);
  });

  // KNOWN-ISSUE: two Super Admins deactivating each other at the same moment both succeed
  it.fails('(f) two Super Admins deactivating each other at the same moment: one is refused', async () => {
    const first = await superAdmin();
    const second = await superAdmin();
    await onlySuperAdmins(first.userId, second.userId);
    const [one, two] = [await ctx(first.userId), await ctx(second.userId)];
    const outcomes = await race(
      [first.userId, second.userId],
      [() => deactivateAccount(one, second.userId, { reason: 'race' }), () => deactivateAccount(two, first.userId, { reason: 'race' })],
    );
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(await lastingSuperAdmins()).toBe(1);
  });
});
