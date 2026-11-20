// Review of 20 Nov 2026, access module: tests that prove or refute the review findings (AC1…AC9,
// PN5, PN6, PN10) and cover what access.test.ts and group-support-view.test.ts leave out.
// A test marked `it.fails` asserts the correct behaviour and fails today because of the defect
// named in the KNOWN-ISSUE line above it. The last-Super-Admin findings (AC4) are in
// review-access-last-sa.test.ts, because they need control over every Super Admin in the database.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  adminEndAllSessions,
  AppError,
  assignRole as grantRole,
  berlinDate,
  berlinDayStart,
  buildAuthContext,
  changeHotelDirector,
  changeProfile,
  clearGrantCache,
  createAccount,
  createRole,
  deactivateAccount,
  deactivateRole,
  disconnectDb,
  endRoleAssignment,
  endSupportAccess,
  expireSupportAccess,
  getAccount,
  getRole,
  grantRight,
  grantSupportAccess,
  listAccounts,
  listRoles,
  newId,
  reactivateAccount,
  reactivateRole,
  resendInvitation,
  restoreDefaultProfile,
  revokeRight,
  sendAccountMail,
  sendPasswordResetLink,
  setFieldVisibility,
  setGroupManager,
  setRolePermissions,
  updateAccount,
  userRights,
  userSessions,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { sentMail } from '../src/platform/mail/transport';
import { permissionByKey } from '../src/platform/rights/catalogue';
import { ownerPool } from '../src/testing';
import { assignRole, createUnit, createUser, system } from './helpers';

const owner = ownerPool();
const DAY = 86_400_000;
const HOUR = 3_600_000;
const client = { ip: '203.0.113.77', userAgent: 'review-test' };
const fresh = () => ({ stepUpAt: new Date() });
const stale = { stepUpAt: null };
const ctx = (userId: string, now?: Date) => buildAuthContext(userId, now ? { now } : {});
const dayPlus = (days: number) => berlinDate(new Date(Date.now() + days * DAY));
const code = (error: unknown) => (error as { code?: string }).code;
const fails = async (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (e: unknown) => code(e) ?? `non-app-error: ${String(e).slice(0, 120)}`,
  );

let unitA: string;
let unitB: string;
let superAdmin: string;
let employeeA: string;
let employeeB: string;
let directorB: string;
/** Holds admin.users_view, admin.users_manage, admin.rights_manage and admin.sessions_manage in hotel A only. */
let managerA: string;
const roleIds = new Map<string, string>();
const role = (key: string) => {
  const id = roleIds.get(key);
  if (!id) throw new Error(`no role ${key}`);
  return id;
};

type Scope = { unitId: string } | 'GROUP_WIDE' | 'ALL_HOTELS';

/** An individual right written directly, as the rights editor would store it. */
async function give(userId: string, key: string, scope: Scope, extra: { effect?: 'GRANT' | 'DENY'; reason?: string } = {}) {
  const id = newId();
  const effect = extra.effect ?? 'GRANT';
  await system((tx) =>
    tx.permissionOverride.create({
      data: {
        id,
        userId,
        permissionKey: key,
        effect,
        recordScope: effect === 'GRANT' ? 'ALL' : null,
        scopeType: typeof scope === 'string' ? scope : 'UNIT',
        scopeUnitId: typeof scope === 'string' ? null : scope.unitId,
        reason: extra.reason ?? 'review test',
        validTo: permissionByKey(key)?.sensitive && effect === 'GRANT' ? new Date(Date.now() + 30 * DAY) : null,
        grantedById: superAdmin,
      },
    }),
  );
  return id;
}

/** A role assignment written directly, with dates. */
async function assign(
  userId: string,
  roleKey: string,
  scope: Scope,
  dates: { validFrom?: Date; validTo?: Date | null; acting?: boolean; reason?: string } = {},
) {
  const id = newId();
  await system((tx) =>
    tx.roleAssignment.create({
      data: {
        id,
        userId,
        roleId: role(roleKey),
        scopeType: typeof scope === 'string' ? scope : 'UNIT',
        scopeUnitId: typeof scope === 'string' ? null : scope.unitId,
        reason: dates.reason ?? (typeof scope === 'string' ? 'review test' : null),
        assignedById: superAdmin,
        ...(dates.validFrom ? { validFrom: dates.validFrom } : {}),
        validTo: dates.validTo ?? null,
        acting: dates.acting ?? false,
      },
    }),
  );
  return id;
}

async function userIn(roleKey: string, unitId: string, kind?: 'INTERNAL' | 'SUPPORT' | 'OWNER_INVESTOR') {
  const id = await createUser(kind ? { kind } : {});
  await assignRole(id, roleKey, unitId);
  return id;
}

async function openSession(userId: string) {
  const device = newId();
  await system(async (tx) => {
    await tx.device.create({ data: { id: device, userId, deviceKeyHash: Buffer.from(newId()), label: 'Review' } });
    await tx.session.create({
      data: {
        id: newId(),
        userId,
        deviceId: device,
        tokenHash: Buffer.from(newId()),
        authMethod: 'PASSWORD',
        absoluteExpiresAt: new Date(Date.now() + DAY),
      },
    });
  });
}

/** A one-hotel user and rights manager: the rights given by hand, as the module notes describe. */
async function hotelManager(unitId: string) {
  const id = await userIn('EMP', unitId);
  for (const key of ['admin.users_view', 'admin.users_manage', 'admin.rights_manage', 'admin.sessions_manage'])
    await give(id, key, { unitId });
  return id;
}

const auditOf = async (entityId: string) =>
  (
    await system((tx) =>
      tx.auditEntry.findMany({
        where: { OR: [{ entityId }, { rootEntityId: entityId }] },
        select: { entityType: true, action: true, reason: true },
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      }),
    )
  ).map((e) => ({ entity_type: e.entityType, action: e.action as string, reason: e.reason }));

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

/**
 * Runs several calls at the same time and makes them meet: the owner holds `lockSql` in an open
 * transaction, the calls run until each one waits on that lock (or on each other), then the lock
 * is released. Each call has then made its checks before any of them committed.
 */
async function race<T>(lockSql: string, params: unknown[], runs: (() => Promise<T>)[]): Promise<Outcome<T>[]> {
  const lock = await owner.connect();
  try {
    await lock.query('BEGIN');
    await lock.query(lockSql, params);
    let settled = 0;
    const outcomes = runs.map((run) =>
      run().then(
        (value): Outcome<T> => {
          settled += 1;
          return { ok: true, value };
        },
        (error: unknown): Outcome<T> => {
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

const isAppErrorOrOk = (o: Outcome<unknown>) => o.ok || o.error instanceof AppError;
const codes = (outcomes: Outcome<unknown>[]) => outcomes.map((o) => (o.ok ? 'ok' : (code(o.error) ?? 'non-app-error'))).sort();

beforeAll(async () => {
  unitA = await createUnit('RVA');
  unitB = await createUnit('RVB');
  for (const r of await system((tx) => tx.role.findMany({ select: { id: true, key: true } }))) roleIds.set(r.key, r.id);
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  employeeA = await userIn('EMP', unitA);
  employeeB = await userIn('EMP', unitB);
  directorB = await userIn('LA', unitB);
  managerA = await hotelManager(unitA);
  await system(async (tx) => {
    for (const unitId of [unitA, unitB]) {
      const goLive = await tx.goLiveRecord.create({
        data: {
          id: newId(),
          unitId,
          module: 'roster',
          approvedById: superAdmin,
          effectiveDate: new Date('2026-01-01'),
          releaseVersion: 'test',
        },
      });
      await tx.unitModule.create({ data: { id: newId(), unitId, module: 'roster', stage: 'PRODUCTION', currentGoLiveId: goLive.id } });
    }
  });
});

beforeEach(() => {
  clearGrantCache();
});

afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

// ── AC1 ─────────────────────────────────────────────────────────────────────

describe('AC1: a one-hotel user manager who also holds any group-wide grant', () => {
  let ownerManager: string;
  let oneRightManager: string;

  beforeAll(async () => {
    // Manages users in hotel A only, and is also an owner of the whole group (read-only profile).
    ownerManager = await hotelManager(unitA);
    await assign(ownerManager, 'OWN', 'GROUP_WIDE');
    // Manages users in hotel A only, and has one group-level right (system status) by hand.
    oneRightManager = await hotelManager(unitA);
    await give(oneRightManager, 'admin.system_status_view', 'GROUP_WIDE');
  });

  it('control: without a group-wide grant the manager sees hotel A accounts only', async () => {
    const list = await listAccounts(await ctx(managerA), { limit: 100 });
    const ids = list.accounts.map((a) => a.id);
    expect(ids).toContain(employeeA);
    expect(ids).not.toContain(superAdmin);
    expect(ids).not.toContain(employeeB);
  });

  // KNOWN-ISSUE: a group-wide grant of any key makes a one-hotel user manager see every account
  it.fails('(a) the owner profile group-wide does not widen the user list to the group', async () => {
    const ids = (await listAccounts(await ctx(ownerManager), { limit: 100 })).accounts.map((a) => a.id);
    expect(ids).toContain(employeeA);
    expect(ids).not.toContain(superAdmin);
    expect(ids).not.toContain(employeeB);
  });

  // KNOWN-ISSUE: a group-wide grant of any key makes a one-hotel user manager see every account
  it.fails('(a) one group-level right given by hand does not widen the user list to the group', async () => {
    const ids = (await listAccounts(await ctx(oneRightManager), { limit: 100 })).accounts.map((a) => a.id);
    expect(ids).not.toContain(superAdmin);
    expect(ids).not.toContain(employeeB);
  });

  // KNOWN-ISSUE: a group-wide grant of any key makes a one-hotel user manager see every account
  it.fails("(b) cannot change a Super Admin's e-mail address", async () => {
    const victim = await createUser();
    await assignRole(victim, 'SA');
    const before = await system((tx) => tx.user.findUniqueOrThrow({ where: { id: victim } }));
    const result = await fails(
      updateAccount(await ctx(ownerManager), victim, { version: before.version, email: `attacker-${newId()}@example.test` }),
    );
    expect(result).toBe('NOT_FOUND');
  });

  // KNOWN-ISSUE: a group-wide grant of any key makes a one-hotel user manager see every account
  it.fails('(c) cannot send a Super Admin a password reset link', async () => {
    const victim = await createUser();
    await assignRole(victim, 'SA');
    expect(await fails(sendPasswordResetLink(await ctx(ownerManager), victim))).toBe('NOT_FOUND');
  });

  it('(c) impact: the reset mail goes to whatever address the account has when the job runs', async () => {
    const victim = await createUser();
    await assignRole(victim, 'SA');
    const address = `changed-${newId()}@example.test`;
    await system((tx) => tx.user.update({ where: { id: victim }, data: { email: address } }));
    sentMail.length = 0;
    await sendAccountMail({ kind: 'PASSWORD_RESET', userId: victim });
    expect(sentMail.at(-1)?.to).toBe(address);
  });

  // KNOWN-ISSUE: a group-wide grant of any key makes a one-hotel user manager see every account
  it.fails("(d) cannot deactivate another hotel's employee", async () => {
    const victim = await userIn('EMP', unitB);
    expect(await fails(deactivateAccount(await ctx(ownerManager), victim, { reason: 'review' }))).toBe('NOT_FOUND');
  });

  // KNOWN-ISSUE: a group-wide grant of any key makes a one-hotel user manager see every account
  it.fails("(e) cannot read a Super Admin's sessions", async () => {
    expect(await fails(userSessions(await ctx(ownerManager), superAdmin))).toBe('NOT_FOUND');
  });

  // KNOWN-ISSUE: a group-wide grant of any key makes a one-hotel user manager see every account
  it.fails("(e) cannot end a Super Admin's sessions", async () => {
    const victim = await createUser();
    await assignRole(victim, 'SA');
    await openSession(victim);
    expect(await fails(adminEndAllSessions(await ctx(ownerManager), victim, client))).toBe('NOT_FOUND');
  });
});

// ── AC3 ─────────────────────────────────────────────────────────────────────

describe('AC3: who counts as "hotel A only" ignores individual rights and planned assignments', () => {
  it('control: an employee with a role in hotel B as well is not found by the hotel A manager', async () => {
    const person = await userIn('EMP', unitA);
    await assign(person, 'EMP', { unitId: unitB });
    expect(await fails(deactivateAccount(await ctx(managerA), person, { reason: 'review' }))).toBe('NOT_FOUND');
  });

  // KNOWN-ISSUE: visibility ignores individual rights outside the manager's hotels
  it.fails("an employee with an individual right in hotel B: the hotel A manager can't change the address", async () => {
    const person = await userIn('EMP', unitA);
    await give(person, 'roster.view_draft', { unitId: unitB });
    const { version } = await system((tx) => tx.user.findUniqueOrThrow({ where: { id: person } }));
    expect(await fails(updateAccount(await ctx(managerA), person, { version, email: `x-${newId()}@example.test` }))).toBe('NOT_FOUND');
  });

  // KNOWN-ISSUE: visibility ignores individual rights outside the manager's hotels
  it.fails("an employee with a group-wide individual right: the hotel A manager can't send a reset link", async () => {
    const person = await userIn('EMP', unitA);
    await give(person, 'admin.system_status_view', 'GROUP_WIDE');
    expect(await fails(sendPasswordResetLink(await ctx(managerA), person))).toBe('NOT_FOUND');
  });

  // KNOWN-ISSUE: visibility ignores planned (future) assignments
  it.fails("an employee who becomes Super Admin tomorrow: the hotel A manager can't deactivate them", async () => {
    const person = await userIn('EMP', unitA);
    await assign(person, 'SA', 'GROUP_WIDE', { validFrom: new Date(Date.now() + DAY) });
    expect(await fails(deactivateAccount(await ctx(managerA), person, { reason: 'review' }))).toBe('NOT_FOUND');
  });
});

// ── AC5, AC6 ────────────────────────────────────────────────────────────────

describe('AC5: roles screen for someone who sees users in hotel A only', () => {
  let roleId: string;
  let holderA: string;
  let holderB: string;

  beforeAll(async () => {
    roleId = newId();
    await createRole(await ctx(superAdmin), roleId, {
      name: `AC5 Rolle ${roleId.slice(-6)}`,
      basedOnRoleId: role('AST'),
      permissionKeys: ['technology.ticket_view'],
    });
    holderA = await userIn('EMP', unitA);
    holderB = await userIn('EMP', unitB);
    await grantRole(await ctx(superAdmin), stale, holderA, newId(), { roleId, scopeType: 'UNIT', scopeUnitId: unitA });
    await grantRole(await ctx(superAdmin), stale, holderB, newId(), { roleId, scopeType: 'UNIT', scopeUnitId: unitB });
  });

  // KNOWN-ISSUE: getRole lists holders of the whole group
  it.fails("getRole does not name holders the reader can't see", async () => {
    const detail = await getRole(await ctx(managerA), roleId);
    expect(detail.holderList.map((h) => h.userId)).toEqual([holderA]);
  });

  // KNOWN-ISSUE: listRoles counts holders of the whole group
  it.fails("listRoles does not count holders the reader can't see", async () => {
    const list = await listRoles(await ctx(managerA));
    expect(list.custom.find((r) => r.id === roleId)?.holders.active).toBe(1);
  });

  it('a Super Admin sees both holders (control)', async () => {
    const detail = await getRole(await ctx(superAdmin), roleId);
    expect(detail.holderList.map((h) => h.userId).sort()).toEqual([holderA, holderB].sort());
  });
});

describe("AC6: the rights editor shows a person's rights in another hotel", () => {
  // KNOWN-ISSUE: userRights shows individual rights in other hotels (unit blanked only)
  it.fails('an individual right in hotel B is not shown to a hotel A reader', async () => {
    const person = await userIn('EMP', unitA);
    const secret = await give(person, 'roster.view_draft', { unitId: unitB }, { reason: 'Secret project in B' });
    const view = await userRights(await ctx(managerA), person).catch((e: unknown) => code(e));
    if (view === 'NOT_FOUND') return;
    expect(typeof view).toBe('object');
    expect((view as Awaited<ReturnType<typeof userRights>>).individual.map((r) => r.id)).not.toContain(secret);
  });

  // KNOWN-ISSUE: userRights shows planned assignments in other hotels (unit blanked only)
  it.fails('a planned assignment in hotel B is not shown to a hotel A reader', async () => {
    const person = await userIn('EMP', unitA);
    const planned = await assign(person, 'DH', { unitId: unitB }, { validFrom: new Date(Date.now() + 3 * DAY) });
    const view = await userRights(await ctx(managerA), person).catch((e: unknown) => code(e));
    if (view === 'NOT_FOUND') return;
    expect((view as Awaited<ReturnType<typeof userRights>>).assignments.map((a) => a.id)).not.toContain(planned);
  });

  it('what it shows today: the right in hotel B with its reason and grantor, unit left empty (evidence)', async () => {
    const person = await userIn('EMP', unitA);
    const secret = await give(person, 'roster.view_draft', { unitId: unitB }, { reason: 'Secret project in B' });
    const view = await userRights(await ctx(managerA), person);
    const row = view.individual.find((r) => r.id === secret);
    // Recorded so the report can say exactly what leaks; not the wanted behaviour.
    expect(row).toMatchObject({ permissionKey: 'roster.view_draft', reason: 'Secret project in B', unit: null });
  });
});

// ── AC7, AC8 ────────────────────────────────────────────────────────────────

describe('AC7: deactivating a custom role that someone still holds without an end (G-20)', () => {
  const newRole = async () => {
    const id = newId();
    await createRole(await ctx(superAdmin), id, {
      name: `AC7 Rolle ${id.slice(-8)}`,
      basedOnRoleId: role('AST'),
      permissionKeys: ['technology.ticket_view'],
    });
    return id;
  };

  // KNOWN-ISSUE: deactivateRole ignores holders whose open-ended assignment starts later
  it.fails('refused when the only holder starts in the future without an end', async () => {
    const id = await newRole();
    const person = await userIn('EMP', unitA);
    await grantRole(await ctx(superAdmin), stale, person, newId(), {
      roleId: id,
      scopeType: 'UNIT',
      scopeUnitId: unitA,
      validFrom: dayPlus(3),
    });
    expect(await fails(deactivateRole(await ctx(superAdmin), id))).toBe('ROLE_IN_USE');
  });

  // KNOWN-ISSUE: deactivateRole ignores holders whose account is deactivated
  it.fails('refused when the only open-ended holder is a deactivated account (reactivation brings them back)', async () => {
    const id = await newRole();
    const person = await userIn('EMP', unitA);
    await grantRole(await ctx(superAdmin), stale, person, newId(), { roleId: id, scopeType: 'UNIT', scopeUnitId: unitA });
    await deactivateAccount(await ctx(superAdmin), person, { reason: 'Leave' });
    expect(await fails(deactivateRole(await ctx(superAdmin), id))).toBe('ROLE_IN_USE');
  });
});

describe('AC8: change profile and what the replaced assignment carried', () => {
  // KNOWN-ISSUE: changeProfile drops the end date of the assignment it replaces
  it.fails('the new profile keeps the end date of the old one', async () => {
    const person = await userIn('EMP', unitB);
    const sa = await ctx(superAdmin);
    const first = await grantRole(sa, stale, person, newId(), {
      roleId: role('DH'),
      scopeType: 'UNIT',
      scopeUnitId: unitA,
      validTo: dayPlus(20),
    });
    const { started } = await changeProfile(await ctx(superAdmin), stale, person, { fromAssignmentId: first.id, roleId: role('AST') });
    expect(started.validTo?.toISOString()).toBe(first.validTo?.toISOString());
  });

  // KNOWN-ISSUE: changeProfile drops the "acting" label of the assignment it replaces
  it.fails('the new profile keeps "acting"', async () => {
    const person = await userIn('EMP', unitB);
    const first = await assign(person, 'DH', { unitId: unitA }, { acting: true });
    await changeProfile(await ctx(superAdmin), stale, person, { fromAssignmentId: first, roleId: role('AST') });
    const rows = await system((tx) => tx.roleAssignment.findMany({ where: { userId: person, roleId: role('AST') } }));
    expect(rows[0]?.acting).toBe(true);
  });

  // KNOWN-ISSUE: change profile of a planned assignment starts the new profile today, before the planned start
  it.fails('changing a planned assignment does not start the new profile before the planned day', async () => {
    const person = await userIn('EMP', unitB);
    const sa = await ctx(superAdmin);
    const planned = await grantRole(sa, stale, person, newId(), {
      roleId: role('DH'),
      scopeType: 'UNIT',
      scopeUnitId: unitA,
      validFrom: dayPlus(10),
    });
    const { started } = await changeProfile(await ctx(superAdmin), stale, person, { fromAssignmentId: planned.id, roleId: role('AST') });
    expect(started.validFrom.getTime()).toBeGreaterThanOrEqual(berlinDayStart(dayPlus(10)).getTime());
  });
});

// ── AC2 ─────────────────────────────────────────────────────────────────────

describe('AC2: support accounts get rights only through support access (P-1, P-6)', () => {
  const supportAccount = async () => {
    const id = await createUser({ kind: 'SUPPORT' });
    return id;
  };

  // KNOWN-ISSUE: support role assignable as an ordinary role, without an end date
  it.fails('the support role cannot be given in one hotel as an ordinary assignment without an end', async () => {
    const support = await supportAccount();
    const result = await fails(
      grantRole(await ctx(superAdmin), fresh(), support, newId(), { roleId: role('SUP'), scopeType: 'UNIT', scopeUnitId: unitA }),
    );
    expect(result).not.toBe('resolved');
  });

  it('impact: after such an assignment the support account can act with no support access running', async () => {
    const support = await supportAccount();
    await grantRole(await ctx(superAdmin), fresh(), support, newId(), { roleId: role('SUP'), scopeType: 'UNIT', scopeUnitId: unitA });
    clearGrantCache();
    const context = await ctx(support, new Date(Date.now() + 400 * DAY));
    expect(context.grants.unitIds).toContain(unitA);
    expect(context.supportAccessGrantId).toBeUndefined();
  });

  // KNOWN-ISSUE: support role assignable group-wide
  it.fails('the support role cannot be given group-wide', async () => {
    const support = await supportAccount();
    const result = await fails(
      grantRole(await ctx(superAdmin), fresh(), support, newId(), { roleId: role('SUP'), scopeType: 'GROUP_WIDE', reason: 'review' }),
    );
    expect(result).not.toBe('resolved');
  });

  // KNOWN-ISSUE: individual rights grantable to a support account outside support access
  it.fails('a support account cannot get an individual edit right', async () => {
    const support = await supportAccount();
    const result = await fails(
      grantRight(await ctx(superAdmin), fresh(), support, newId(), {
        permissionKey: 'roster.edit',
        effect: 'GRANT',
        scopeType: 'UNIT',
        scopeUnitId: unitA,
      }),
    );
    expect(result).not.toBe('resolved');
  });

  // KNOWN-ISSUE: a support account can be created with first roles (permanent support access)
  it.fails('a support account cannot be created with a first role', async () => {
    const id = newId();
    const result = await fails(
      createAccount(await ctx(superAdmin), fresh(), id, {
        kind: 'SUPPORT',
        email: `support-${id}@example.test`,
        firstName: 'Sam',
        lastName: 'Support',
        assignments: [{ id: newId(), roleId: role('SUP'), scopeType: 'UNIT', scopeUnitId: unitA }],
      }),
    );
    expect(result).not.toBe('resolved');
  });

  // KNOWN-ISSUE: change profile turns a support grant's assignment into a permanent one
  it.fails("a support grant's assignment cannot be changed to another (SUP-based) profile", async () => {
    const sa = await ctx(superAdmin);
    const customId = newId();
    await createRole(sa, customId, {
      name: `AC2 Support ${customId.slice(-6)}`,
      basedOnRoleId: role('SUP'),
      permissionKeys: ['admin.settings_view'],
    });
    const support = await supportAccount();
    const grantId = newId();
    await grantSupportAccess(await ctx(superAdmin), fresh(), grantId, {
      supportUserId: support,
      unitId: unitA,
      areas: ['roster-time'],
      endsAt: new Date(Date.now() + 2 * HOUR),
      reason: 'Check',
    });
    const tied = await system((tx) => tx.roleAssignment.findFirstOrThrow({ where: { userId: support, source: 'SUPPORT_GRANT' } }));
    const result = await fails(changeProfile(await ctx(superAdmin), stale, support, { fromAssignmentId: tied.id, roleId: customId }));
    expect(result).not.toBe('resolved');
  });

  // KNOWN-ISSUE: a hotel-level user manager can create a support account with a permanent support role
  it.fails('a hotel A user manager cannot create a support account with the support role in hotel A', async () => {
    const id = newId();
    const result = await fails(
      createAccount(await ctx(managerA), fresh(), id, {
        kind: 'SUPPORT',
        email: `support-a-${id}@example.test`,
        firstName: 'Sam',
        lastName: 'Support',
        assignments: [{ id: newId(), roleId: role('SUP'), scopeType: 'UNIT', scopeUnitId: unitA }],
      }),
    );
    expect(result).not.toBe('resolved');
  });

  // KNOWN-ISSUE: a support grant's role assignment can be ended one by one (revokeRight refuses the same for its rights)
  it.fails("a support grant's role assignment cannot be ended on its own (end the grant instead)", async () => {
    const support = await supportAccount();
    await grantSupportAccess(await ctx(superAdmin), fresh(), newId(), {
      supportUserId: support,
      unitId: unitA,
      areas: ['roster-time'],
      endsAt: new Date(Date.now() + 2 * HOUR),
      reason: 'Check',
    });
    const tied = await system((tx) => tx.roleAssignment.findFirstOrThrow({ where: { userId: support, source: 'SUPPORT_GRANT' } }));
    expect(await fails(endRoleAssignment(await ctx(superAdmin), support, tied.id))).toBe('INVALID_STATE');
  });
});

// ── AC9 ─────────────────────────────────────────────────────────────────────

describe('AC9: foreseeable database conflicts come back as AppErrors', () => {
  const internal = (email: string) => ({ kind: 'INTERNAL' as const, email, firstName: 'Par', lastName: 'Allel' });

  // KNOWN-ISSUE: two simultaneous creates with the same id: the second gets a raw unique violation (500)
  it.fails('two creates of the same account id at the same moment: one creates, the other returns it or a 4xx', async () => {
    const id = newId();
    const email = `same-id-${id}@example.test`;
    const outcomes = await race(
      `LOCK TABLE audit.entries IN EXCLUSIVE MODE`,
      [],
      [
        async () => createAccount(await ctx(superAdmin), stale, id, internal(email)),
        async () => createAccount(await ctx(superAdmin), stale, id, internal(email)),
      ],
    );
    expect(outcomes.every(isAppErrorOrOk)).toBe(true);
  });

  // KNOWN-ISSUE: two simultaneous creates with the same address: the second gets a raw unique violation (500)
  it.fails('two creates with the same address at the same moment: one EMAIL_TAKEN', async () => {
    const email = `same-mail-${newId()}@example.test`;
    const outcomes = await race(
      `LOCK TABLE audit.entries IN EXCLUSIVE MODE`,
      [],
      [
        async () => createAccount(await ctx(superAdmin), stale, newId(), internal(email)),
        async () => createAccount(await ctx(superAdmin), stale, newId(), internal(email)),
      ],
    );
    expect(codes(outcomes)).toEqual(['EMAIL_TAKEN', 'ok']);
  });

  it('the same address again later, in other case and with spaces, is EMAIL_TAKEN (create and update)', async () => {
    const sa = await ctx(superAdmin);
    const id = newId();
    await createAccount(sa, stale, id, internal(`Case-${id}@Example.test`));
    expect(await fails(createAccount(sa, stale, newId(), internal(`  CASE-${id}@EXAMPLE.TEST `)))).toBe('EMAIL_TAKEN');
    const other = newId();
    const created = await createAccount(sa, stale, other, internal(`other-${other}@example.test`));
    expect(await fails(updateAccount(sa, other, { version: created.version, email: ` case-${id}@EXAMPLE.test` }))).toBe('EMAIL_TAKEN');
  });

  // KNOWN-ISSUE: custom role names are compared case-sensitively
  it.fails('a custom role name that differs only in case is ROLE_NAME_TAKEN', async () => {
    const sa = await ctx(superAdmin);
    const tag = newId().slice(-6);
    await createRole(sa, newId(), { name: `Nachtdienst ${tag}`, basedOnRoleId: role('AST'), permissionKeys: [] });
    expect(await fails(createRole(sa, newId(), { name: `NACHTDIENST ${tag}`, basedOnRoleId: role('AST'), permissionKeys: [] }))).toBe(
      'ROLE_NAME_TAKEN',
    );
  });

  // KNOWN-ISSUE: a custom role may take another role's English name
  it.fails("a custom role named like another role's English name is ROLE_NAME_TAKEN", async () => {
    // GROUP_MANAGER is "Gruppenleitung" in German and "Group manager" in English.
    expect(
      await fails(createRole(await ctx(superAdmin), newId(), { name: 'Group manager', basedOnRoleId: role('AST'), permissionKeys: [] })),
    ).toBe('ROLE_NAME_TAKEN');
  });

  // KNOWN-ISSUE: two simultaneous custom roles with the same name: raw unique violation on the key
  it.fails('two custom roles with the same name at the same moment: one ROLE_NAME_TAKEN', async () => {
    const name = `Gleichzeitig ${newId().slice(-6)}`;
    const outcomes = await race(
      `SELECT 1 FROM permissions WHERE key = 'technology.ticket_view' FOR UPDATE`,
      [],
      [
        async () =>
          createRole(await ctx(superAdmin), newId(), { name, basedOnRoleId: role('AST'), permissionKeys: ['technology.ticket_view'] }),
        async () =>
          createRole(await ctx(superAdmin), newId(), { name, basedOnRoleId: role('AST'), permissionKeys: ['technology.ticket_view'] }),
      ],
    );
    expect(codes(outcomes)).toEqual(['ROLE_NAME_TAKEN', 'ok']);
  });

  // KNOWN-ISSUE: two simultaneous role edits with the same version (same rights): raw unique violation
  it.fails('two edits of a role from the same version at the same moment (same rights): one VERSION_CONFLICT', async () => {
    const id = newId();
    const created = await createRole(await ctx(superAdmin), id, {
      name: `Version ${id.slice(-6)}`,
      basedOnRoleId: role('AST'),
      permissionKeys: [],
    });
    const outcomes = await race(
      `SELECT 1 FROM roles WHERE id = $1 FOR UPDATE`,
      [id],
      [
        async () => setRolePermissions(await ctx(superAdmin), id, { version: created.version, permissionKeys: ['technology.ticket_view'] }),
        async () => setRolePermissions(await ctx(superAdmin), id, { version: created.version, permissionKeys: ['technology.ticket_view'] }),
      ],
    );
    expect(codes(outcomes)).toEqual(['VERSION_CONFLICT', 'ok']);
  });

  // KNOWN-ISSUE: two simultaneous role edits with the same version (different rights): both accepted, one lost
  it.fails('two edits of a role from the same version at the same moment (different rights): one VERSION_CONFLICT', async () => {
    const id = newId();
    const created = await createRole(await ctx(superAdmin), id, {
      name: `Version2 ${id.slice(-6)}`,
      basedOnRoleId: role('AST'),
      permissionKeys: [],
    });
    const outcomes = await race(
      `SELECT 1 FROM roles WHERE id = $1 FOR UPDATE`,
      [id],
      [
        async () => setRolePermissions(await ctx(superAdmin), id, { version: created.version, permissionKeys: ['technology.ticket_view'] }),
        async () =>
          setRolePermissions(await ctx(superAdmin), id, { version: created.version, permissionKeys: ['technology.ticket_review'] }),
      ],
    );
    expect(codes(outcomes)).toEqual(['VERSION_CONFLICT', 'ok']);
  });

  // KNOWN-ISSUE: a stale account edit racing a fresh one: both accepted (lost update)
  it.fails('two edits of an account from the same version at the same moment: one VERSION_CONFLICT', async () => {
    const person = await userIn('EMP', unitA);
    const { version } = await system((tx) => tx.user.findUniqueOrThrow({ where: { id: person } }));
    const outcomes = await race(
      `SELECT 1 FROM users WHERE id = $1 FOR UPDATE`,
      [person],
      [
        async () => updateAccount(await ctx(superAdmin), person, { version, firstName: 'Erste' }),
        async () => updateAccount(await ctx(superAdmin), person, { version, lastName: 'Zweite' }),
      ],
    );
    expect(codes(outcomes)).toEqual(['VERSION_CONFLICT', 'ok']);
  });

  it('observation: a hotel A creator learns that an address belongs to an account in hotel B (EMAIL_TAKEN)', async () => {
    const { email } = await system((tx) => tx.user.findUniqueOrThrow({ where: { id: employeeB } }));
    expect(await fails(createAccount(await ctx(managerA), stale, newId(), internal(email)))).toBe('EMAIL_TAKEN');
    // The same for a correction of an address of their own hotel.
    const person = await userIn('EMP', unitA);
    const { version } = await system((tx) => tx.user.findUniqueOrThrow({ where: { id: person } }));
    expect(await fails(updateAccount(await ctx(managerA), person, { version, email }))).toBe('EMAIL_TAKEN');
  });
});

// ── PN5, PN6, PN10 ──────────────────────────────────────────────────────────

describe('PN5, PN6, PN10', () => {
  // KNOWN-ISSUE: an owner's additional right needs a reason only on the screen
  it.fails('PN5: an additional right for an owner without a reason is refused', async () => {
    const ownerAccount = await createUser({ kind: 'OWNER_INVESTOR' });
    await assign(ownerAccount, 'OWN', 'GROUP_WIDE');
    const result = await fails(
      grantRight(await ctx(superAdmin), stale, ownerAccount, newId(), {
        permissionKey: 'roster.view_draft',
        effect: 'GRANT',
        scopeType: 'UNIT',
        scopeUnitId: unitA,
        validTo: dayPlus(5),
      }),
    );
    expect(result).toBe('REASON_REQUIRED');
  });

  // KNOWN-ISSUE: admin.group_hierarchy_manage is checked nowhere
  it.fails('PN6: with group_hierarchy_manage denied, adding a group manager is refused', async () => {
    const admin = await createUser();
    await assignRole(admin, 'SA');
    await give(admin, 'admin.group_hierarchy_manage', 'GROUP_WIDE', { effect: 'DENY', reason: 'No hierarchy changes' });
    const context = await ctx(admin);
    expect(context.grants.group.has('admin.group_hierarchy_manage')).toBe(false);
    const person = await userIn('EMP', unitA);
    expect(await fails(setGroupManager(context, fresh(), person, { allHotels: false, unitIds: [unitA] }))).toBe('PERMISSION_DENIED');
  });

  // KNOWN-ISSUE: admin.group_hierarchy_manage is checked nowhere (hotel director; see the report on scope)
  it.fails('PN6: with group_hierarchy_manage denied, changing a hotel director is refused', async () => {
    const admin = await createUser();
    await assignRole(admin, 'SA');
    await give(admin, 'admin.group_hierarchy_manage', 'GROUP_WIDE', { effect: 'DENY', reason: 'No hierarchy changes' });
    const hotel = await createUnit('RVH');
    const person = await createUser();
    clearGrantCache();
    expect(await fails(changeHotelDirector(await ctx(admin), fresh(), hotel, { userId: person, acting: false }))).toBe('PERMISSION_DENIED');
  });

  // KNOWN-ISSUE: grantRight has no duplicate check
  it.fails('PN10: the same right, person and hotel twice is refused the second time', async () => {
    const person = await userIn('EMP', unitA);
    const input = { permissionKey: 'roster.view_draft', effect: 'GRANT' as const, scopeType: 'UNIT' as const, scopeUnitId: unitA };
    await grantRight(await ctx(superAdmin), stale, person, newId(), input);
    expect(await fails(grantRight(await ctx(superAdmin), stale, person, newId(), input))).toBe('INVALID_STATE');
  });
});

// ── Coverage: accounts ──────────────────────────────────────────────────────

describe('accounts: happy paths, validation and state', () => {
  it('a hotel A user manager creates an internal account with a first role in A and sees it afterwards', async () => {
    const id = newId();
    const created = await createAccount(await ctx(managerA), stale, id, {
      kind: 'INTERNAL',
      email: `  Neu-${id}@Example.TEST `,
      firstName: '  Lea ',
      lastName: ' Brandt  ',
      assignments: [{ id: newId(), roleId: role('EMP'), scopeType: 'UNIT', scopeUnitId: unitA }],
    });
    expect(created).toMatchObject({
      email: `neu-${id}@example.test`,
      firstName: 'Lea',
      lastName: 'Brandt',
      displayName: 'Lea Brandt',
      status: 'INVITED',
    });
    expect((await getAccount(await ctx(managerA), id)).id).toBe(id);
    // The same request again returns the same account.
    expect(
      (
        await createAccount(await ctx(managerA), stale, id, {
          kind: 'INTERNAL',
          email: `other-${id}@example.test`,
          firstName: 'X',
          lastName: 'Y',
        })
      ).email,
    ).toBe(`neu-${id}@example.test`);
  });

  it('a hotel A user manager cannot give a first role in hotel B, and nothing is left behind', async () => {
    const id = newId();
    const result = await fails(
      createAccount(await ctx(managerA), stale, id, {
        kind: 'INTERNAL',
        email: `b-${id}@example.test`,
        firstName: 'A',
        lastName: 'B',
        assignments: [{ id: newId(), roleId: role('EMP'), scopeType: 'UNIT', scopeUnitId: unitB }],
      }),
    );
    expect(result).toBe('UNIT_OUT_OF_SCOPE');
    expect(await system((tx) => tx.user.findUnique({ where: { id } }))).toBeNull();
  });

  // KNOWN-ISSUE: a hotel-scoped creator's retry of an account created without a role answers 404
  it.fails('a retry of a create without a first role returns the account to the hotel manager who made it', async () => {
    const id = newId();
    const input = { kind: 'INTERNAL' as const, email: `norole-${id}@example.test`, firstName: 'Ohne', lastName: 'Rolle' };
    await createAccount(await ctx(managerA), stale, id, input);
    expect((await createAccount(await ctx(managerA), stale, id, input)).id).toBe(id);
  });

  it("a retry with the id of another hotel's account is not found", async () => {
    expect(
      await fails(
        createAccount(await ctx(managerA), stale, employeeB, {
          kind: 'INTERNAL',
          email: `x-${newId()}@example.test`,
          firstName: 'A',
          lastName: 'B',
        }),
      ),
    ).toBe('NOT_FOUND');
  });

  it('a support account can be created without roles and is shown as invited', async () => {
    const id = newId();
    const created = await createAccount(await ctx(superAdmin), stale, id, {
      kind: 'SUPPORT',
      email: `sup-${id}@example.test`,
      firstName: 'Sam',
      lastName: 'Support',
      organisationName: ' Webforest ',
    });
    expect(created).toMatchObject({ kind: 'SUPPORT', badge: 'INVITED', organisationName: 'Webforest', roles: [] });
  });

  it('a reset link is refused for a deactivated account; an invitation for a deactivated one too', async () => {
    const person = await userIn('EMP', unitA);
    await deactivateAccount(await ctx(superAdmin), person, { reason: 'Left' });
    expect(await fails(sendPasswordResetLink(await ctx(superAdmin), person))).toBe('INVALID_STATE');
    expect(await fails(resendInvitation(await ctx(superAdmin), person))).toBe('INVALID_STATE');
    expect(await fails(updateAccount(await ctx(superAdmin), person, { version: 999, firstName: 'x' }))).toBe('VERSION_CONFLICT');
  });

  it('an update with nothing new changes nothing and keeps the version', async () => {
    const person = await userIn('EMP', unitA);
    const before = await getAccount(await ctx(superAdmin), person);
    const after = await updateAccount(await ctx(superAdmin), person, { version: before.version, firstName: ` ${before.firstName} ` });
    expect(after.version).toBe(before.version);
  });

  it('lists with limits, pages and filters', async () => {
    const sa = await ctx(superAdmin);
    expect((await listAccounts(sa, { limit: 0 })).pagination.limit).toBe(1);
    expect((await listAccounts(sa, { limit: 500 })).pagination.limit).toBe(100);
    const beyond = await listAccounts(sa, { page: 10_000, limit: 100 });
    expect(beyond.accounts).toEqual([]);
    expect(beyond.pagination.total).toBeGreaterThan(0);
    expect((await listAccounts(sa, { page: -3 })).pagination.page).toBe(1);
    const support = await listAccounts(sa, { filter: 'SUPPORT', limit: 100 });
    expect(support.accounts.every((a) => a.kind === 'SUPPORT')).toBe(true);
    const external = await listAccounts(sa, { filter: 'EXTERNAL', limit: 100 });
    expect(external.accounts.every((a) => ['PAYROLL_OFFICE', 'TAX_OFFICE', 'OWNER_INVESTOR'].includes(a.kind))).toBe(true);
    const inB = (await listAccounts(sa, { unitId: unitB, limit: 100 })).accounts.map((a) => a.id);
    expect(inB).toContain(employeeB);
    expect(inB).not.toContain(employeeA);
    const { displayName } = await system((tx) => tx.user.findUniqueOrThrow({ where: { id: employeeB } }));
    expect((await listAccounts(sa, { q: `  ${displayName.toUpperCase()} `, limit: 100 })).accounts.map((a) => a.id)).toContain(employeeB);
    expect((await listAccounts(sa, { roleId: role('LA'), unitId: unitB, limit: 100 })).accounts.map((a) => a.id)).toContain(directorB);
    // A hotel A manager's list filtered to hotel B is empty.
    expect((await listAccounts(await ctx(managerA), { unitId: unitB, limit: 100 })).accounts.filter((a) => a.id === employeeB)).toEqual([]);
  });
});

// ── Coverage: granting ──────────────────────────────────────────────────────

describe('granting: validation, boundaries and wrong ids', () => {
  it('dates: end before start, a day in the past, today, and an end on the start day', async () => {
    const sa = await ctx(superAdmin);
    const person = await userIn('EMP', unitB);
    const base = { roleId: role('DH'), scopeType: 'UNIT' as const, scopeUnitId: unitA };
    expect(await fails(grantRole(sa, stale, person, newId(), { ...base, validFrom: dayPlus(5), validTo: dayPlus(2) }))).toBe(
      'VALIDATION_ERROR',
    );
    expect(await fails(grantRole(sa, stale, person, newId(), { ...base, validFrom: dayPlus(-1) }))).toBe('VALIDATION_ERROR');
    expect(await fails(grantRole(sa, stale, person, newId(), { ...base, validTo: dayPlus(-1) }))).toBe('VALIDATION_ERROR');
    const today = await grantRole(sa, stale, person, newId(), { ...base, validFrom: dayPlus(0), validTo: dayPlus(0) });
    expect(today.validFrom.getTime()).toBeLessThanOrEqual(Date.now());
    expect(today.validTo?.getTime()).toBeGreaterThan(Date.now());
    const right = { permissionKey: 'roster.view_draft', effect: 'GRANT' as const, scopeType: 'UNIT' as const, scopeUnitId: unitA };
    expect(await fails(grantRight(sa, stale, person, newId(), { ...right, validFrom: dayPlus(5), validTo: dayPlus(2) }))).toBe(
      'VALIDATION_ERROR',
    );
    expect(await fails(grantRight(sa, stale, person, newId(), { ...right, validFrom: dayPlus(-1) }))).toBe('VALIDATION_ERROR');
    expect(await fails(endRoleAssignment(sa, person, today.id, { endOn: dayPlus(-1) }))).toBe('VALIDATION_ERROR');
  });

  it('unknown role, unknown right, unknown unit and a reach the right does not allow', async () => {
    const sa = await ctx(superAdmin);
    const person = await userIn('EMP', unitB);
    expect(await fails(grantRole(sa, stale, person, newId(), { roleId: newId(), scopeType: 'UNIT', scopeUnitId: unitA }))).toBe(
      'VALIDATION_ERROR',
    );
    expect(
      await fails(
        grantRight(sa, stale, person, newId(), {
          permissionKey: 'roster.unknown_key',
          effect: 'GRANT',
          scopeType: 'UNIT',
          scopeUnitId: unitA,
        }),
      ),
    ).toBe('VALIDATION_ERROR');
    expect(
      await fails(
        grantRight(sa, stale, person, newId(), {
          permissionKey: 'roster.publish',
          effect: 'GRANT',
          recordScope: 'SUMMARY',
          scopeType: 'UNIT',
          scopeUnitId: unitA,
        }),
      ),
    ).toBe('VALIDATION_ERROR');
    const unknownUnit = await grantRole(sa, stale, person, newId(), { roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: newId() }).then(
      () => 'resolved',
      (e: unknown) => (e instanceof AppError ? `${e.code} ${e.status}` : 'non-app-error'),
    );
    // Recorded: an unknown unit is refused as an AppError (code and status in the report).
    expect(unknownUnit).toMatch(/^[A-Z_]+ 4\d\d$/);
    expect(await fails(grantRight(sa, stale, person, newId(), { effect: 'GRANT', scopeType: 'UNIT', scopeUnitId: unitA }))).toBe(
      'VALIDATION_ERROR',
    );
    expect(await fails(grantRole(sa, stale, person, newId(), { roleId: role('DH'), scopeType: 'UNIT' }))).toBe('VALIDATION_ERROR');
  });

  it('ids that belong to another person than the one named are not found', async () => {
    const sa = await ctx(superAdmin);
    const first = await userIn('EMP', unitB);
    const second = await userIn('EMP', unitB);
    const assignment = await grantRole(sa, stale, first, newId(), { roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: unitA });
    const override = await grantRight(sa, stale, first, newId(), {
      permissionKey: 'roster.view_draft',
      effect: 'GRANT',
      scopeType: 'UNIT',
      scopeUnitId: unitA,
    });
    expect(await fails(endRoleAssignment(sa, second, assignment.id))).toBe('NOT_FOUND');
    expect(await fails(revokeRight(sa, second, override.id))).toBe('NOT_FOUND');
    expect(await fails(grantRole(sa, stale, second, assignment.id, { roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: unitA }))).toBe(
      'NOT_FOUND',
    );
    expect(
      await fails(
        grantRight(sa, stale, second, override.id, {
          permissionKey: 'roster.view_draft',
          effect: 'GRANT',
          scopeType: 'UNIT',
          scopeUnitId: unitA,
        }),
      ),
    ).toBe('NOT_FOUND');
    expect(await fails(changeProfile(sa, stale, second, { fromAssignmentId: assignment.id, roleId: role('AST') }))).toBe('NOT_FOUND');
    // The first person's assignment and right are untouched.
    const row = await system((tx) => tx.roleAssignment.findUniqueOrThrow({ where: { id: assignment.id } }));
    expect(row.endedAt).toBeNull();
  });

  it('revoking a revoked right changes nothing and writes no second audit entry; ending an ended assignment likewise', async () => {
    const sa = await ctx(superAdmin);
    const person = await userIn('EMP', unitB);
    const override = await grantRight(sa, stale, person, newId(), {
      permissionKey: 'roster.view_draft',
      effect: 'GRANT',
      scopeType: 'UNIT',
      scopeUnitId: unitA,
    });
    const first = await revokeRight(sa, person, override.id, { reason: 'Done' });
    const again = await revokeRight(await ctx(superAdmin, new Date(Date.now() + 1000)), person, override.id, { reason: 'Again' });
    expect(again.revokedAt?.toISOString()).toBe(first.revokedAt?.toISOString());
    expect((await auditOf(override.id)).filter((e) => e.action === 'UPDATE')).toHaveLength(1);
    const assignment = await grantRole(sa, stale, person, newId(), { roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: unitA });
    await endRoleAssignment(sa, person, assignment.id);
    await endRoleAssignment(await ctx(superAdmin, new Date(Date.now() + 1000)), person, assignment.id);
    expect((await auditOf(assignment.id)).filter((e) => e.action === 'UPDATE')).toHaveLength(1);
  });

  it('the same role twice in one scope is refused; in another scope it is allowed', async () => {
    const sa = await ctx(superAdmin);
    const person = await userIn('EMP', unitB);
    await grantRole(sa, stale, person, newId(), { roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: unitA });
    expect(
      await fails(
        grantRole(sa, stale, person, newId(), { roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: unitA, validFrom: dayPlus(3) }),
      ),
    ).toBe('INVALID_STATE');
    await grantRole(sa, stale, person, newId(), { roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: unitB });
  });

  it('the hotel A manager: hotel B, group-wide, central-only, sensitive not held, self, and roles management', async () => {
    const la = await ctx(managerA);
    const right = { permissionKey: 'roster.view_draft', effect: 'GRANT' as const };
    expect(await fails(grantRight(la, stale, employeeA, newId(), { ...right, scopeType: 'UNIT', scopeUnitId: unitB }))).toBe(
      'UNIT_OUT_OF_SCOPE',
    );
    expect(await fails(grantRight(la, stale, employeeA, newId(), { ...right, scopeType: 'GROUP_WIDE', reason: 'x' }))).toBe(
      'CROSS_PROPERTY_CENTRAL_ONLY',
    );
    expect(await fails(grantRight(la, stale, employeeA, newId(), { ...right, scopeType: 'ALL_HOTELS', reason: 'x' }))).toBe(
      'CROSS_PROPERTY_CENTRAL_ONLY',
    );
    expect(
      await fails(
        grantRight(la, stale, employeeA, newId(), {
          permissionKey: 'time.month_close',
          effect: 'GRANT',
          scopeType: 'UNIT',
          scopeUnitId: unitA,
        }),
      ),
    ).toBe('CROSS_PROPERTY_CENTRAL_ONLY');
    expect(
      await fails(
        grantRight(la, fresh(), employeeA, newId(), {
          permissionKey: 'hr.bank_view',
          effect: 'GRANT',
          scopeType: 'UNIT',
          scopeUnitId: unitA,
          validTo: dayPlus(3),
          reason: 'x',
        }),
      ),
    ).toBe('PERMISSION_DENIED');
    expect(await fails(grantRight(la, stale, managerA, newId(), { ...right, scopeType: 'UNIT', scopeUnitId: unitA }))).toBe(
      'SELF_GRANT_NOT_ALLOWED',
    );
    expect(await fails(createRole(la, newId(), { name: 'Nope', basedOnRoleId: role('AST'), permissionKeys: [] }))).toBe(
      'PERMISSION_DENIED',
    );
    expect(await fails(listRoles(await ctx(employeeA)))).toBe('PERMISSION_DENIED');
  });

  it('every write on a hotel B person is NOT_FOUND for the hotel A manager, and so is reading', async () => {
    const la = await ctx(managerA);
    const sa = await ctx(superAdmin);
    const person = await userIn('EMP', unitB);
    const assignment = await system((tx) => tx.roleAssignment.findFirstOrThrow({ where: { userId: person } }));
    const override = await grantRight(sa, stale, person, newId(), {
      permissionKey: 'roster.view_draft',
      effect: 'GRANT',
      scopeType: 'UNIT',
      scopeUnitId: unitB,
    });
    const { version } = await system((tx) => tx.user.findUniqueOrThrow({ where: { id: person } }));
    const calls: [string, () => Promise<unknown>][] = [
      ['getAccount', () => getAccount(la, person)],
      ['userRights', () => userRights(la, person)],
      ['userSessions', () => userSessions(la, person)],
      ['updateAccount', () => updateAccount(la, person, { version, firstName: 'X' })],
      ['deactivateAccount', () => deactivateAccount(la, person, { reason: 'x' })],
      ['reactivateAccount', () => reactivateAccount(la, person, { reason: 'x' })],
      ['resendInvitation', () => resendInvitation(la, person)],
      ['sendPasswordResetLink', () => sendPasswordResetLink(la, person)],
      ['assignRole', () => grantRole(la, stale, person, newId(), { roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: unitA })],
      ['endRoleAssignment', () => endRoleAssignment(la, person, assignment.id)],
      [
        'grantRight',
        () =>
          grantRight(la, stale, person, newId(), {
            permissionKey: 'roster.view_draft',
            effect: 'GRANT',
            scopeType: 'UNIT',
            scopeUnitId: unitA,
          }),
      ],
      ['revokeRight', () => revokeRight(la, person, override.id)],
      ['changeProfile', () => changeProfile(la, stale, person, { fromAssignmentId: assignment.id, roleId: role('DH') })],
      ['restoreDefaultProfile', () => restoreDefaultProfile(la, person, { reason: 'x' })],
      ['setFieldVisibility', () => setFieldVisibility(la, stale, person, 'hr.employee.bank', { visible: false, unitId: unitA })],
      ['setGroupManager', () => setGroupManager(la, stale, person, { allHotels: false, unitIds: [unitA] })],
      ['adminEndAllSessions', () => adminEndAllSessions(la, person, client)],
    ];
    const results: Record<string, string> = {};
    for (const [name, call] of calls) results[name] = await fails(call());
    expect(results).toEqual(Object.fromEntries(calls.map(([name]) => [name, 'NOT_FOUND'])));
    expect((await system((tx) => tx.user.findUniqueOrThrow({ where: { id: person } }))).status).toBe('ACTIVE');
  });
});

// ── Coverage: support access ────────────────────────────────────────────────

describe('support access: wrong states', () => {
  it('ending after expiry is INVALID_STATE; a planned one can be ended; the length counts from a planned start; an id reused for another account', async () => {
    const sa = await ctx(superAdmin);
    const support = await createUser({ kind: 'SUPPORT' });
    const id = newId();
    const endsAt = new Date(Date.now() + HOUR);
    await grantSupportAccess(sa, fresh(), id, { supportUserId: support, unitId: unitA, areas: ['roster-time'], endsAt, reason: 'Check' });
    const later = new Date(endsAt.getTime() + 60_000);
    expect(await fails(endSupportAccess(await ctx(superAdmin, later), id))).toBe('INVALID_STATE');
    await expireSupportAccess(later);
    expect(await fails(endSupportAccess(await ctx(superAdmin, later), id))).toBe('INVALID_STATE');

    const planned = newId();
    const startsAt = new Date(Date.now() + 5 * HOUR);
    const view = await grantSupportAccess(await ctx(superAdmin), fresh(), planned, {
      supportUserId: support,
      unitId: unitB,
      areas: ['roster-time'],
      startsAt,
      endsAt: new Date(startsAt.getTime() + 2 * HOUR),
      reason: 'Planned',
    });
    expect(view.state).toBe('PLANNED');
    expect((await endSupportAccess(await ctx(superAdmin), planned)).state).toBe('ENDED');
    // The duration counts from the planned start, not from now.
    const tooLong = newId();
    expect(
      await fails(
        grantSupportAccess(await ctx(superAdmin), fresh(), tooLong, {
          supportUserId: support,
          unitId: unitA,
          areas: ['roster-time'],
          startsAt,
          endsAt: new Date(startsAt.getTime() + 73 * HOUR),
          reason: 'Long',
        }),
      ),
    ).toBe('SUPPORT_DURATION_TOO_LONG');
    // The same id for another support account is not found.
    expect(
      await fails(
        grantSupportAccess(await ctx(superAdmin), fresh(), id, {
          supportUserId: await createUser({ kind: 'SUPPORT' }),
          unitId: unitA,
          areas: ['roster-time'],
          endsAt,
          reason: 'x',
        }),
      ),
    ).toBe('NOT_FOUND');
  });

  it('a deactivated support account gets no access; a hotel A manager cannot grant support access', async () => {
    const support = await createUser({ kind: 'SUPPORT' });
    await deactivateAccount(await ctx(superAdmin), support, { reason: 'Contract ended' });
    const base = { supportUserId: support, unitId: unitA, areas: ['roster-time'], endsAt: new Date(Date.now() + HOUR), reason: 'x' };
    expect(await fails(grantSupportAccess(await ctx(superAdmin), fresh(), newId(), base))).toBe('INVALID_STATE');
    expect(await fails(grantSupportAccess(await ctx(managerA), fresh(), newId(), base))).toBe('PERMISSION_DENIED');
  });
});

// ── Coverage: every change writes its audit entry ──────────────────────────

describe('audit', () => {
  it('each account, granting, role, group and support change writes an entry', async () => {
    const sa = await ctx(superAdmin);
    const id = newId();
    const account = await createAccount(sa, stale, id, {
      kind: 'INTERNAL',
      email: `audit-${id}@example.test`,
      firstName: 'Audit',
      lastName: 'Trail',
      assignments: [{ id: newId(), roleId: role('EMP'), scopeType: 'UNIT', scopeUnitId: unitA }],
    });
    await updateAccount(sa, id, { version: account.version, lastName: 'Trail-Neu' });
    await resendInvitation(await ctx(superAdmin, new Date(Date.now() + 10 * 60_000)), id);
    await deactivateAccount(await ctx(superAdmin), id, { reason: 'Audit off' });
    await reactivateAccount(await ctx(superAdmin), id, { reason: 'Audit on' });
    const dh = await grantRole(await ctx(superAdmin), stale, id, newId(), { roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: unitA });
    await changeProfile(await ctx(superAdmin), stale, id, { fromAssignmentId: dh.id, roleId: role('AST') });
    const right = await grantRight(await ctx(superAdmin), stale, id, newId(), {
      permissionKey: 'roster.view_draft',
      effect: 'GRANT',
      scopeType: 'UNIT',
      scopeUnitId: unitA,
    });
    await revokeRight(await ctx(superAdmin), id, right.id, { reason: 'Audit revoke' });
    await grantRight(await ctx(superAdmin), stale, id, newId(), {
      permissionKey: 'roster.publish',
      effect: 'GRANT',
      scopeType: 'UNIT',
      scopeUnitId: unitA,
    });
    await restoreDefaultProfile(await ctx(superAdmin), id, { reason: 'Audit restore' });
    await setFieldVisibility(await ctx(superAdmin), fresh(), id, 'hr.employee.bank', {
      visible: true,
      unitId: unitA,
      validTo: dayPlus(2),
      reason: 'Audit field',
    });

    const entries = await auditOf(id);
    const kinds = entries.map((e) => `${e.entity_type}:${e.action}`);
    expect(kinds).toEqual(
      expect.arrayContaining([
        'User:CREATE',
        'User:UPDATE',
        'User:SEND',
        'User:STATUS_CHANGE',
        'RoleAssignment:CREATE',
        'RoleAssignment:UPDATE',
        'PermissionOverride:CREATE',
        'PermissionOverride:UPDATE',
      ]),
    );
    expect(entries.filter((e) => e.entity_type === 'User' && e.action === 'STATUS_CHANGE').map((e) => e.reason)).toEqual([
      'Audit off',
      'Audit on',
    ]);
    expect(entries.some((e) => e.reason === 'Audit restore')).toBe(true);

    // A role's life.
    const roleId = newId();
    const created = await createRole(await ctx(superAdmin), roleId, {
      name: `Audit ${roleId.slice(-6)}`,
      basedOnRoleId: role('AST'),
      permissionKeys: [],
    });
    await setRolePermissions(await ctx(superAdmin), roleId, { version: created.version, permissionKeys: ['technology.ticket_view'] });
    await deactivateRole(await ctx(superAdmin), roleId);
    await reactivateRole(await ctx(superAdmin), roleId);
    expect((await auditOf(roleId)).map((e) => e.action)).toEqual(['CREATE', 'UPDATE', 'STATUS_CHANGE', 'STATUS_CHANGE']);

    // Group structure and support access.
    const person = await userIn('EMP', unitA);
    await setGroupManager(await ctx(superAdmin), fresh(), person, { allHotels: false, unitIds: [unitA] });
    const hotel = await createUnit('RVD');
    const director = await createUser();
    clearGrantCache();
    await changeHotelDirector(await ctx(superAdmin), fresh(), hotel, { userId: director, acting: true });
    expect((await auditOf(person)).map((e) => `${e.entity_type}:${e.action}`)).toContain('RoleAssignment:CREATE');
    expect((await auditOf(director)).map((e) => `${e.entity_type}:${e.action}`)).toContain('RoleAssignment:CREATE');
    const support = await createUser({ kind: 'SUPPORT' });
    const grantId = newId();
    await grantSupportAccess(await ctx(superAdmin), fresh(), grantId, {
      supportUserId: support,
      unitId: unitA,
      areas: ['roster-time'],
      endsAt: new Date(Date.now() + HOUR),
      reason: 'Audit support',
    });
    await endSupportAccess(await ctx(superAdmin), grantId);
    expect((await auditOf(grantId)).map((e) => e.action)).toEqual(['CREATE', 'UPDATE']);
  });
});
