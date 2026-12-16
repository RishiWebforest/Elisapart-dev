// Review of the rights engine against the database: findings R4 (support rights outside a support
// grant), R6 (which support grant an action carries), validity boundaries, denies, group-level
// rights, accounts that may not act, list and detail agreement, and the order of refusals.
// Tests marked it.fails reproduce a defect: they assert the correct behaviour and fail today.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  actorOf,
  assignRole as grantRole,
  authorize,
  berlinDayEnd,
  berlinDayStart,
  buildAuthContext,
  clearGrantCache,
  disconnectDb,
  endRoleAssignment,
  grantRight,
  grantSupportAccess,
  loadEffectiveGrants,
  newId,
  scopeFilter,
  scopeOf,
  signInWithPassword,
  systemScope,
  withScope,
  type AuthContext,
  type Target,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { assignRole, createEmployeeRecord, createUnit, createUser, createUserWithPassword, system } from './helpers';

const PASSWORD = 'correct horse battery';
const client = { ip: '203.0.113.91', userAgent: 'Mozilla/5.0 (Macintosh) Chrome/140.0' };
const DAY = 86_400_000;
const HOUR = 3_600_000;
const fresh = () => ({ stepUpAt: new Date() });
const code = (error: unknown) => (error as { code?: string }).code;
const fails = async (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (e: unknown) => code(e),
  );

let unitA: string;
let unitB: string;
let central: string;
let superAdmin: string;
const roleId: Record<string, string> = {};

const check = (ctx: AuthContext, key: string, target: Target) => withScope(scopeOf(ctx), (tx) => authorize(tx, ctx, key, target));
const holdsAt = async (userId: string, at: Date, key = 'roster.edit', unitId = unitA) =>
  (await loadEffectiveGrants(userId, at)).units.get(unitId)?.has(key) ?? false;
const coveredAt = async (userId: string, at: Date) => (await loadEffectiveGrants(userId, at)).unitIds.includes(unitA);

type Row = Record<string, unknown>;
const assignment = (userId: string, role: string, data: Row = {}) =>
  system((tx) =>
    tx.roleAssignment.create({
      data: {
        id: newId(),
        userId,
        roleId: roleId[role] as string,
        scopeType: 'UNIT',
        scopeUnitId: unitA,
        assignedById: superAdmin,
        ...data,
      } as never,
    }),
  );
const override = (userId: string, data: Row) =>
  system((tx) =>
    tx.permissionOverride.create({
      data: {
        id: newId(),
        userId,
        effect: 'GRANT',
        recordScope: 'ALL',
        scopeType: 'UNIT',
        scopeUnitId: unitA,
        reason: 'review test',
        grantedById: superAdmin,
        ...data,
      } as never,
    }),
  );
const deny = (userId: string, data: Row) => override(userId, { effect: 'DENY', recordScope: null, ...data });

beforeAll(async () => {
  unitA = await createUnit('QEA');
  unitB = await createUnit('QEB');
  central = (await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' } })))?.id ?? (await createUnit('QEC', 'CENTRAL'));
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  for (const role of await system((tx) => tx.role.findMany())) roleId[role.key] = role.id;
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('R4: support rights outside a support grant', () => {
  it('a support account with the support role but no running support grant may not act', async () => {
    const support = await createUser({ kind: 'SUPPORT' });
    await assignRole(support, 'SUP', unitA);
    await expect(buildAuthContext(support)).rejects.toMatchObject({ code: 'SUPPORT_ACCESS_INACTIVE', status: 403 });
  });

  it('… and may not sign in', async () => {
    const support = await createUserWithPassword(PASSWORD, { kind: 'SUPPORT' });
    await assignRole(support.id, 'SUP', unitA);
    expect(await fails(signInWithPassword({ email: support.email, password: PASSWORD, client }))).toBe('SUPPORT_ACCESS_INACTIVE');
  });

  it('the rights editor does not give the support role to a support account outside a support grant', async () => {
    const support = await createUser({ kind: 'SUPPORT' });
    const sa = await buildAuthContext(superAdmin);
    const result = await fails(
      grantRole(sa, fresh(), support, newId(), { roleId: roleId.SUP as string, scopeType: 'UNIT', scopeUnitId: unitA }),
    );
    expect(result).not.toBe('resolved');
  });

  it('since the fix (F-02): the service refuses the support role by hand, in one hotel and group-wide', async () => {
    const sa = await buildAuthContext(superAdmin);
    const support = await createUser({ kind: 'SUPPORT' });
    expect(
      await fails(grantRole(sa, fresh(), support, newId(), { roleId: roleId.SUP as string, scopeType: 'UNIT', scopeUnitId: unitA })),
    ).toBe('ROLE_NOT_ALLOWED_FOR_ACCOUNT');
    expect(
      await fails(grantRole(sa, fresh(), support, newId(), { roleId: roleId.SUP as string, scopeType: 'GROUP_WIDE', reason: 'review' })),
    ).toBe('ROLE_NOT_ALLOWED_FOR_ACCOUNT');
    await expect(buildAuthContext(support)).rejects.toMatchObject({ code: 'SUPPORT_ACCESS_INACTIVE' });
  });

  it('rights tied to a support grant stop with it, even when the account has other rows', async () => {
    const support = await createUser({ kind: 'SUPPORT' });
    const id = newId();
    await grantSupportAccess(await buildAuthContext(superAdmin), fresh(), id, {
      supportUserId: support,
      unitId: unitA,
      areas: ['roster-time'],
      endsAt: new Date(Date.now() + 2 * HOUR),
      reason: 'Review',
    });
    clearGrantCache();
    expect((await buildAuthContext(support)).supportAccessGrantId).toBe(id);
    clearGrantCache();
    await expect(buildAuthContext(support, { now: new Date(Date.now() + 3 * HOUR) })).rejects.toMatchObject({
      code: 'SUPPORT_ACCESS_INACTIVE',
    });
  });
});

describe('R6: two support grants at once', () => {
  it('both grants count, each in its own hotel, and the context names one of them', async () => {
    const support = await createUser({ kind: 'SUPPORT' });
    const sa = await buildAuthContext(superAdmin);
    const [grantA, grantB] = [newId(), newId()];
    for (const [id, unitId] of [
      [grantA, unitA],
      [grantB, unitB],
    ] as const) {
      await grantSupportAccess(sa, fresh(), id, {
        supportUserId: support,
        unitId,
        areas: ['roster-time'],
        endsAt: new Date(Date.now() + 2 * HOUR),
        reason: 'Review',
      });
    }
    clearGrantCache();
    const ctx = await buildAuthContext(support);
    expect([...ctx.grants.unitIds].sort()).toEqual([unitA, unitB].sort());
    expect(ctx.grants.supportGrantIds?.sort()).toEqual([grantA, grantB].sort());
    expect([grantA, grantB]).toContain(ctx.supportAccessGrantId);
  });

  it('an action in hotel B carries the grant for B, an action in hotel A the grant for A (P-5)', async () => {
    const support = await createUser({ kind: 'SUPPORT' });
    const sa = await buildAuthContext(superAdmin);
    const [grantA, grantB] = [newId(), newId()];
    for (const [id, unitId] of [
      [grantA, unitA],
      [grantB, unitB],
    ] as const) {
      await grantSupportAccess(sa, fresh(), id, {
        supportUserId: support,
        unitId,
        areas: ['roster-time'],
        endsAt: new Date(Date.now() + 2 * HOUR),
        reason: 'Review',
      });
    }
    clearGrantCache();
    const ctx = await buildAuthContext(support);
    // Since the fix (R-16): the actor for an action in a hotel carries that hotel's access.
    const carried = (unitId: string) => actorOf(ctx, unitId).supportAccessGrantId;
    expect([carried(unitA), carried(unitB)]).toEqual([grantA, grantB]);
  });
});

describe('validity boundaries', () => {
  const T = new Date('2027-01-15T10:00:00.000Z');
  const before = new Date(T.getTime() - 1);

  it('an assignment that starts exactly now counts now and not a moment before', async () => {
    const user = await createUser();
    await assignment(user, 'LA', { validFrom: T });
    expect(await coveredAt(user, before)).toBe(false);
    expect(await coveredAt(user, T)).toBe(true);
  });

  it('an assignment whose end (valid to, or ended at) is exactly now no longer counts', async () => {
    const until = await createUser();
    await assignment(until, 'LA', { validFrom: new Date('2027-01-01T00:00:00Z'), validTo: T });
    expect(await coveredAt(until, before)).toBe(true);
    expect(await coveredAt(until, T)).toBe(false);
    const ended = await createUser();
    await assignment(ended, 'LA', { validFrom: new Date('2027-01-01T00:00:00Z'), endedAt: T, endedById: superAdmin });
    expect(await coveredAt(ended, before)).toBe(true);
    expect(await coveredAt(ended, T)).toBe(false);
  });

  it('an individual right: starts, valid to and revoked at are exact boundaries', async () => {
    const user = await createUser();
    await assignment(user, 'EMP');
    await override(user, { permissionKey: 'roster.edit', validFrom: T, validTo: new Date(T.getTime() + HOUR) });
    expect(await holdsAt(user, before)).toBe(false);
    expect(await holdsAt(user, T)).toBe(true);
    expect(await holdsAt(user, new Date(T.getTime() + HOUR - 1))).toBe(true);
    expect(await holdsAt(user, new Date(T.getTime() + HOUR))).toBe(false);
    const revoked = await createUser();
    await assignment(revoked, 'EMP');
    await override(revoked, {
      permissionKey: 'roster.edit',
      validFrom: new Date('2027-01-01T00:00:00Z'),
      revokedAt: T,
      revokedById: superAdmin,
    });
    expect(await holdsAt(revoked, before)).toBe(true);
    expect(await holdsAt(revoked, T)).toBe(false);
  });

  // Review 09 fixes, part 5 (F-13): the next two grant on a clock set before the days they name (the rights are
  // built on the real clock), so they keep working once those days have passed.
  const beforeTheDays = async () => ({ ...(await buildAuthContext(superAdmin)), now: new Date('2027-01-01T10:00:00Z') });

  it('"valid until <day>" is stored as the start of the next Berlin day, also on both clock-change days', async () => {
    const sa = await beforeTheDays();
    for (const [day, end] of [
      ['2027-01-15', '2027-01-15T23:00:00.000Z'], // winter: midnight Berlin is 23:00 UTC
      ['2027-03-28', '2027-03-28T22:00:00.000Z'], // clocks go forward that night: the next midnight is summer time
      ['2027-07-15', '2027-07-15T22:00:00.000Z'], // summer
      ['2027-10-31', '2027-10-31T23:00:00.000Z'], // clocks go back that day: the next midnight is winter time
    ] as const) {
      const user = await createUser();
      await assignRole(user, 'EMP', unitA);
      const result = await grantRight(sa, fresh(), user, newId(), {
        permissionKey: 'roster.edit',
        effect: 'GRANT',
        recordScope: 'ALL',
        scopeType: 'UNIT',
        scopeUnitId: unitA,
        validTo: day,
        reason: 'review',
      });
      expect(result.validTo?.toISOString(), day).toBe(end);
      expect(berlinDayEnd(day).toISOString()).toBe(end);
      const endAt = new Date(end);
      // 23:59:59.999 Berlin time on that day counts; Berlin midnight does not, although it is still that day in UTC.
      expect(await holdsAt(user, new Date(endAt.getTime() - 1)), day).toBe(true);
      expect(await holdsAt(user, endAt), day).toBe(false);
    }
  });

  it('"valid from <day>" starts at Berlin midnight, not UTC midnight, also on a clock-change day', async () => {
    const sa = await beforeTheDays();
    for (const [day, start] of [
      ['2027-03-28', '2027-03-27T23:00:00.000Z'], // midnight is still winter time
      ['2027-10-31', '2027-10-30T22:00:00.000Z'], // midnight is still summer time
    ] as const) {
      const user = await createUser();
      const result = await grantRole(sa, fresh(), user, newId(), {
        roleId: roleId.EMP as string,
        scopeType: 'UNIT',
        scopeUnitId: unitA,
        validFrom: day,
      });
      expect(result.validFrom.toISOString(), day).toBe(start);
      expect(berlinDayStart(day).toISOString()).toBe(start);
      expect(await coveredAt(user, new Date(new Date(start).getTime() - 1)), day).toBe(false);
      expect(await coveredAt(user, new Date(start)), day).toBe(true);
    }
  });

  it('an assignment ended for a day in the future counts until that day is over', async () => {
    const sa = await buildAuthContext(superAdmin);
    const user = await createUser();
    const created = await grantRole(sa, fresh(), user, newId(), { roleId: roleId.LA as string, scopeType: 'UNIT', scopeUnitId: unitA });
    const endDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date(Date.now() + 5 * DAY));
    const ended = await endRoleAssignment(sa, user, created.id, { endOn: endDay, reason: 'Moves on' });
    const end = berlinDayEnd(endDay);
    expect((ended.endedAt ?? ended.validTo)?.toISOString()).toBe(end.toISOString());
    expect(await coveredAt(user, new Date())).toBe(true);
    expect(await coveredAt(user, new Date(end.getTime() - 1))).toBe(true);
    expect(await coveredAt(user, end)).toBe(false);
  });

  it('a right whose end time has passed no longer counts in a new context, even within a minute of the last one', async () => {
    const user = await createUser();
    await assignment(user, 'EMP');
    const end = new Date('2027-02-10T13:00:00.000Z');
    await override(user, { permissionKey: 'roster.edit', validFrom: new Date('2027-02-01T00:00:00Z'), validTo: end });
    const earlier = await buildAuthContext(user, { now: new Date(end.getTime() - 5_000) });
    expect(earlier.grants.units.get(unitA)?.has('roster.edit')).toBe(true);
    const later = await buildAuthContext(user, { now: new Date(end.getTime() + 5_000) });
    expect(later.grants.units.get(unitA)?.has('roster.edit')).toBe(false);
  });
});

describe('denies and group-level rights', () => {
  it('a deny in one hotel beats a group-wide Super Admin grant there, and only there', async () => {
    const user = await createUser();
    await assignRole(user, 'SA');
    await deny(user, { permissionKey: 'admin.settings_view' });
    const grants = await loadEffectiveGrants(user);
    expect(grants.units.get(unitA)?.has('admin.settings_view')).toBe(false);
    expect(grants.units.get(unitB)?.has('admin.settings_view')).toBe(true);
    const ctx = await buildAuthContext(user);
    await expect(check(ctx, 'admin.settings_view', { unitId: unitA, access: 'read' })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('a group-wide deny beats every grant: role, individual, in every hotel and at group level', async () => {
    const user = await createUser();
    await assignRole(user, 'SA');
    await override(user, { permissionKey: 'roster.edit', scopeType: 'ALL_HOTELS', scopeUnitId: null });
    await deny(user, { permissionKey: 'roster.edit', scopeType: 'GROUP_WIDE', scopeUnitId: null });
    await deny(user, { permissionKey: 'admin.system_status_view', scopeType: 'GROUP_WIDE', scopeUnitId: null });
    const grants = await loadEffectiveGrants(user);
    for (const [unitId, map] of grants.units) expect(map.has('roster.edit'), unitId).toBe(false);
    expect(grants.group.has('admin.system_status_view')).toBe(false);
    expect(grants.group.has('admin.units_manage')).toBe(true);
  });

  it('a module-wide deny removes the module’s sensitive keys too', async () => {
    const user = await createUser();
    await assignRole(user, 'SA');
    await deny(user, { module: 'hr' });
    const map = (await loadEffectiveGrants(user)).units.get(unitA);
    expect(map?.has('hr.employee_view')).toBe(false);
    expect(map?.has('hr.salary_view')).toBe(false);
    expect(map?.has('roster.edit')).toBe(true);
  });

  it('a group-level right given for one hotel or for all hotels does not count', async () => {
    for (const scope of [
      { scopeType: 'UNIT', scopeUnitId: unitA },
      { scopeType: 'ALL_HOTELS', scopeUnitId: null },
    ]) {
      const user = await createUser();
      await assignRole(user, 'LA', unitA);
      await override(user, { permissionKey: 'admin.system_status_view', ...scope });
      clearGrantCache();
      const ctx = await buildAuthContext(user);
      expect(ctx.grants.group.has('admin.system_status_view'), scope.scopeType).toBe(false);
      expect(ctx.grants.groupLevel, scope.scopeType).toBe(false);
      await expect(check(ctx, 'admin.system_status_view', { unitId: null, access: 'read' })).rejects.toMatchObject({
        code: 'PERMISSION_DENIED',
      });
    }
    // Group-wide it counts.
    const wide = await createUser();
    await override(wide, { permissionKey: 'admin.system_status_view', scopeType: 'GROUP_WIDE', scopeUnitId: null });
    const ctx = await buildAuthContext(wide);
    await check(ctx, 'admin.system_status_view', { unitId: null, access: 'read' });
  });

  it('an individual right for "all hotels" covers every hotel and leaves out Central', async () => {
    const user = await createUser();
    await override(user, { permissionKey: 'admin.settings_view', scopeType: 'ALL_HOTELS', scopeUnitId: null });
    const ctx = await buildAuthContext(user);
    expect(ctx.grants.unitIds).toEqual(expect.arrayContaining([unitA, unitB]));
    expect(ctx.grants.unitIds).not.toContain(central);
    expect(ctx.grants.groupLevel).toBe(false);
    await expect(check(ctx, 'admin.settings_view', { unitId: central, access: 'read' })).rejects.toMatchObject({
      code: 'UNIT_OUT_OF_SCOPE',
    });
  });
});

describe('accounts that may not act', () => {
  it('an invited account (not yet signed in) and a deactivated Super Admin get no context', async () => {
    const invited = await createUser();
    await assignRole(invited, 'LA', unitA);
    await system((tx) => tx.user.update({ where: { id: invited }, data: { status: 'INVITED' } }));
    await expect(buildAuthContext(invited)).rejects.toMatchObject({ status: 403 });
    const gone = await createUser();
    await assignRole(gone, 'SA');
    await system((tx) => tx.user.update({ where: { id: gone }, data: { status: 'DEACTIVATED', deactivatedAt: new Date() } }));
    await expect(buildAuthContext(gone)).rejects.toMatchObject({ code: 'ACCOUNT_DEACTIVATED' });
  });

  it('an internal account without any assignment gets a context with nothing in it', async () => {
    const ctx = await buildAuthContext(await createUser());
    expect(ctx.grants.unitIds).toEqual([]);
    expect(ctx.grants.groupLevel).toBe(false);
    await expect(check(ctx, 'hr.employee_view', { unitId: unitA, access: 'read' })).rejects.toMatchObject({ code: 'UNIT_OUT_OF_SCOPE' });
  });
});

describe('list and detail agree for someone with rights in hotel A only', () => {
  it('list of B is empty, a detail in B and a change in B are "not found"', async () => {
    const director = await createUser();
    await assignRole(director, 'LA', unitA);
    const [ruleA, ruleB] = [newId(), newId()];
    await system(async (tx) => {
      await tx.fieldMaskRule.create({
        data: { id: ruleA, fieldKey: 'hr.employee.bank', unitId: unitA, replacementText: { de: 'A' }, setById: superAdmin },
      });
      await tx.fieldMaskRule.create({
        data: { id: ruleB, fieldKey: 'hr.employee.bank', unitId: unitB, replacementText: { de: 'B' }, setById: superAdmin },
      });
    });
    const ctx = await buildAuthContext(director);
    const rule = { unitField: 'unitId' };
    // The filter alone, applied with every row visible: only A.
    const everywhere = await withScope(scopeOf(ctx), (tx) => scopeFilter(tx, ctx, 'admin.settings_view', rule));
    const listed = await withScope(systemScope('review test'), (tx) =>
      tx.fieldMaskRule.findMany({ where: { AND: [everywhere, { id: { in: [ruleA, ruleB] } }] }, select: { id: true } }),
    );
    expect(listed.map((r) => r.id)).toEqual([ruleA]);
    const onlyB = await withScope(scopeOf(ctx), (tx) => scopeFilter(tx, ctx, 'admin.settings_view', rule, [unitB]));
    expect(await withScope(systemScope('review test'), (tx) => tx.fieldMaskRule.count({ where: { ...onlyB, id: ruleB } }))).toBe(0);
    // The database scope agrees: B's row is invisible in the director's own scope.
    expect(await withScope(scopeOf(ctx), (tx) => tx.fieldMaskRule.count({ where: { id: ruleB } }))).toBe(0);
    // Detail and change.
    await expect(check(ctx, 'admin.settings_view', { unitId: unitB, access: 'read', detail: true })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    await expect(check(ctx, 'admin.users_manage', { unitId: unitB, access: 'write' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    await check(ctx, 'admin.settings_view', { unitId: unitA, access: 'read', detail: true });
  });

  it('a list for someone without the right stays empty when the filter is combined with another condition', async () => {
    const employee = await createUser();
    await assignRole(employee, 'EMP', unitA);
    const id = newId();
    await system((tx) =>
      tx.fieldMaskRule.create({
        data: { id, fieldKey: 'hr.employee.salary', unitId: unitA, replacementText: { de: 'x' }, setById: superAdmin },
      }),
    );
    const ctx = await buildAuthContext(employee);
    // An employee has no admin.settings_view anywhere: the filter is "nothing".
    const filter = await withScope(scopeOf(ctx), (tx) => scopeFilter(tx, ctx, 'admin.settings_view', { unitField: 'unitId' }));
    // Since the fix (R-15): a condition no row meets, instead of the empty OR that Prisma drops inside an AND.
    expect(filter).toEqual({ unitId: { in: [] } });
    // On its own it matches nothing …
    expect(await withScope(scopeOf(ctx), (tx) => tx.fieldMaskRule.count({ where: filter }))).toBe(0);
    // … combined with a module's own condition, the way a list query adds a search or a status, it must stay empty.
    // Run in the employee's own database scope: row-level security lets them read hotel A's mask texts.
    const combined = await withScope(scopeOf(ctx), (tx) => tx.fieldMaskRule.count({ where: { AND: [filter, { unitId: unitA }] } }));
    expect(combined).toBe(0);
  });

  // Review 01, F-04: what the review did not cover.
  it('the empty filter stays empty nested in AND and OR, and a hotel that contributes nothing adds no rows to another hotel’s part', async () => {
    const [ruleA, ruleB] = [newId(), newId()];
    await system(async (tx) => {
      for (const [id, unitId] of [
        [ruleA, unitA],
        [ruleB, unitB],
      ] as const) {
        await tx.fieldMaskRule.create({
          data: { id, fieldKey: 'absence.illness.details', unitId, replacementText: { de: 'x' }, setById: superAdmin },
        });
      }
    });
    const mine = { id: { in: [ruleA, ruleB] } };
    const rule = { unitField: 'unitId', departmentField: 'fieldKey' };

    // No right anywhere: nothing, however the list query wraps the filter.
    const employee = await createUser();
    await assignRole(employee, 'EMP', unitA);
    await assignRole(employee, 'EMP', unitB);
    const none = await buildAuthContext(employee);
    const empty = await withScope(scopeOf(none), (tx) => scopeFilter(tx, none, 'admin.settings_view', rule));
    for (const where of [
      { AND: [empty, mine] },
      { AND: [{ AND: [empty] }, mine] },
      { AND: [{ OR: [empty] }, mine] },
      { AND: [mine, { OR: [empty, { AND: [empty, mine] }] }] },
      { ...mine, ...empty },
    ]) {
      expect(await withScope(scopeOf(none), (tx) => tx.fieldMaskRule.count({ where })), JSON.stringify(where)).toBe(0);
    }

    // The right for all records in hotel B, and in hotel A only for a department the person does not head:
    // hotel A contributes nothing, and its part must not turn into "everything".
    const mixed = await createUser();
    await assignRole(mixed, 'EMP', unitA);
    await assignRole(mixed, 'EMP', unitB);
    await deny(mixed, { permissionKey: 'hr.employee_view' });
    await override(mixed, { permissionKey: 'hr.employee_view', recordScope: 'ALL', scopeUnitId: unitB });
    clearGrantCache();
    const ctx = await buildAuthContext(mixed);
    expect(ctx.grants.units.get(unitA)?.has('hr.employee_view')).toBe(false);
    const filter = await withScope(scopeOf(ctx), (tx) => scopeFilter(tx, ctx, 'hr.employee_view', rule));
    const seen = await withScope(scopeOf(ctx), (tx) => tx.fieldMaskRule.findMany({ where: { AND: [filter, mine] }, select: { id: true } }));
    expect(seen.map((row) => row.id)).toEqual([ruleB]);

    const department = await createUser();
    await assignRole(department, 'EMP', unitA);
    await assignRole(department, 'EMP', unitB);
    await override(department, { permissionKey: 'hr.employee_view', recordScope: 'DEPARTMENT' });
    await override(department, { permissionKey: 'hr.employee_view', recordScope: 'ALL', scopeUnitId: unitB });
    clearGrantCache();
    const dctx = await buildAuthContext(department);
    // In hotel A the person holds the right for their own records and their department; this table has
    // no "own" rule and they head no department, so hotel A contributes no rows.
    const dfilter = await withScope(scopeOf(dctx), (tx) => scopeFilter(tx, dctx, 'hr.employee_view', rule));
    const dseen = await withScope(scopeOf(dctx), (tx) =>
      tx.fieldMaskRule.findMany({ where: { AND: [dfilter, mine] }, select: { id: true } }),
    );
    expect(dseen.map((row) => row.id)).toEqual([ruleB]);
  });
});

describe('the order of refusals: unit, module, permission, record', () => {
  it('each step is reached only when the one before passes', async () => {
    const testUnit = await createUnit('QET');
    await system((tx) => tx.unitModule.create({ data: { id: newId(), unitId: testUnit, module: 'roster', stage: 'TEST' } }));
    const employee = await createUser();
    const employeeId = await createEmployeeRecord();
    await system((tx) => tx.user.update({ where: { id: employee }, data: { employeeId } }));
    await assignRole(employee, 'EMP', unitA);
    await assignRole(employee, 'EMP', testUnit);
    const ctx = await buildAuthContext(employee);
    const other = { ownerEmployeeIds: [newId()] };

    // Unit first: another hotel, even with the module not live and the right missing.
    await expect(check(ctx, 'roster.edit', { unitId: unitB, access: 'write', record: other })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    // Module next: in the hotel where roster is in Test, the missing right is not mentioned.
    await expect(check(ctx, 'roster.edit', { unitId: testUnit, access: 'write', record: other })).rejects.toMatchObject({
      code: 'MODULE_NOT_LIVE',
    });
    // Permission before record.
    await expect(check(ctx, 'hr.employee_edit', { unitId: unitA, access: 'write', record: other })).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    // Record last.
    await expect(check(ctx, 'hr.profile_edit_own', { unitId: unitA, access: 'write', record: other })).rejects.toMatchObject({
      code: 'RECORD_OUT_OF_SCOPE',
    });
    await check(ctx, 'hr.profile_edit_own', { unitId: unitA, access: 'write', record: { ownerEmployeeIds: [employeeId] } });
    // And a view as user refuses a write before any of them.
    const viewing: AuthContext = { ...ctx, viewAs: { adminUserId: superAdmin, viewAsSessionId: newId() } };
    await expect(check(viewing, 'roster.edit', { unitId: unitB, access: 'write', record: other })).rejects.toMatchObject({
      code: 'VIEW_AS_READ_ONLY',
    });
  });
});
