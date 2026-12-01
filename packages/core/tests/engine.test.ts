// The rights engine against the database (permissions §d; foundation plan R-1…R-16).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  authorize,
  buildAuthContext,
  clearGrantCache,
  disconnectDb,
  loadEffectiveGrants,
  newId,
  protectFields,
  scopeOf,
  withScope,
  type AuthContext,
  type Target,
} from '../src';
import { CATALOGUE } from '../src/platform/rights/catalogue';
import { createEmployeeRecord, createUnit, createUser, system } from './helpers';

let unitA: string;
let unitB: string;
let central: string;
let admin: string;
const roleId: Record<string, string> = {};

beforeAll(async () => {
  unitA = await createUnit('EAA');
  unitB = await createUnit('EBB');
  central = (await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' } })))?.id ?? (await createUnit('ECE', 'CENTRAL'));
  admin = await createUser();
  for (const role of await system((tx) => tx.role.findMany())) roleId[role.key] = role.id;
});
afterAll(disconnectDb);

type Scope = {
  unit?: string;
  type?: 'UNIT' | 'UNIT_GROUP' | 'ALL_HOTELS' | 'GROUP_WIDE';
  group?: string;
  validFrom?: Date;
  validTo?: Date;
};
const assign = (userId: string, role: string, scope: Scope = {}) =>
  system((tx) =>
    tx.roleAssignment.create({
      data: {
        id: newId(),
        userId,
        roleId: roleId[role] as string,
        scopeType: scope.type ?? 'UNIT',
        scopeUnitId: (scope.type ?? 'UNIT') === 'UNIT' ? (scope.unit ?? unitA) : null,
        scopeUnitGroupId: scope.group ?? null,
        reason: (scope.type ?? 'UNIT') === 'UNIT' ? null : 'test',
        assignedById: admin,
        ...(scope.validFrom ? { validFrom: scope.validFrom } : {}),
        validTo: scope.validTo ?? null,
      },
    }),
  );
const grant = (userId: string, data: Record<string, unknown>) =>
  system((tx) =>
    tx.permissionOverride.create({
      data: {
        id: newId(),
        userId,
        effect: 'GRANT',
        recordScope: 'ALL',
        scopeType: 'UNIT',
        scopeUnitId: unitA,
        grantedById: admin,
        ...data,
      } as never,
    }),
  );
const userWith = async (role: string, scope: Scope = {}) => {
  const id = await createUser();
  await assign(id, role, scope);
  return id;
};
const check = (ctx: AuthContext, key: string, target: Target) => withScope(scopeOf(ctx), (tx) => authorize(tx, ctx, key, target));
const read = (unitId: Target['unitId'], extra: Partial<Target> = {}): Target => ({ unitId, access: 'read', ...extra });
const write = (unitId: Target['unitId'], extra: Partial<Target> = {}): Target => ({ unitId, access: 'write', ...extra });
const setStage = (unitId: string, module: 'roster' | 'time', stage: 'TEST' | 'PILOT' | 'OFF', pilotRestricted = false) =>
  system((tx) =>
    tx.unitModule.upsert({
      where: { unitId_module: { unitId, module } },
      create: { id: newId(), unitId, module, stage, pilotRestricted },
      update: { stage, pilotRestricted },
    }),
  );

const goLive = (unitId: string, module: 'roster' | 'time') =>
  system(async (tx) => {
    const record = await tx.goLiveRecord.create({
      data: { id: newId(), unitId, module, effectiveDate: new Date(), approvedById: admin, releaseVersion: 'test' },
    });
    await tx.unitModule.upsert({
      where: { unitId_module: { unitId, module } },
      create: { id: newId(), unitId, module, stage: 'PRODUCTION', currentGoLiveId: record.id },
      update: { stage: 'PRODUCTION', currentGoLiveId: record.id },
    });
  });

describe('profiles', () => {
  it('a hotel director holds exactly the catalogue defaults in their hotel', async () => {
    const grants = await loadEffectiveGrants(await userWith('LA'));
    const expected = CATALOGUE.filter((p) => p.defaults.LA && p.scopeKind === 'UNIT').map((p) => p.key);
    expect([...(grants.units.get(unitA)?.keys() ?? [])].sort()).toEqual(expected.sort());
    expect(grants.unitIds).toEqual([unitA]);
  });

  it('only the Super Admin among the internal profiles holds a sensitive key', async () => {
    const sensitive = new Set<string>(CATALOGUE.filter((p) => p.sensitive).map((p) => p.key));
    for (const role of ['LA', 'DH', 'EMP', 'AST']) {
      const grants = await loadEffectiveGrants(await userWith(role));
      expect(
        [...(grants.units.get(unitA)?.keys() ?? [])].filter((key) => sensitive.has(key)),
        role,
      ).toEqual([]);
    }
  });
});

describe('scopes over time', () => {
  it('a unit added to a group later is covered without a new grant; an ended membership is not', async () => {
    const group = newId();
    await system((tx) => tx.unitGroup.create({ data: { id: group, name: `Engine group ${group}` } }));
    const manager = await userWith('GROUP_MANAGER', { type: 'UNIT_GROUP', group });
    expect((await loadEffectiveGrants(manager)).unitIds).toEqual([]);
    const membership = newId();
    await system((tx) =>
      tx.unitGroupMember.create({
        data: { id: membership, unitGroupId: group, memberUnitId: unitB, validFrom: new Date(Date.now() - 60_000) },
      }),
    );
    expect((await loadEffectiveGrants(manager)).unitIds).toEqual([unitB]);
    await system((tx) => tx.unitGroupMember.update({ where: { id: membership }, data: { validTo: new Date(Date.now() - 1000) } }));
    expect((await loadEffectiveGrants(manager)).unitIds).toEqual([]);
  });

  it('"all hotels" includes a hotel created afterwards and never Central; group-wide includes Central', async () => {
    const owner = await userWith('OWN', { type: 'ALL_HOTELS' });
    const later = await createUnit('ECC');
    const ownerUnits = (await loadEffectiveGrants(owner)).unitIds;
    expect(ownerUnits).toContain(later);
    expect(ownerUnits).not.toContain(central);
    const superAdmin = await loadEffectiveGrants(await userWith('SA', { type: 'GROUP_WIDE' }));
    expect(superAdmin.unitIds).toContain(central);
    expect(superAdmin.groupLevel).toBe(true);
  });

  it('a grant "until 27.03." works at 23:59 Berlin time that day and not at midnight (R-10)', async () => {
    // 28.03.2027 00:00 in Berlin is 27.03. 23:00 UTC.
    const user = await userWith('LA', { validFrom: new Date('2027-03-01T00:00:00Z'), validTo: new Date('2027-03-27T23:00:00Z') });
    const at = async (iso: string) => (await loadEffectiveGrants(user, new Date(iso))).unitIds.length;
    expect(await at('2027-03-27T22:59:00Z')).toBe(1);
    expect(await at('2027-03-27T23:00:00Z')).toBe(0);
    expect(await at('2027-02-28T23:00:00Z')).toBe(0);
  });

  it('a revoked individual grant and an ended assignment stop counting', async () => {
    const user = await createUser();
    const assignment = await assign(user, 'EMP');
    const override = await grant(user, { permissionKey: 'roster.edit' });
    expect((await loadEffectiveGrants(user)).units.get(unitA)?.has('roster.edit')).toBe(true);
    await system(async (tx) => {
      await tx.permissionOverride.update({
        where: { id: override.id },
        data: { revokedAt: new Date(Date.now() - 1000), revokedById: admin },
      });
      await tx.roleAssignment.update({ where: { id: assignment.id }, data: { endedAt: new Date(Date.now() - 1000), endedById: admin } });
    });
    expect((await loadEffectiveGrants(user)).unitIds).toEqual([]);
  });
});

describe('who may act at all', () => {
  it('refuses unknown, system and deactivated accounts, and support without an active grant', async () => {
    await expect(buildAuthContext(newId())).rejects.toMatchObject({ code: 'UNAUTHENTICATED', status: 401 });
    await expect(buildAuthContext('00000000-0000-7000-8000-000000000001')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    const gone = await userWith('EMP');
    await system((tx) =>
      tx.user.update({ where: { id: gone }, data: { status: 'DEACTIVATED', deactivatedAt: new Date(), deactivationReason: 'OTHER' } }),
    );
    await expect(buildAuthContext(gone)).rejects.toMatchObject({ code: 'ACCOUNT_DEACTIVATED', status: 403 });
    await expect(buildAuthContext(await createUser({ kind: 'SUPPORT' }))).rejects.toMatchObject({
      code: 'SUPPORT_ACCESS_INACTIVE',
      status: 403,
    });
  });

  it('a change to a person’s grants counts on their next request, despite the cache', async () => {
    const user = await userWith('EMP');
    const before = await buildAuthContext(user);
    expect(before.grants.units.get(unitA)?.has('roster.edit')).toBe(false);
    await grant(user, { permissionKey: 'roster.edit' });
    expect((await buildAuthContext(user)).grants.units.get(unitA)?.has('roster.edit')).toBe(true);
  });
});

describe('authorize', () => {
  it('another hotel: a detail read and a change say "not found", a list "out of scope" (R-2, R-19)', async () => {
    const ctx = await buildAuthContext(await userWith('LA'));
    await expect(check(ctx, 'hr.employee_view', read(unitB, { detail: true }))).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    await expect(check(ctx, 'hr.employee_view', read(unitB))).rejects.toMatchObject({ code: 'UNIT_OUT_OF_SCOPE', status: 403 });
    await expect(check(ctx, 'hr.employee_edit', write(unitB))).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect((await check(ctx, 'hr.employee_view', read(unitA))).scopes).toEqual(['ALL']);
  });

  it('a missing right names the permission; a missing prerequisite names both (R-8)', async () => {
    const user = await userWith('EMP');
    await expect(check(await buildAuthContext(user), 'hr.employee_edit', write(unitA))).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      status: 403,
      details: [expect.objectContaining({ field: 'permission', code: 'hr.employee_edit' })],
    });
    await grant(user, { permissionKey: 'hr.salary_edit', reason: 'Cover', validTo: new Date(Date.now() + 86_400_000) });
    await expect(check(await buildAuthContext(user), 'hr.salary_edit', write(unitA))).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      details: [expect.objectContaining({ code: 'hr.salary_edit' }), expect.objectContaining({ field: 'missing', code: 'hr.salary_view' })],
    });
  });

  it('group-level functions need a group-wide grant (R-3)', async () => {
    const director = await buildAuthContext(await userWith('LA'));
    await expect(check(director, 'admin.units_manage', write(null))).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    const superAdmin = await buildAuthContext(await userWith('SA', { type: 'GROUP_WIDE' }));
    await check(superAdmin, 'admin.units_manage', write(null));
  });

  it('own records only: an employee reads their own record and no one else’s (R-12)', async () => {
    const user = await userWith('EMP');
    const employeeId = await createEmployeeRecord();
    await system((tx) => tx.user.update({ where: { id: user }, data: { employeeId } }));
    const ctx = await buildAuthContext(user);
    await check(ctx, 'hr.employee_view', read(unitA, { detail: true, record: { ownerEmployeeIds: [employeeId] } }));
    await expect(
      check(ctx, 'hr.employee_view', read(unitA, { detail: true, record: { ownerEmployeeIds: [newId()] } })),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(check(ctx, 'hr.profile_edit_own', write(unitA, { record: { ownerEmployeeIds: [newId()] } }))).rejects.toMatchObject({
      code: 'RECORD_OUT_OF_SCOPE',
      status: 403,
    });
  });

  it('nobody decides their own request where the key forbids it (R-13)', async () => {
    const user = await userWith('LA');
    const employeeId = await createEmployeeRecord();
    await system((tx) => tx.user.update({ where: { id: user }, data: { employeeId } }));
    await goLive(unitA, 'time');
    const ctx = await buildAuthContext(user);
    await expect(
      check(ctx, 'time.correction_decide', write(unitA, { record: { requestedByEmployeeId: employeeId } })),
    ).rejects.toMatchObject({
      code: 'OWN_REQUEST_NOT_ALLOWED',
      status: 403,
    });
    await check(ctx, 'time.correction_decide', write(unitA, { record: { requestedByEmployeeId: newId() } }));
  });

  it('while viewing as someone, nothing can be changed', async () => {
    const ctx = await buildAuthContext(await userWith('LA'));
    ctx.viewAs = { adminUserId: admin, viewAsSessionId: newId() };
    await expect(check(ctx, 'hr.employee_edit', write(unitA))).rejects.toMatchObject({ code: 'VIEW_AS_READ_ONLY', status: 403 });
    await check(ctx, 'hr.employee_view', read(unitA));
  });

  it('hotel-only data is refused in the Central unit (R-7)', async () => {
    const ctx = await buildAuthContext(await userWith('SA', { type: 'GROUP_WIDE' }));
    await expect(check(ctx, 'hr.employee_view', read(central, { hotelOnly: true }))).rejects.toMatchObject({
      code: 'NOT_AVAILABLE_FOR_UNIT_TYPE',
      status: 422,
    });
  });
});

describe('module stages (R-4…R-6)', () => {
  it('switched off: reading is allowed and marked as history, changing is refused', async () => {
    const unit = await createUnit('EMO');
    const ctx = await buildAuthContext(await userWith('LA', { unit }));
    expect(await check(ctx, 'roster.view_published', read(unit))).toMatchObject({ historical: true });
    await expect(check(ctx, 'roster.edit', write(unit))).rejects.toMatchObject({ code: 'MODULE_DISABLED', status: 409 });
  });

  it('in Test only someone who manages modules gets in', async () => {
    const unit = await createUnit('EMT');
    await setStage(unit, 'roster', 'TEST');
    const director = await buildAuthContext(await userWith('LA', { unit }));
    await expect(check(director, 'roster.view_published', read(unit))).rejects.toMatchObject({ code: 'MODULE_NOT_LIVE', status: 403 });
    const superAdmin = await buildAuthContext(await userWith('SA', { type: 'GROUP_WIDE' }));
    expect(await check(superAdmin, 'roster.view_published', read(unit))).toMatchObject({ historical: false });
  });

  it('in a restricted pilot only the participants get in', async () => {
    const unit = await createUnit('EMP');
    const stage = await setStage(unit, 'time', 'PILOT', true);
    const [inside, outside] = [await userWith('EMP', { unit }), await userWith('EMP', { unit })];
    await system((tx) =>
      tx.unitModuleParticipant.create({
        data: { id: newId(), unitId: unit, unitModuleId: stage.id, userId: inside, validFrom: new Date(Date.now() - 1000) },
      }),
    );
    await check(await buildAuthContext(inside), 'time.clock_own', write(unit));
    await expect(check(await buildAuthContext(outside), 'time.clock_own', write(unit))).rejects.toMatchObject({ code: 'MODULE_NOT_LIVE' });
  });

  it('always-on modules need no row', async () => {
    const ctx = await buildAuthContext(await userWith('LA'));
    expect(await check(ctx, 'hr.employee_view', read(unitA))).toMatchObject({ historical: false });
  });
});

describe('protected fields (R-16)', () => {
  type SessionRow = { id: string; userId: string; ip: string | null; userAgent: string | null };
  const sessions = (me: string, other: string): SessionRow[] => [
    { id: newId(), userId: me, ip: '203.0.113.1', userAgent: 'Safari' },
    { id: newId(), userId: other, ip: '203.0.113.2', userAgent: 'Chrome' },
    { id: newId(), userId: other, ip: '203.0.113.3', userAgent: 'Firefox' },
  ];
  const ipRule = {
    fieldKey: 'identity.security.ip',
    paths: ['ip', 'userAgent'] as const,
    // As on the sessions page (review 05, F-01): an IP address is asked in any hotel of the reader.
    subject: (row: SessionRow) => ({ unitId: null, subjectUserId: row.userId, anyUnit: true }),
  };

  it('hides other people’s IP addresses, lists them as hidden, and shows the reader their own', async () => {
    const me = await userWith('EMP');
    const ctx = await buildAuthContext(me);
    const result = await withScope(scopeOf(ctx), (tx) => protectFields(tx, ctx, sessions(me, newId()), [ipRule]));
    expect(result.rows.map((row) => row.ip)).toEqual(['203.0.113.1', undefined, undefined]);
    expect(result.rows[1]).not.toHaveProperty('userAgent');
    expect(result.hiddenFields).toEqual([
      { field: 'ip', text: null, rows: 2 },
      { field: 'userAgent', text: null, rows: 2 },
    ]);
  });

  it('shows them to someone who manages sessions', async () => {
    const director = await userWith('LA');
    const ctx = await buildAuthContext(director);
    const result = await withScope(scopeOf(ctx), (tx) => protectFields(tx, ctx, sessions(director, newId()), [ipRule]));
    expect(result.hiddenFields).toEqual([]);
    expect(result.rows.every((row) => row.ip)).toBe(true);
  });

  it('uses the hotel’s replacement text, else the central one, in the reader’s language with German as fallback', async () => {
    type Row = { employeeId: string; salary: number };
    const salaryRule = (unitId: string) => ({
      fieldKey: 'hr.employee.salary',
      paths: ['salary'] as const,
      subject: (row: Row) => ({ unitId, subjectEmployeeId: row.employeeId }),
    });
    const rows: Row[] = [{ employeeId: newId(), salary: 3240 }];
    const user = await createUser();
    await assign(user, 'LA', { unit: unitA });
    await assign(user, 'LA', { unit: unitB });
    await system((tx) =>
      tx.fieldMaskRule.create({
        data: { id: newId(), fieldKey: 'hr.employee.salary', unitId: unitB, replacementText: { de: 'Vertraulich' }, setById: admin },
      }),
    );

    const german = await buildAuthContext(user);
    const hiddenIn = async (ctx: AuthContext, unitId: string) =>
      (await withScope(scopeOf(ctx), (tx) => protectFields(tx, ctx, rows, [salaryRule(unitId)]))).hiddenFields;
    expect(await hiddenIn(german, unitA)).toEqual([{ field: 'salary', text: 'Ditt jeht Dir janüscht an 🫵☠️', rows: 1 }]);
    expect(await hiddenIn(german, unitB)).toEqual([{ field: 'salary', text: 'Vertraulich', rows: 1 }]);

    await system((tx) => tx.user.update({ where: { id: user }, data: { locale: 'en' } }));
    clearGrantCache();
    expect(await hiddenIn(await buildAuthContext(user), unitB)).toEqual([{ field: 'salary', text: 'Vertraulich', rows: 1 }]);
  });

  it('a reveal of a logged field is written to the access log; a hidden value is not', async () => {
    type Row = { employeeId: string; salary: number };
    const subject = newId();
    const rule = {
      fieldKey: 'hr.employee.salary',
      paths: ['salary'] as const,
      subject: (row: Row) => ({ unitId: unitA, subjectEmployeeId: row.employeeId, entityType: 'Employee' as const, entityId: subject }),
    };
    const logged = (userId: string) => system((tx) => tx.sensitiveAccess.count({ where: { userId, fieldKey: 'hr.employee.salary' } }));

    const superAdminId = await userWith('SA', { type: 'GROUP_WIDE' });
    const superAdmin = await buildAuthContext(superAdminId);
    const seen = await withScope(scopeOf(superAdmin), (tx) =>
      protectFields(tx, superAdmin, [{ employeeId: subject, salary: 3240 }], [rule]),
    );
    expect(seen.rows[0]?.salary).toBe(3240);
    expect(await logged(superAdminId)).toBe(1);

    const directorId = await userWith('LA');
    const director = await buildAuthContext(directorId);
    await withScope(scopeOf(director), (tx) => protectFields(tx, director, [{ employeeId: subject, salary: 3240 }], [rule]));
    expect(await logged(directorId)).toBe(0);
  });
});
