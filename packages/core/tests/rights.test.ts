// Database rules of the rights migration (area 01) and the deploy-time catalogue seed.
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, newId, withScope } from '../src';
import { CATALOGUE } from '../src/platform/rights/catalogue';
import { PROFILES } from '../src/platform/rights/catalogue/types';
import { seedCatalogue } from '../src/platform/rights/seed';
import { assertTestDatabase, ownerPool } from '../src/testing';
import { createUnit, createUser, system } from './helpers';

const owner = ownerPool();
let unitA: string;
let unitB: string;
let admin: string;
const roleId: Record<string, string> = {};

beforeAll(async () => {
  unitA = await createUnit('RAA');
  unitB = await createUnit('RBB');
  admin = await createUser();
  for (const role of await system((tx) => tx.role.findMany())) roleId[role.key] = role.id;
});
afterAll(async () => {
  await owner.end();
  await disconnectDb();
});

const rightsVersion = async (id: string) => (await system((tx) => tx.user.findUniqueOrThrow({ where: { id } }))).rightsVersion;
const assign = (
  userId: string,
  role: string,
  scope: { unit?: string; type?: 'UNIT' | 'ALL_HOTELS' | 'GROUP_WIDE'; reason?: string } = {},
) =>
  system((tx) =>
    tx.roleAssignment.create({
      data: {
        id: newId(),
        userId,
        roleId: roleId[role] as string,
        scopeType: scope.type ?? 'UNIT',
        scopeUnitId: (scope.type ?? 'UNIT') === 'UNIT' ? (scope.unit ?? unitA) : null,
        reason: scope.reason ?? null,
        assignedById: admin,
      },
    }),
  );

describe('catalogue seed', () => {
  it('writes the catalogue: 212 permissions, 39 sensitive, 20 protected fields, ten roles', async () => {
    const counts = await system(async (tx) => ({
      permissions: await tx.permission.count(),
      sensitive: await tx.permission.count({ where: { sensitive: true } }),
      fields: await tx.protectedField.count(),
      // Other test files add custom roles to the shared database; the seed's own are the nine profiles and one custom role.
      roles: await tx.role.count({ where: { OR: [{ kind: 'STANDARD' }, { key: 'GROUP_MANAGER' }] } }),
    }));
    expect(counts).toEqual({ permissions: 212, sensitive: 39, fields: 20, roles: 10 });
  });

  it('every standard profile holds exactly its default permissions from the catalogue', async () => {
    for (const profile of PROFILES) {
      const expected = CATALOGUE.filter((p) => p.defaults[profile]).map((p) => `${p.key}:${p.defaults[profile]}`);
      const rows = await system((tx) => tx.rolePermission.findMany({ where: { role: { profile } } }));
      expect(rows.map((r) => `${r.permissionKey}:${r.recordScope}`).sort(), profile).toEqual(expected.sort());
    }
  });

  it('the group manager starts as the hotel director plus the two group views', async () => {
    const keys = async (key: string) =>
      (await system((tx) => tx.rolePermission.findMany({ where: { role: { key } } }))).map((r) => r.permissionKey);
    const [manager, director] = [await keys('GROUP_MANAGER'), await keys('LA')];
    expect(manager.filter((k) => !director.includes(k)).sort()).toEqual(['reports.group_compare', 'reports.group_open_items']);
  });

  it('running it again changes nothing', async () => {
    const before = await rightsVersion(admin);
    const result = await seedCatalogue(assertTestDatabase(process.env.DATABASE_OWNER_URL, 'DATABASE_OWNER_URL'));
    expect(result.rolePermissionsChanged).toBe(0);
    expect(await rightsVersion(admin)).toBe(before);
  });

  it('the central salary mask text exists once and anyone may read it', async () => {
    const rules = await withScope({ kind: 'units', unitIds: [unitA] }, (tx) =>
      tx.fieldMaskRule.findMany({ where: { fieldKey: 'hr.employee.salary' } }),
    );
    expect(rules).toHaveLength(1);
    expect(rules[0]?.unitId).toBeNull();
  });
});

describe('the seeded catalogue is read-only for the app', () => {
  it('permissions and protected fields cannot be written', async () => {
    await expect(system((tx) => tx.permission.updateMany({ data: { sensitive: false } }))).rejects.toThrow(/permission denied/);
    await expect(system((tx) => tx.protectedField.deleteMany({}))).rejects.toThrow(/permission denied/);
  });

  it('standard roles and their permissions are locked; custom roles are not', async () => {
    await expect(system((tx) => tx.role.update({ where: { key: 'LA' }, data: { active: false } }))).rejects.toThrow(/STANDARD_ROLE_LOCKED/);
    await expect(
      system((tx) =>
        tx.rolePermission.create({ data: { roleId: roleId.LA as string, permissionKey: 'hr.salary_view', recordScope: 'ALL' } }),
      ),
    ).rejects.toThrow(/STANDARD_ROLE_LOCKED/);
    const custom = newId();
    await system(async (tx) => {
      await tx.role.create({
        data: { id: custom, key: 'TECHNICIAN', name: { de: 'Techniker', en: 'Technician' }, allowedAccountKinds: ['INTERNAL'] },
      });
      await tx.rolePermission.create({ data: { roleId: custom, permissionKey: 'platform.search', recordScope: 'ALL' } });
    });
  });

  it('a record scope must be one the permission allows', async () => {
    const custom = (await system((tx) => tx.role.findUniqueOrThrow({ where: { key: 'TECHNICIAN' } }))).id;
    await expect(
      system((tx) => tx.rolePermission.create({ data: { roleId: custom, permissionKey: 'admin.settings_unit', recordScope: 'OWN' } })),
    ).rejects.toThrow(/RECORD_SCOPE_NOT_ALLOWED/);
  });
});

describe('role assignments', () => {
  it('a role is only for the account kinds it names', async () => {
    const office = await createUser({ kind: 'PAYROLL_OFFICE' });
    await expect(assign(office, 'LA')).rejects.toThrow(/ROLE_NOT_ALLOWED_FOR_ACCOUNT/);
    await assign(office, 'PO');
  });

  it('scopes beyond one unit are for group roles only, and need a reason', async () => {
    const user = await createUser();
    await expect(assign(user, 'LA', { type: 'ALL_HOTELS', reason: 'x' })).rejects.toThrow(/SCOPE_NOT_ALLOWED_FOR_ROLE/);
    await expect(assign(user, 'OWN', { type: 'ALL_HOTELS' })).rejects.toThrow();
    await assign(user, 'OWN', { type: 'ALL_HOTELS', reason: 'Owner of the group' });
  });

  it('the scope columns match the scope type', async () => {
    const user = await createUser();
    await expect(
      system((tx) =>
        tx.roleAssignment.create({
          data: { id: newId(), userId: user, roleId: roleId.LA as string, scopeType: 'UNIT', assignedById: admin },
        }),
      ),
    ).rejects.toThrow();
  });

  it('every change to a person’s grants bumps their rights version; a role change bumps every holder', async () => {
    const user = await createUser();
    const v0 = await rightsVersion(user);
    const custom = (await system((tx) => tx.role.findUniqueOrThrow({ where: { key: 'TECHNICIAN' } }))).id;
    await system((tx) =>
      tx.roleAssignment.create({
        data: { id: newId(), userId: user, roleId: custom, scopeType: 'UNIT', scopeUnitId: unitA, assignedById: admin },
      }),
    );
    const v1 = await rightsVersion(user);
    expect(v1).toBeGreaterThan(v0);
    await system((tx) =>
      tx.rolePermission.create({ data: { roleId: custom, permissionKey: 'platform.report_problem', recordScope: 'ALL' } }),
    );
    expect(await rightsVersion(user)).toBeGreaterThan(v1);
  });

  it('the last active group-wide Super Admin cannot be ended; with a second one it can', async () => {
    const first = await createUser();
    const a1 = await assign(first, 'SA', { type: 'GROUP_WIDE', reason: 'Managing director' });
    // Other test files create Super Admins too. Inside one transaction, end all the others first:
    // ending the last one is refused, and the refusal rolls the whole transaction back.
    await expect(
      system(async (tx) => {
        await tx.roleAssignment.updateMany({
          where: { id: { not: a1.id }, scopeType: 'GROUP_WIDE', role: { profile: 'SA' }, endedAt: null },
          data: { endedAt: new Date() },
        });
        await tx.roleAssignment.update({ where: { id: a1.id }, data: { endedAt: new Date(), endedById: admin } });
      }),
    ).rejects.toThrow(/LAST_SUPER_ADMIN/);
    const second = await createUser();
    await assign(second, 'SA', { type: 'GROUP_WIDE', reason: 'Second admin' });
    await system((tx) => tx.roleAssignment.update({ where: { id: a1.id }, data: { endedAt: new Date(), endedById: admin } }));
  });

  it('assignments are never deleted', async () => {
    await expect(system((tx) => tx.roleAssignment.deleteMany({}))).rejects.toThrow(/permission denied/);
  });
});

describe('individual overrides', () => {
  const override = (data: Record<string, unknown>) =>
    system(async (tx) =>
      tx.permissionOverride.create({
        data: {
          id: newId(),
          userId: await createUser(),
          effect: 'GRANT',
          recordScope: 'ALL',
          scopeType: 'UNIT',
          scopeUnitId: unitA,
          grantedById: admin,
          ...data,
        } as never,
      }),
    );

  it('names one permission or one module, never both or neither', async () => {
    await expect(override({})).rejects.toThrow();
    await expect(override({ permissionKey: 'platform.search', module: 'platform' })).rejects.toThrow();
    await override({ permissionKey: 'platform.search' });
    await override({ module: 'roster' });
  });

  it('a sensitive grant needs a reason and an end date', async () => {
    await expect(override({ permissionKey: 'hr.salary_view' })).rejects.toThrow(/REASON_REQUIRED/);
    await expect(override({ permissionKey: 'hr.salary_view', reason: 'Payroll cover' })).rejects.toThrow(/END_DATE_REQUIRED/);
    await override({ permissionKey: 'hr.salary_view', reason: 'Payroll cover', validTo: new Date(Date.now() + 7 * 86_400_000) });
  });

  it('a deny needs a reason and no record scope; a subject only on a deny', async () => {
    await expect(override({ permissionKey: 'purchasing.request_create', effect: 'DENY', recordScope: null })).rejects.toThrow();
    await override({ permissionKey: 'purchasing.request_create', effect: 'DENY', recordScope: null, reason: 'Right removed (PUR-09)' });
    await expect(override({ permissionKey: 'platform.search', subjectEmployeeId: newId() })).rejects.toThrow();
  });
});

describe('hotel exceptions on roles', () => {
  it('are invisible to another hotel', async () => {
    await system((tx) =>
      tx.roleUnitPermission.create({
        data: {
          id: newId(),
          roleId: roleId.LA as string,
          unitId: unitB,
          permissionKey: 'time.month_close',
          effect: 'GRANT',
          recordScope: 'ALL',
          reason: 'OQ-45',
          setById: admin,
        },
      }),
    );
    expect(await withScope({ kind: 'units', unitIds: [unitA] }, (tx) => tx.roleUnitPermission.findMany())).toEqual([]);
    expect(await withScope({ kind: 'units', unitIds: [unitB] }, (tx) => tx.roleUnitPermission.findMany())).toHaveLength(1);
  });
});

describe('mask texts', () => {
  const rule = (unitId: string | null) => ({
    id: newId(),
    fieldKey: 'hr.employee.bank',
    unitId,
    replacementText: { de: 'Verborgen', en: 'Hidden' },
    setById: admin,
  });

  it('a hotel sets its own text; the central text needs group level', async () => {
    await withScope({ kind: 'units', unitIds: [unitA] }, (tx) => tx.fieldMaskRule.create({ data: rule(unitA) }));
    await expect(withScope({ kind: 'units', unitIds: [unitA] }, (tx) => tx.fieldMaskRule.create({ data: rule(null) }))).rejects.toThrow(
      /row-level security/,
    );
    await withScope({ kind: 'units', unitIds: [unitA], groupLevel: true }, (tx) => tx.fieldMaskRule.create({ data: rule(null) }));
  });

  it("another hotel's text is invisible, the central one is not", async () => {
    const seen = await withScope({ kind: 'units', unitIds: [unitB] }, (tx) =>
      tx.fieldMaskRule.findMany({ where: { fieldKey: 'hr.employee.bank' } }),
    );
    expect(seen.map((r) => r.unitId)).toEqual([null]);
  });
});

describe('support access and view as user', () => {
  it('support access is only for support accounts', async () => {
    const grant = (supportUserId: string) =>
      system((tx) =>
        tx.supportAccessGrant.create({
          data: {
            id: newId(),
            supportUserId,
            grantedById: admin,
            reason: 'Ticket 4711',
            scopeType: 'UNIT',
            scopeUnitId: unitA,
            roleId: roleId.SUP as string,
            endsAt: new Date(Date.now() + 3_600_000),
          },
        }),
      );
    await expect(grant(await createUser())).rejects.toThrow(/SUPPORT_ACCOUNT_REQUIRED/);
    await grant(await createUser({ kind: 'SUPPORT' }));
  });

  it('an admin has one active view-as at a time and never views as themselves', async () => {
    const target = await createUser();
    const deviceId = newId();
    const sessionId = newId();
    const hash = () => createHash('sha256').update(randomBytes(32)).digest();
    await system(async (tx) => {
      await tx.device.create({ data: { id: deviceId, userId: admin, deviceKeyHash: hash(), label: 'Chrome' } });
      await tx.session.create({
        data: {
          id: sessionId,
          userId: admin,
          deviceId,
          tokenHash: hash(),
          authMethod: 'PASSKEY',
          absoluteExpiresAt: new Date(Date.now() + 86_400_000),
        },
      });
    });
    const start = (targetUserId: string) =>
      system((tx) => tx.viewAsSession.create({ data: { id: newId(), adminUserId: admin, targetUserId, sessionId } }));
    await expect(start(admin)).rejects.toThrow();
    await start(target);
    await expect(start(await createUser())).rejects.toThrow();
  });
});
