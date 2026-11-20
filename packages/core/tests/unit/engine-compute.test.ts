// Step 3 of the authorisation order, tested as a pure function (foundation plan R-3, R-8…R-11, R-14).
import { describe, expect, it } from 'vitest';
import { CATALOGUE } from '../../src/platform/rights/catalogue';
import type { RecordScope } from '../../src/platform/rights/catalogue/types';
import { recordPasses, scopeFilter } from '../../src/platform/rights/engine/authorize';
import {
  computeEffectiveGrants,
  intersectGrants,
  type AssignmentRow,
  type GrantInputs,
  type OverrideRow,
} from '../../src/platform/rights/engine/compute';
import type { AuthContext, EffectiveGrants, RecordFacts } from '../../src/platform/rights/engine/types';

const POT = 'unit-potsdam';
const WER = 'unit-werder';
const CEN = 'unit-central';
const allUnits = [
  { id: POT, type: 'HOTEL' as const },
  { id: WER, type: 'HOTEL' as const },
  { id: CEN, type: 'CENTRAL' as const },
];
const profile = (name: 'SA' | 'LA' | 'DH' | 'EMP' | 'PO' | 'SUP') =>
  CATALOGUE.filter((p) => p.defaults[name]).map((p) => ({ key: p.key, scope: p.defaults[name] as RecordScope }));
const rolePermissions = new Map([
  ['SA', profile('SA')],
  ['LA', profile('LA')],
  ['EMP', profile('EMP')],
  ['SUP', profile('SUP')],
]);

const assignment = (roleId: string, scope: Partial<AssignmentRow> = {}): AssignmentRow => ({
  roleId,
  scopeType: 'UNIT',
  scopeUnitId: POT,
  scopeUnitGroupId: null,
  source: 'MANUAL',
  sourceId: null,
  ...scope,
});
const override = (data: Partial<OverrideRow>): OverrideRow => ({
  permissionKey: null,
  module: null,
  effect: 'GRANT',
  recordScope: 'ALL',
  scopeType: 'UNIT',
  scopeUnitId: POT,
  scopeUnitGroupId: null,
  subjectEmployeeId: null,
  source: 'MANUAL',
  sourceId: null,
  ...data,
});
const compute = (inputs: Partial<GrantInputs>) =>
  computeEffectiveGrants({
    assignments: [],
    overrides: [],
    rolePermissions,
    roleUnitPermissions: [],
    supportGrants: new Map(),
    allUnits,
    groupMembers: new Map(),
    ...inputs,
  });
const has = (grants: EffectiveGrants, unitId: string, key: string) => {
  const info = grants.units.get(unitId)?.get(key);
  return info !== undefined && info.missing.length === 0;
};

describe('scopes of a grant', () => {
  it('one unit: the hotel director holds exactly the profile there and nothing elsewhere', () => {
    const grants = compute({ assignments: [assignment('LA')] });
    const expected = profile('LA').filter(({ key }) => CATALOGUE.find((p) => p.key === key)?.scopeKind === 'UNIT');
    expect([...(grants.units.get(POT)?.keys() ?? [])].sort()).toEqual(expected.map((p) => p.key).sort());
    expect(grants.units.has(WER)).toBe(false);
    expect(grants.unitIds).toEqual([POT]);
    expect(grants.groupLevel).toBe(false);
  });

  it('a unit group covers its current members', () => {
    const grants = compute({
      assignments: [assignment('LA', { scopeType: 'UNIT_GROUP', scopeUnitId: null, scopeUnitGroupId: 'north' })],
      groupMembers: new Map([['north', [POT, WER]]]),
    });
    expect(grants.unitIds.sort()).toEqual([POT, WER].sort());
  });

  it('"all hotels" covers every hotel but not Central, and gives no group-level function', () => {
    const grants = compute({ assignments: [assignment('SA', { scopeType: 'ALL_HOTELS', scopeUnitId: null })] });
    expect(grants.unitIds.sort()).toEqual([POT, WER].sort());
    expect(grants.group.size).toBe(0);
    expect(grants.groupLevel).toBe(false);
  });

  it('group-wide covers every unit, Central included, and the group-level functions (R-3)', () => {
    const grants = compute({ assignments: [assignment('SA', { scopeType: 'GROUP_WIDE', scopeUnitId: null })] });
    expect(grants.unitIds.sort()).toEqual([CEN, POT, WER].sort());
    expect(grants.groupLevel).toBe(true);
    expect(grants.group.has('admin.units_manage')).toBe(true);
    expect(has(grants, POT, 'admin.units_manage')).toBe(false);
    const groupKeys = CATALOGUE.filter((p) => p.scopeKind === 'GROUP' && p.defaults.SA).map((p) => p.key);
    expect([...grants.group.keys()].sort()).toEqual(groupKeys.sort());
  });
});

describe('what counts', () => {
  it("a hotel's exception on a role adds or removes a key in that hotel only", () => {
    const grants = compute({
      assignments: [assignment('LA'), assignment('LA', { scopeUnitId: WER })],
      roleUnitPermissions: [
        { roleId: 'LA', unitId: WER, key: 'time.month_close', effect: 'GRANT', scope: 'ALL' },
        { roleId: 'LA', unitId: WER, key: 'roster.publish', effect: 'DENY', scope: null },
      ],
    });
    expect([has(grants, WER, 'time.month_close'), has(grants, POT, 'time.month_close')]).toEqual([true, false]);
    expect([has(grants, WER, 'roster.publish'), has(grants, POT, 'roster.publish')]).toEqual([false, true]);
  });

  it('a deny beats a role grant and an individual grant (R-9)', () => {
    const grants = compute({
      assignments: [assignment('LA')],
      overrides: [
        override({ permissionKey: 'roster.publish' }),
        override({ permissionKey: 'roster.publish', effect: 'DENY', recordScope: null }),
      ],
    });
    expect(has(grants, POT, 'roster.publish')).toBe(false);
    expect(has(grants, POT, 'roster.edit')).toBe(true);
  });

  it('a deny for one subject keeps the key and excludes only that subject', () => {
    const grants = compute({
      assignments: [assignment('SA', { scopeType: 'GROUP_WIDE', scopeUnitId: null })],
      overrides: [override({ permissionKey: 'hr.salary_view', effect: 'DENY', recordScope: null, subjectEmployeeId: 'emp-alex' })],
    });
    expect(grants.units.get(POT)?.get('hr.salary_view')?.deniedSubjects).toEqual(['emp-alex']);
    expect(grants.units.get(WER)?.get('hr.salary_view')?.deniedSubjects).toEqual([]);
  });

  it('a module-wide grant covers only the non-sensitive keys of the module (R-11)', () => {
    const grants = compute({ overrides: [override({ module: 'hr' })] });
    const hr = [...(grants.units.get(POT)?.keys() ?? [])];
    expect(hr).toContain('hr.employee_view');
    expect(hr.filter((key) => CATALOGUE.find((p) => p.key === key)?.sensitive)).toEqual([]);
    expect(hr).not.toContain('hr.salary_view');
  });

  it('a key whose prerequisite is missing does not count, and says what is missing (R-8)', () => {
    const grants = compute({ overrides: [override({ permissionKey: 'hr.salary_edit' })] });
    expect(grants.units.get(POT)?.get('hr.salary_edit')?.missing).toEqual(['hr.salary_view']);
    const withView = compute({ overrides: [override({ permissionKey: 'hr.salary_edit' }), override({ permissionKey: 'hr.salary_view' })] });
    expect(has(withView, POT, 'hr.salary_edit')).toBe(true);
  });

  it('scopes from several sources add up', () => {
    const grants = compute({
      assignments: [assignment('EMP')],
      overrides: [override({ permissionKey: 'hr.employee_view', recordScope: 'DEPARTMENT' })],
    });
    expect(grants.units.get(POT)?.get('hr.employee_view')?.scopes.sort()).toEqual(['DEPARTMENT', 'OWN']);
  });
});

describe('support access', () => {
  const support = (included: string[] = [], extra: OverrideRow[] = []) =>
    compute({
      assignments: [assignment('SUP', { source: 'SUPPORT_GRANT', sourceId: 'grant-1' })],
      overrides: extra,
      supportGrants: new Map([['grant-1', { includedSensitiveKeys: included }]]),
    });

  it('counts only while its grant is active', () => {
    expect(has(support(), POT, 'admin.settings_view')).toBe(true);
    const ended = compute({ assignments: [assignment('SUP', { source: 'SUPPORT_GRANT', sourceId: 'grant-1' })] });
    expect(ended.unitIds).toEqual([]);
  });

  it('never carries a sensitive key unless the grant names it', () => {
    const sensitive = override({ permissionKey: 'hr.salary_view', source: 'SUPPORT_GRANT', sourceId: 'grant-1' });
    expect(has(support([], [sensitive]), POT, 'hr.salary_view')).toBe(false);
    expect(has(support(['hr.salary_view'], [sensitive]), POT, 'hr.salary_view')).toBe(true);
  });
});

describe('view as user', () => {
  it('shows only what both the admin and the target may see', () => {
    const admin = compute({ assignments: [assignment('SA', { scopeType: 'GROUP_WIDE', scopeUnitId: null })] });
    const employee = compute({ assignments: [assignment('EMP')] });
    const both = intersectGrants(admin, employee);
    expect(both.unitIds).toEqual([POT]);
    expect(both.groupLevel).toBe(false);
    // The admin holds hr.employee_view for all records, the employee for their own: in the view it
    // counts with the employee's reach ("all records" includes "own").
    expect(both.units.get(POT)?.get('hr.employee_view')?.scopes).toEqual(['OWN']);
    expect(both.units.get(POT)?.has('roster.view_published')).toBe(true);
    // What the employee does not hold is not in the view, whatever the admin holds.
    expect(both.units.get(POT)?.has('hr.salary_view')).toBe(false);
    expect(both.units.get(POT)?.has('admin.users_view')).toBe(false);
    expect(both.group.size).toBe(0);
  });

  it('a view of each profile by a Super Admin shows that profile’s rights exactly', () => {
    const admin = compute({ assignments: [assignment('SA', { scopeType: 'GROUP_WIDE', scopeUnitId: null })] });
    for (const name of ['LA', 'EMP'] as const) {
      const person = compute({ assignments: [assignment(name)] });
      const view = intersectGrants(admin, person).units.get(POT);
      const own = person.units.get(POT);
      expect([...(view?.keys() ?? [])].sort()).toEqual([...(own?.keys() ?? [])].sort());
      for (const [key, info] of own ?? []) expect(view?.get(key)?.scopes).toEqual(info.scopes);
    }
  });

  it('never shows more than the admin holds', () => {
    // An admin with a right for their own records only, viewing someone who holds it for all records:
    // "own" would mean the viewed person's records in the view, so the right is not part of it (V-8).
    const limited = compute({ assignments: [assignment('EMP')] });
    const wide = compute({ assignments: [assignment('LA')] });
    const view = intersectGrants(limited, wide).units.get(POT);
    expect(view?.has('hr.employee_view')).toBe(false);
    expect(view?.has('roster.publish')).toBe(false);
  });
});

// R-14: a list never contains a row its detail would refuse, and never misses one it would allow.
describe('list and detail agree (R-14)', () => {
  const KEY = 'hr.employee_view'; // always-on module; allows ALL, DEPARTMENT and OWN
  const employees = ['emp-me', 'emp-a', 'emp-b'];
  const departments = ['dep-1', 'dep-2'];
  const rows = [POT, WER, CEN].flatMap((unitId) =>
    employees.flatMap((employeeId) =>
      departments.map((departmentId) => ({ unitId, employeeId, departmentId, subjectId: employeeId as string | null })),
    ),
  );
  rows.push({ unitId: POT, employeeId: 'emp-a', departmentId: 'dep-1', subjectId: null });

  type Where = Record<string, unknown>;
  const matches = (row: Record<string, unknown>, where: Where): boolean =>
    Object.entries(where).every(([field, condition]) => {
      if (field === 'OR') return (condition as Where[]).some((w) => matches(row, w));
      if (field === 'AND') return (condition as Where[]).every((w) => matches(row, w));
      if (condition === null || typeof condition !== 'object') return row[field] === condition;
      const c = condition as { in?: unknown[]; notIn?: unknown[] };
      if (c.in) return c.in.includes(row[field]);
      if (c.notIn) return row[field] !== null && !c.notIn.includes(row[field]);
      throw new Error(`unsupported condition on ${field}`);
    });

  let seed = 20261118;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)] as T;

  it('for 300 random grant sets', async () => {
    for (let round = 0; round < 300; round += 1) {
      const overrides: OverrideRow[] = Array.from({ length: 1 + Math.floor(random() * 4) }, () => {
        const deny = random() < 0.25;
        return override({
          permissionKey: KEY,
          effect: deny ? 'DENY' : 'GRANT',
          recordScope: deny ? null : pick(['ALL', 'DEPARTMENT', 'OWN'] as const),
          scopeUnitId: pick([POT, WER, CEN]),
          subjectEmployeeId: deny && random() < 0.7 ? pick(employees) : null,
        });
      });
      const ctx: AuthContext = {
        principal: { userId: 'user-me', kind: 'INTERNAL', employeeId: 'emp-me', displayName: 'Me', locale: 'de' },
        grants: compute({ overrides }),
        now: new Date(),
        headedDepartments: new Map([[POT, random() < 0.5 ? ['dep-1'] : []]]),
        // No unit_modules rows: hr counts as live (D-2), and no database is needed.
        stages: new Map(),
      };
      const where = await scopeFilter(null as never, ctx, KEY, {
        unitField: 'unitId',
        ownWhere: (c) => (c.principal.employeeId ? { employeeId: c.principal.employeeId } : null),
        departmentField: 'departmentId',
        subjectField: 'subjectId',
      });
      for (const row of rows) {
        const info = ctx.grants.units.get(row.unitId)?.get(KEY);
        const record: RecordFacts = {
          ownerEmployeeIds: [row.employeeId],
          departmentIds: [row.departmentId],
          subjectEmployeeId: row.subjectId,
        };
        const detail = info !== undefined && info.missing.length === 0 && recordPasses(ctx, info, { unitId: row.unitId, record });
        expect(matches(row, where), `round ${round} ${JSON.stringify({ row, overrides })}`).toBe(detail);
      }
    }
  });
});
