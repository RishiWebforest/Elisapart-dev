// Accounts, granting and roles through the admin services (slice 1b-2: docs/plans/foundation.md
// U-1…U-7, G-1…G-13; foundation-1b.md U-8, U-9, G-19…G-22, decisions D-6…D-8).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assignRole as grantRole,
  berlinDayEnd,
  berlinDayStart,
  buildAuthContext,
  can,
  changeProfile,
  clearGrantCache,
  createAccount,
  createRole,
  deactivateAccount,
  deactivateRole,
  disconnectDb,
  endRoleAssignment,
  getRole,
  grantRight,
  levelOf,
  listAccounts,
  listRoles,
  newId,
  reactivateAccount,
  reactivateRole,
  resendInvitation,
  restoreDefaultProfile,
  revokeRight,
  scopeOf,
  sendPasswordResetLink,
  setFieldVisibility,
  setRolePermissions,
  updateAccount,
  userRights,
  withScope,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { CATALOGUE } from '../src/platform/rights/catalogue';
import { APPROVE_LEVEL_KEYS, READ_LEVEL_KEYS } from '../src/platform/rights/catalogue/levels';
import { ownerPool } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, system } from './helpers';

const owner = ownerPool();
let unitA: string;
let unitB: string;
let superAdmin: string;
let director: string;
let employee: string;
let employeeB: string;
const roleIds = new Map<string, string>();

const DAY = 86_400_000;
const ctx = (userId: string, now?: Date) => buildAuthContext(userId, now ? { now } : {});
const dayPlus = dayFromToday;
const fresh = { stepUpAt: new Date() };
const stale = { stepUpAt: null };
const role = (key: string) => {
  const id = roleIds.get(key);
  if (!id) throw new Error(`no role ${key}`);
  return id;
};
const code = (error: unknown) => (error as { code?: string }).code;
const fails = async (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (e: unknown) => code(e),
  );
const holds = async (userId: string, key: string, unitId: string, now?: Date) => {
  const context = await ctx(userId, now);
  return withScope(scopeOf(context), (tx) => can(tx, context, key, { unitId, access: 'read' }));
};
const mailJobs = async (userId: string) =>
  (await owner.query(`SELECT data->>'kind' AS kind FROM pgboss.job WHERE name = 'mail.send' AND data->>'userId' = $1`, [userId])).rows.map(
    (r: { kind: string }) => r.kind,
  );

beforeAll(async () => {
  unitA = await createUnit('GAA');
  unitB = await createUnit('GBB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
  employee = await createUser();
  await assignRole(employee, 'EMP', unitA);
  employeeB = await createUser();
  await assignRole(employeeB, 'EMP', unitB);
  for (const r of await system((tx) => tx.role.findMany({ select: { id: true, key: true } }))) roleIds.set(r.key, r.id);
  // The module rows the tests look at are live, so a missing right is the only reason for a refusal.
  await system(async (tx) => {
    for (const unitId of [unitA, unitB]) {
      for (const module of ['absence', 'roster'] as const) {
        const goLive = await tx.goLiveRecord.create({
          data: { id: newId(), unitId, module, approvedById: superAdmin, effectiveDate: new Date('2026-01-01'), releaseVersion: 'test' },
        });
        await tx.unitModule.create({ data: { id: newId(), unitId, module, stage: 'PRODUCTION', currentGoLiveId: goLive.id } });
      }
    }
  });
});

beforeEach(() => clearGrantCache());

afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

/** Every account of a query, page by page: the shared test database holds the accounts of every test file. */
async function allAccounts(ctx: Awaited<ReturnType<typeof buildAuthContext>>, query: Parameters<typeof listAccounts>[1] = {}) {
  const ids: string[] = [];
  for (let page = 1; page < 100; page += 1) {
    const result = await listAccounts(ctx, { ...query, limit: 100, page });
    ids.push(...result.accounts.map((a) => a.id));
    if (ids.length >= result.pagination.total || result.accounts.length === 0) break;
  }
  return ids;
}

describe('permission levels (D-7)', () => {
  it('every key named as read or approve is in the catalogue, and none is in both', () => {
    const keys = new Set<string>(CATALOGUE.map((p) => p.key));
    expect([...READ_LEVEL_KEYS, ...APPROVE_LEVEL_KEYS].filter((key) => !keys.has(key))).toEqual([]);
    expect([...READ_LEVEL_KEYS].filter((key) => APPROVE_LEVEL_KEYS.has(key))).toEqual([]);
  });

  it('reading, changing and deciding are told apart', () => {
    expect(levelOf('hr.employee_view')).toBe('READ');
    expect(levelOf('hr.employee_edit')).toBe('EDIT');
    expect(levelOf('absence.vacation_decide')).toBe('APPROVE');
    expect(levelOf('absence.vacation_opinion')).toBe('EDIT');
  });

  it('a Berlin day starts and ends at local midnight, in winter and in summer', () => {
    expect(berlinDayStart('2026-01-15').toISOString()).toBe('2026-01-14T23:00:00.000Z');
    expect(berlinDayStart('2026-07-15').toISOString()).toBe('2026-07-14T22:00:00.000Z');
    expect(berlinDayEnd('2026-03-28').toISOString()).toBe('2026-03-28T23:00:00.000Z');
    // The clocks go forward on 29 March 2026: that day is 23 hours long.
    expect(berlinDayEnd('2026-03-29').getTime() - berlinDayStart('2026-03-29').getTime()).toBe(23 * 3_600_000);
  });
});

describe('accounts (SA-04)', () => {
  it('a Super Admin lists accounts and filters them; a hotel director has no user list', async () => {
    const sa = await ctx(superAdmin);
    // Review 06, F-26: every page, not the first 100 of the shared database.
    const ids = await allAccounts(sa, { unitId: unitA });
    expect(ids).toEqual(expect.arrayContaining([employee, director, superAdmin]));
    expect(ids).not.toContain(employeeB);
    expect((await listAccounts(sa, { unitId: unitA, limit: 1 })).may.create).toBe(true);

    // Group-wide accounts of other test files count for every hotel; this hotel's own director is one person.
    const directors = (await listAccounts(sa, { roleId: role('LA'), unitId: unitA, limit: 100 })).accounts.filter((a) =>
      a.roles.every((r) => r.scopeType === 'UNIT'),
    );
    expect(directors.map((a) => a.id)).toEqual([director]);
    expect(directors[0]).toMatchObject({ status: 'ACTIVE', badge: 'ACTIVE', signIn: 'NONE' });
    expect(directors[0]?.roles[0]).toMatchObject({ roleKey: 'LA', scopeType: 'UNIT', unit: { id: unitA } });

    const one = await listAccounts(sa, { limit: 1, page: 2 });
    expect(one.accounts).toHaveLength(1);
    expect(one.pagination.total).toBeGreaterThan(2);

    expect(await fails(listAccounts(await ctx(director)))).toBe('PERMISSION_DENIED');
  });

  it('an external office account is created with its role in each chosen unit, invited, and needs a passkey', async () => {
    const sa = await ctx(superAdmin);
    const id = newId();
    const input = {
      kind: 'PAYROLL_OFFICE' as const,
      email: `Office-${id}@Example.test`,
      firstName: 'Sabine',
      lastName: 'Kurz',
      organisationName: 'Lohnbüro Kurz & Partner',
      assignments: [
        { id: newId(), roleId: role('PO'), scopeType: 'UNIT' as const, scopeUnitId: unitA },
        { id: newId(), roleId: role('PO'), scopeType: 'UNIT' as const, scopeUnitId: unitB },
      ],
    };
    // The payroll-office profile holds sensitive rights: giving it needs a fresh identity check.
    expect(await fails(createAccount(sa, stale, id, input))).toBe('STEP_UP_REQUIRED');
    expect(await system((tx) => tx.user.findUnique({ where: { id } }))).toBeNull();

    const account = await createAccount(sa, fresh, id, input);
    expect(account).toMatchObject({
      status: 'INVITED',
      badge: 'INVITED',
      signIn: 'INVITATION_OPEN',
      passkeyRequired: true,
      email: `office-${id}@example.test`,
      displayName: 'Sabine Kurz',
    });
    expect(account.roles.map((r) => [r.roleKey, r.unit?.id]).sort()).toEqual(
      [
        ['PO', unitA],
        ['PO', unitB],
      ].sort(),
    );
    expect(await mailJobs(id)).toEqual(['INVITATION']);

    // The same request again returns the same account and sends nothing new.
    expect((await createAccount(sa, fresh, id, input)).id).toBe(id);
    expect(await mailJobs(id)).toEqual(['INVITATION']);
    expect(await fails(createAccount(sa, fresh, newId(), { ...input, assignments: [] }))).toBe('EMAIL_TAKEN');
  });

  it('all or nothing: a role that does not fit the account leaves no account behind', async () => {
    const sa = await ctx(superAdmin);
    const id = newId();
    const base = { kind: 'PAYROLL_OFFICE' as const, email: `x-${id}@example.test`, firstName: 'A', lastName: 'B' };
    expect(
      await fails(
        createAccount(sa, fresh, id, {
          ...base,
          assignments: [{ id: newId(), roleId: role('TO'), scopeType: 'UNIT', scopeUnitId: unitA }],
        }),
      ),
    ).toBe('ROLE_NOT_ALLOWED_FOR_ACCOUNT');
    expect(await system((tx) => tx.user.findUnique({ where: { id } }))).toBeNull();
    expect(await mailJobs(id)).toEqual([]);
    expect(await fails(createAccount(sa, fresh, id, base))).toBe('VALIDATION_ERROR');
    expect(await fails(createAccount(await ctx(director), fresh, id, { ...base, kind: 'INTERNAL' }))).toBe('PERMISSION_DENIED');
  });

  it('an internal account gets its first role without an identity check when the role holds nothing sensitive (D-6)', async () => {
    const sa = await ctx(superAdmin);
    const id = newId();
    const account = await createAccount(sa, stale, id, {
      kind: 'INTERNAL',
      email: `lead-${id}@example.test`,
      firstName: 'Tobias',
      lastName: 'Lenz',
      assignments: [{ id: newId(), roleId: role('LA'), scopeType: 'UNIT', scopeUnitId: unitB }],
    });
    expect(account).toMatchObject({ kind: 'INTERNAL', passkeyRequired: false, status: 'INVITED' });

    const changed = await updateAccount(sa, id, { version: account.version, lastName: 'Lenz-Meyer' });
    expect(changed.displayName).toBe('Tobias Lenz-Meyer');
    expect(await fails(updateAccount(sa, id, { version: account.version, firstName: 'T' }))).toBe('VERSION_CONFLICT');
    const taken = (await system((tx) => tx.user.findUniqueOrThrow({ where: { id: employee }, select: { email: true } }))).email;
    expect(await fails(updateAccount(sa, id, { version: changed.version, email: taken }))).toBe('EMAIL_TAKEN');
  });

  it('the invitation can be sent again, but not within the waiting time and not to an active account', async () => {
    const sa = await ctx(superAdmin);
    const id = newId();
    await createAccount(sa, stale, id, { kind: 'INTERNAL', email: `again-${id}@example.test`, firstName: 'Ina', lastName: 'Neu' });
    expect(await fails(resendInvitation(sa, id))).toBe('RESEND_TOO_SOON');
    await resendInvitation(await ctx(superAdmin, new Date(Date.now() + 5 * 60_000)), id);
    expect(await mailJobs(id)).toEqual(['INVITATION', 'INVITATION']);
    expect(await fails(resendInvitation(sa, employee))).toBe('INVALID_STATE');
    expect(await fails(sendPasswordResetLink(sa, id))).toBe('INVALID_STATE');
    await sendPasswordResetLink(sa, employee);
    expect(await mailJobs(employee)).toEqual(['PASSWORD_RESET']);
  });

  it('deactivating needs a reason, ends the sessions and locks the account out; reactivating brings it back', async () => {
    const sa = await ctx(superAdmin);
    const person = await createUser();
    await assignRole(person, 'EMP', unitA);
    const device = newId();
    await system(async (tx) => {
      await tx.device.create({ data: { id: device, userId: person, deviceKeyHash: Buffer.from(newId()), label: 'Test' } });
      await tx.session.create({
        data: {
          id: newId(),
          userId: person,
          deviceId: device,
          tokenHash: Buffer.from(newId()),
          authMethod: 'PASSWORD',
          absoluteExpiresAt: new Date(Date.now() + DAY),
        },
      });
    });
    expect(await fails(deactivateAccount(sa, person, { reason: ' ' }))).toBe('REASON_REQUIRED');
    expect(await fails(deactivateAccount(sa, superAdmin, { reason: 'x' }))).toBe('INVALID_STATE');

    const off = await deactivateAccount(sa, person, { reason: 'Left the hotel' });
    expect(off).toMatchObject({ status: 'DEACTIVATED', badge: 'DEACTIVATED' });
    expect(await system((tx) => tx.session.count({ where: { userId: person, endedAt: null } }))).toBe(0);
    expect(await fails(ctx(person))).toBe('ACCOUNT_DEACTIVATED');
    expect(await fails(deactivateAccount(sa, person, { reason: 'again' }))).toBe('INVALID_STATE');
    expect(await allAccounts(sa, { filter: 'DEACTIVATED' })).toContain(person);

    // No password or passkey yet: the account is invited again.
    expect(await fails(reactivateAccount(sa, person, { reason: '' }))).toBe('REASON_REQUIRED');
    expect((await reactivateAccount(sa, person, { reason: 'Came back' })).status).toBe('INVITED');
    expect(await mailJobs(person)).toEqual(['INVITATION']);
    expect(await fails(reactivateAccount(sa, person, { reason: 'again' }))).toBe('INVALID_STATE');
  });
});

describe('roles and profiles for a person (SA-05)', () => {
  it('a role assignment gives the profile in that hotel; the rules on who may hold what are kept', async () => {
    const sa = await ctx(superAdmin);
    const person = await createUser();
    await assignRole(person, 'EMP', unitA);
    expect(await holds(person, 'roster.view_draft', unitA)).toBe(false);

    const assignment = await grantRole(sa, stale, person, newId(), { roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: unitA });
    expect(await holds(person, 'roster.view_draft', unitA)).toBe(true);
    // Sending it again changes nothing; a second assignment of the same role there is refused.
    expect((await grantRole(sa, stale, person, assignment.id, { roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: unitA })).id).toBe(
      assignment.id,
    );
    expect(await fails(grantRole(sa, stale, person, newId(), { roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: unitA }))).toBe(
      'INVALID_STATE',
    );

    expect(await fails(grantRole(sa, stale, superAdmin, newId(), { roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: unitA }))).toBe(
      'SELF_GRANT_NOT_ALLOWED',
    );
    expect(await fails(grantRole(sa, fresh, person, newId(), { roleId: role('PO'), scopeType: 'UNIT', scopeUnitId: unitA }))).toBe(
      'ROLE_NOT_ALLOWED_FOR_ACCOUNT',
    );
    expect(await fails(grantRole(sa, stale, person, newId(), { roleId: role('LA'), scopeType: 'ALL_HOTELS', reason: 'x' }))).toBe(
      'GROUP_SCOPE_NOT_ALLOWED',
    );
    expect(await fails(grantRole(sa, stale, person, newId(), { roleId: role('GROUP_MANAGER'), scopeType: 'ALL_HOTELS' }))).toBe(
      'REASON_REQUIRED',
    );
    // The Super Admin profile is full of sensitive rights: an identity check first.
    expect(
      await fails(grantRole(sa, stale, person, newId(), { roleId: role('SA'), scopeType: 'GROUP_WIDE', reason: 'Second admin' })),
    ).toBe('STEP_UP_REQUIRED');

    const ended = await endRoleAssignment(sa, person, assignment.id, { reason: 'No longer department head' });
    expect(ended.endedAt).not.toBeNull();
    expect(await holds(person, 'roster.view_draft', unitA)).toBe(false);
    expect((await endRoleAssignment(sa, person, assignment.id)).endedAt?.getTime()).toBe(ended.endedAt?.getTime());
  });

  it('"all current and future hotels" for a group role covers a hotel in every unit of that kind', async () => {
    const sa = await ctx(superAdmin);
    const person = await createUser();
    await grantRole(sa, stale, person, newId(), { roleId: role('GROUP_MANAGER'), scopeType: 'ALL_HOTELS', reason: 'Group manager north' });
    expect(await holds(person, 'roster.edit', unitA)).toBe(true);
    expect(await holds(person, 'roster.edit', unitB)).toBe(true);
    const view = await userRights(sa, person);
    expect(view.assignments[0]).toMatchObject({ scopeType: 'ALL_HOTELS', unit: null, state: 'ACTIVE' });
    expect(view.scopes[0]?.scopeType).toBe('ALL_HOTELS');
  });

  it('change profile with a future date: the old profile counts until then, the new one from then (G-22)', async () => {
    const sa = await ctx(superAdmin);
    const person = await createUser();
    const first = await grantRole(sa, stale, person, newId(), { roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: unitA });
    const day = dayPlus(10);
    const { ended, started } = await changeProfile(sa, stale, person, {
      fromAssignmentId: first.id,
      roleId: role('LA'),
      effectiveFrom: day,
    });
    expect(ended.endedAt?.toISOString()).toBe(berlinDayStart(day).toISOString());
    expect(started.validFrom.toISOString()).toBe(berlinDayStart(day).toISOString());

    expect(await holds(person, 'roster.view_draft', unitA)).toBe(true);
    expect(await holds(person, 'roster.publish', unitA)).toBe(false);
    const later = new Date(berlinDayStart(day).getTime() + 60_000);
    clearGrantCache();
    expect(await holds(person, 'roster.publish', unitA, later)).toBe(true);

    const view = await userRights(sa, person);
    expect(view.assignments.map((a) => [a.role.key, a.state])).toEqual([
      ['DH', 'ACTIVE'],
      ['LA', 'FUTURE'],
    ]);
    expect(await fails(changeProfile(sa, stale, person, { fromAssignmentId: first.id, roleId: role('DH') }))).toBe('INVALID_STATE');
    expect(
      await fails(changeProfile(sa, stale, person, { fromAssignmentId: first.id, roleId: role('EMP'), effectiveFrom: dayPlus(-1) })),
    ).toBe('VALIDATION_ERROR');
  });
});

describe('individual rights (SA-05)', () => {
  it('an ordinary right can be given for a time and ends by itself', async () => {
    const sa = await ctx(superAdmin);
    const person = await createUser();
    await assignRole(person, 'DH', unitA);
    expect(await holds(person, 'absence.vacation_decide', unitA)).toBe(false);

    const until = dayPlus(3);
    const right = await grantRight(sa, stale, person, newId(), {
      permissionKey: 'absence.vacation_decide',
      effect: 'GRANT',
      scopeType: 'UNIT',
      scopeUnitId: unitA,
      validTo: until,
      reason: 'Training of the hotel director',
    });
    expect(right.validTo?.toISOString()).toBe(berlinDayEnd(until).toISOString());
    expect(await holds(person, 'absence.vacation_decide', unitA)).toBe(true);
    expect(await holds(person, 'absence.vacation_decide', unitB)).toBe(false);

    const view = await userRights(sa, person);
    expect(view.individual[0]).toMatchObject({
      permissionKey: 'absence.vacation_decide',
      rowKey: 'absence',
      level: 'APPROVE',
      state: 'ACTIVE',
      effect: 'GRANT',
      reason: 'Training of the hotel director',
      unit: { id: unitA },
    });

    // After its end the right is gone; it stays listed as expired for 30 days, then disappears.
    const after = new Date(berlinDayEnd(until).getTime() + 60_000);
    clearGrantCache();
    expect(await holds(person, 'absence.vacation_decide', unitA, after)).toBe(false);
    expect((await userRights(await ctx(superAdmin, after), person)).individual[0]).toMatchObject({ state: 'EXPIRED' });
    expect((await userRights(await ctx(superAdmin, new Date(after.getTime() + 31 * DAY)), person)).individual).toEqual([]);
  });

  it('a sensitive right needs a reason, an end date, an identity check and a grantor who holds it (G-3)', async () => {
    const sa = await ctx(superAdmin);
    const person = await createUser();
    await assignRole(person, 'LA', unitA);
    const base = { permissionKey: 'hr.salary_view', effect: 'GRANT' as const, scopeType: 'UNIT' as const, scopeUnitId: unitA };
    expect(await fails(grantRight(sa, fresh, person, newId(), { ...base, validTo: dayPlus(5) }))).toBe('REASON_REQUIRED');
    expect(await fails(grantRight(sa, fresh, person, newId(), { ...base, reason: 'Payroll cover' }))).toBe('END_DATE_REQUIRED');
    expect(await fails(grantRight(sa, stale, person, newId(), { ...base, reason: 'Payroll cover', validTo: dayPlus(5) }))).toBe(
      'STEP_UP_REQUIRED',
    );
    await grantRight(sa, fresh, person, newId(), { ...base, reason: 'Payroll cover', validTo: dayPlus(5) });
    expect(await holds(person, 'hr.salary_view', unitA)).toBe(true);
  });

  it('a deny needs a reason and beats the profile; revoking it brings the right back', async () => {
    const sa = await ctx(superAdmin);
    const person = await createUser();
    await assignRole(person, 'LA', unitA);
    const deny = { permissionKey: 'roster.publish', effect: 'DENY' as const, scopeType: 'UNIT' as const, scopeUnitId: unitA };
    expect(await fails(grantRight(sa, stale, person, newId(), deny))).toBe('REASON_REQUIRED');
    const denied = await grantRight(sa, stale, person, newId(), { ...deny, reason: 'Publishing stays with Central for now' });
    expect(await holds(person, 'roster.publish', unitA)).toBe(false);
    expect((await userRights(sa, person)).individual[0]).toMatchObject({ effect: 'DENY', state: 'ACTIVE', level: 'APPROVE' });

    await revokeRight(sa, person, denied.id, { reason: 'Agreed' });
    expect(await holds(person, 'roster.publish', unitA)).toBe(true);
    expect((await userRights(sa, person)).individual[0]).toMatchObject({ state: 'REVOKED' });
  });

  it('refuses a right that could never count or does not exist with that reach', async () => {
    const sa = await ctx(superAdmin);
    const grant = { effect: 'GRANT' as const, scopeType: 'UNIT' as const, scopeUnitId: unitA };
    // A group-level right in one hotel would never take effect.
    expect(await fails(grantRight(sa, fresh, employee, newId(), { ...grant, permissionKey: 'admin.system_status_view' }))).toBe(
      'VALIDATION_ERROR',
    );
    expect(await fails(grantRight(sa, stale, employee, newId(), { ...grant, permissionKey: 'roster.publish', recordScope: 'OWN' }))).toBe(
      'VALIDATION_ERROR',
    );
    expect(await fails(grantRight(sa, stale, employee, newId(), { ...grant, permissionKey: 'roster.nothing' }))).toBe('VALIDATION_ERROR');
    expect(await fails(grantRight(sa, stale, employee, newId(), { ...grant, permissionKey: 'roster.publish', validTo: dayPlus(-2) }))).toBe(
      'VALIDATION_ERROR',
    );
    expect(await fails(grantRight(sa, stale, employee, newId(), { ...grant }))).toBe('VALIDATION_ERROR');
  });

  it('restore default profile ends every right given by hand, with a reason (G-12)', async () => {
    const sa = await ctx(superAdmin);
    const person = await createUser();
    await assignRole(person, 'DH', unitA);
    const grant = { effect: 'GRANT' as const, scopeType: 'UNIT' as const, scopeUnitId: unitA };
    await grantRight(sa, stale, person, newId(), { ...grant, permissionKey: 'absence.vacation_decide', validTo: dayPlus(5) });
    await grantRight(sa, stale, person, newId(), { ...grant, permissionKey: 'roster.publish', validFrom: dayPlus(2) });
    expect(await fails(restoreDefaultProfile(sa, person, { reason: ' ' }))).toBe('REASON_REQUIRED');
    expect(await restoreDefaultProfile(sa, person, { reason: 'Back to the department head profile' })).toEqual({ revoked: 2 });
    expect(await holds(person, 'absence.vacation_decide', unitA)).toBe(false);
    expect(await holds(person, 'roster.view_draft', unitA)).toBe(true);
    expect((await userRights(sa, person)).individual.map((r) => r.state)).toEqual(['REVOKED', 'REVOKED']);
  });

  it('someone who may manage rights in one hotel stays inside it and below their own rights (G-1, G-2, G-3)', async () => {
    const sa = await ctx(superAdmin);
    await grantRight(sa, fresh, director, newId(), {
      permissionKey: 'admin.rights_manage',
      effect: 'GRANT',
      scopeType: 'UNIT',
      scopeUnitId: unitA,
      validTo: dayPlus(30),
      reason: 'Looks after the rights of the Potsdam team',
    });
    const la = await ctx(director);
    const grant = { effect: 'GRANT' as const, scopeType: 'UNIT' as const, scopeUnitId: unitA };

    await grantRight(la, stale, employee, newId(), { ...grant, permissionKey: 'roster.view_draft', recordScope: 'ALL' });
    expect(await holds(employee, 'roster.view_draft', unitA)).toBe(true);

    // Another hotel's person does not exist for them, and neither does another hotel (404 since 20 Nov 2026, R-19).
    expect(await fails(grantRight(la, stale, employeeB, newId(), { ...grant, permissionKey: 'roster.view_draft' }))).toBe('NOT_FOUND');
    expect(
      await fails(grantRight(la, stale, employee, newId(), { ...grant, scopeUnitId: unitB, permissionKey: 'roster.view_draft' })),
    ).toBe('NOT_FOUND');
    // Central rights and scopes beyond one hotel belong to Central.
    expect(await fails(grantRight(la, stale, employee, newId(), { ...grant, permissionKey: 'time.month_close' }))).toBe(
      'CROSS_PROPERTY_CENTRAL_ONLY',
    );
    expect(
      await fails(grantRole(la, stale, employee, newId(), { roleId: role('GROUP_MANAGER'), scopeType: 'ALL_HOTELS', reason: 'x' })),
    ).toBe('CROSS_PROPERTY_CENTRAL_ONLY');
    // A sensitive right they do not hold, and a profile that contains such rights.
    expect(
      await fails(
        grantRight(la, fresh, employee, newId(), { ...grant, permissionKey: 'hr.salary_view', validTo: dayPlus(5), reason: 'x' }),
      ),
    ).toBe('PERMISSION_DENIED');
    expect(await fails(grantRole(la, fresh, employee, newId(), { roleId: role('SA'), scopeType: 'UNIT', scopeUnitId: unitA }))).toBe(
      'CROSS_PROPERTY_CENTRAL_ONLY',
    );
    expect(await fails(grantRight(la, stale, director, newId(), { ...grant, permissionKey: 'roster.view_draft' }))).toBe(
      'SELF_GRANT_NOT_ALLOWED',
    );
    // Seeing the rights of a person needs the user list, which a hotel director does not have.
    expect(await fails(userRights(la, employee))).toBe('PERMISSION_DENIED');
  });
});

describe('the rights editor view and field rights (SA-05)', () => {
  it('summarises a profile as read, edit and approve per module (D-7)', async () => {
    const sa = await ctx(superAdmin);
    const view = await userRights(sa, director);
    expect(view.account).toMatchObject({ id: director, kind: 'INTERNAL' });
    expect(view.may).toMatchObject({ grant: true, crossProperty: true, manageAccount: true });
    expect(view.grantUnits.map((u) => u.id)).toEqual(expect.arrayContaining([unitA, unitB]));
    const scope = view.scopes.find((s) => s.unit?.id === unitA);
    const row = (key: string) => scope?.rows.find((r) => r.rowKey === key);
    // Employees: everything ordinary to read; most but not all to change; nothing to approve.
    expect(row('hr')).toMatchObject({ read: 'ALL', edit: 'PARTIAL', approve: 'NONE' });
    expect(row('absence')).toMatchObject({ read: 'ALL', edit: 'ALL', approve: 'ALL' });
    expect(row('payroll')).toMatchObject({ read: 'OWN', approve: 'NONE' });
    expect(row('hr')?.rights.find((r) => r.key === 'hr.employee_view')).toMatchObject({
      level: 'READ',
      roles: ['LA'],
      recordScopes: ['ALL'],
    });
    // A group-level right never shows in a hotel's block.
    expect(scope?.rows.flatMap((r) => r.rights).some((r) => r.key === 'admin.units_manage')).toBe(false);

    const own = await userRights(sa, employee);
    expect(own.scopes[0]?.rows.find((r) => r.rowKey === 'tasks')).toMatchObject({ read: 'OWN' });
    const admin = await userRights(sa, superAdmin);
    expect(admin.may.grant).toBe(false);
    expect(admin.scopes[0]?.rows.find((r) => r.rowKey === 'admin')?.rights.some((r) => r.key === 'admin.units_manage')).toBe(true);
  });

  it('salary becomes visible only for a time and with a reason, and hidden again by revoking (G-21, D-8)', async () => {
    const person = await createUser();
    await assignRole(person, 'LA', unitA);
    const sa = await ctx(superAdmin);
    const salary = async () => (await userRights(sa, person)).fields.find((f) => f.key === 'hr.employee.salary');
    expect(await salary()).toMatchObject({
      sensitive: true,
      revealKeys: ['hr.salary_view'],
      replacementText: 'Ditt jeht Dir janüscht an 🫵☠️',
      units: [{ unitId: unitA, visible: false, via: null }],
    });

    const visible = { visible: true, unitId: unitA };
    expect(await fails(setFieldVisibility(sa, fresh, person, 'hr.employee.salary', { ...visible, reason: 'Budget talks' }))).toBe(
      'END_DATE_REQUIRED',
    );
    expect(await fails(setFieldVisibility(sa, fresh, person, 'hr.employee.salary', { ...visible, validTo: dayPlus(7) }))).toBe(
      'REASON_REQUIRED',
    );
    expect(
      await fails(setFieldVisibility(sa, stale, person, 'hr.employee.salary', { ...visible, validTo: dayPlus(7), reason: 'Budget talks' })),
    ).toBe('STEP_UP_REQUIRED');
    await setFieldVisibility(sa, fresh, person, 'hr.employee.salary', { ...visible, validTo: dayPlus(7), reason: 'Budget talks' });
    const shown = await salary();
    expect(shown?.units[0]).toMatchObject({ visible: true, via: 'INDIVIDUAL' });
    expect(shown?.units[0]?.validTo).toBe(berlinDayEnd(dayPlus(7)).toISOString());
    expect(await holds(person, 'hr.salary_view', unitA)).toBe(true);

    await setFieldVisibility(sa, stale, person, 'hr.employee.salary', { visible: false, unitId: unitA, reason: 'Talks are over' });
    expect((await salary())?.units[0]).toMatchObject({ visible: false });

    // A Super Admin sees salaries through the profile: that cannot be hidden here.
    const other = await createUser();
    await assignRole(other, 'SA');
    const now = await ctx(superAdmin);
    expect((await userRights(now, other)).fields[0]?.units.find((u) => u.unitId === unitA)).toMatchObject({
      visible: true,
      via: 'PROFILE',
    });
    expect(await fails(setFieldVisibility(now, stale, other, 'hr.employee.salary', { visible: false, unitId: unitA }))).toBe(
      'INVALID_STATE',
    );
    expect(await fails(setFieldVisibility(sa, stale, person, 'identity.secrets', { visible: true, unitId: unitA }))).toBe('NOT_FOUND');
    await endRoleAssignment(now, other, (await userRights(now, other)).assignments[0]?.id ?? '', { reason: 'Test account' });
  });
});

describe('roles and profiles (SA-06)', () => {
  it('lists the nine standard profiles and the custom roles with their holders', async () => {
    const list = await listRoles(await ctx(superAdmin));
    expect(list.standard.map((r) => r.key)).toEqual(['SA', 'LA', 'DH', 'EMP', 'AST', 'OWN', 'PO', 'TO', 'SUP']);
    expect(list.custom.map((r) => r.key)).toContain('GROUP_MANAGER');
    expect(list.may.manage).toBe(true);
    expect(list.standard.find((r) => r.key === 'EMP')?.holders.active).toBeGreaterThanOrEqual(2);
    expect(await fails(listRoles(await ctx(director)))).toBe('PERMISSION_DENIED');
  });

  it('shows what a profile may do; standard profiles cannot be changed', async () => {
    const sa = await ctx(superAdmin);
    const la = await getRole(sa, role('LA'));
    expect(la.rows.find((r) => r.rowKey === 'absence')).toMatchObject({ read: 'ALL', edit: 'ALL', approve: 'ALL' });
    expect(la.rows.find((r) => r.rowKey === 'payroll')).toMatchObject({ edit: 'NONE', approve: 'NONE' });
    expect(la.fields.find((f) => f.key === 'hr.employee.salary')?.visible).toBe(false);
    expect((await getRole(sa, role('SA'))).fields.find((f) => f.key === 'hr.employee.salary')?.visible).toBe(true);
    expect(await fails(setRolePermissions(sa, role('LA'), { version: la.version, permissionKeys: ['tasks.view'] }))).toBe(
      'STANDARD_ROLE_LOCKED',
    );
    expect(await fails(deactivateRole(sa, role('LA')))).toBe('STANDARD_ROLE_LOCKED');
  });

  it('a custom role holds ordinary rights only, and its holders get a change at once (G-19)', async () => {
    const sa = await ctx(superAdmin);
    const id = newId();
    const name = `Prüfung Reparaturen ${id.slice(-6)}`;
    const input = { name, basedOnRoleId: role('AST'), permissionKeys: ['technology.ticket_view', 'technology.ticket_review'] };
    expect(await fails(createRole(sa, id, { ...input, permissionKeys: [...input.permissionKeys, 'hr.salary_view'] }))).toBe(
      'SENSITIVE_NOT_IN_ROLE',
    );
    expect(await fails(createRole(await ctx(director), id, input))).toBe('PERMISSION_DENIED');
    const created = await createRole(sa, id, input);
    expect(created).toMatchObject({ kind: 'CUSTOM', basedOnKey: 'AST', active: true, name: { de: name } });
    expect(created.key).toMatch(/^CUSTOM_PRUFUNG_REPARATUREN_/);
    expect(created.permissions).toEqual(
      expect.arrayContaining([
        { key: 'technology.ticket_view', recordScope: 'ALL' },
        { key: 'technology.ticket_review', recordScope: 'ALL' },
      ]),
    );
    expect((await createRole(sa, id, input)).id).toBe(id);
    expect(await fails(createRole(sa, newId(), input))).toBe('ROLE_NAME_TAKEN');

    const person = await createUser();
    await grantRole(sa, stale, person, newId(), { roleId: id, scopeType: 'UNIT', scopeUnitId: unitA, validTo: dayPlus(20) });
    const context = await ctx(person);
    expect(context.grants.units.get(unitA)?.has('technology.ticket_review')).toBe(true);

    const changed = await setRolePermissions(sa, id, { version: created.version, permissionKeys: ['technology.ticket_view'] });
    expect(changed.permissions).toEqual([{ key: 'technology.ticket_view', recordScope: 'ALL' }]);
    expect((await ctx(person)).grants.units.get(unitA)?.has('technology.ticket_review')).toBe(false);
    expect(await fails(setRolePermissions(sa, id, { version: created.version, permissionKeys: [] }))).toBe('VERSION_CONFLICT');
    expect(await fails(setRolePermissions(sa, id, { version: changed.version, permissionKeys: ['payroll.month_view'] }))).toBe(
      'SENSITIVE_NOT_IN_ROLE',
    );
  });

  it('a role in use: refused while someone holds it without an end; otherwise it runs out (G-20)', async () => {
    const sa = await ctx(superAdmin);
    const id = newId();
    await createRole(sa, id, {
      name: `Auslaufrolle ${id.slice(-6)}`,
      basedOnRoleId: role('AST'),
      permissionKeys: ['technology.ticket_view'],
    });
    const forever = await createUser();
    const limited = await createUser();
    const open = await grantRole(sa, stale, forever, newId(), { roleId: id, scopeType: 'UNIT', scopeUnitId: unitA });
    await grantRole(sa, stale, limited, newId(), { roleId: id, scopeType: 'UNIT', scopeUnitId: unitA, validTo: dayPlus(14) });

    expect((await getRole(sa, id)).holderList.map((h) => h.endsAt === null).sort()).toEqual([false, true]);
    expect(await fails(deactivateRole(sa, id))).toBe('ROLE_IN_USE');
    await endRoleAssignment(sa, forever, open.id);

    const off = await deactivateRole(sa, id);
    expect(off.active).toBe(false);
    expect(off.holderList.map((h) => h.userId)).toEqual([limited]);
    // No new people, but the remaining assignment still works until its end.
    expect(await fails(grantRole(sa, stale, forever, newId(), { roleId: id, scopeType: 'UNIT', scopeUnitId: unitA }))).toBe(
      'ROLE_INACTIVE',
    );
    expect((await ctx(limited)).grants.units.get(unitA)?.has('technology.ticket_view')).toBe(true);
    clearGrantCache();
    expect((await ctx(limited, new Date(Date.now() + 16 * DAY))).grants.unitIds).toEqual([]);

    expect((await reactivateRole(sa, id)).active).toBe(true);
  });
});
