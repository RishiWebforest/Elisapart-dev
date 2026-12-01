// Review of the rights engine as pure functions: findings R3b (own ∩ own in a view) and R5
// (protected fields the subject always sees). Tests marked it.fails reproduce a defect: they assert
// the correct behaviour and fail today.
import { describe, expect, it } from 'vitest';
import { CATALOGUE } from '../../src/platform/rights/catalogue';
import type { RecordScope } from '../../src/platform/rights/catalogue/types';
import { recordPasses } from '../../src/platform/rights/engine/authorize';
import { computeEffectiveGrants, intersectGrants, type AssignmentRow, type GrantInputs } from '../../src/platform/rights/engine/compute';
import { canReveal, protectedField, type FieldSubject } from '../../src/platform/rights/engine/fields';
import type { AuthContext, EffectiveGrants } from '../../src/platform/rights/engine/types';

const POT = 'unit-potsdam';
const CEN = 'unit-central';
const profile = (name: 'SA' | 'LA' | 'EMP') =>
  CATALOGUE.filter((p) => p.defaults[name]).map((p) => ({ key: p.key, scope: p.defaults[name] as RecordScope }));
const rolePermissions = new Map([
  ['SA', profile('SA')],
  ['LA', profile('LA')],
  ['EMP', profile('EMP')],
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
const compute = (inputs: Partial<GrantInputs>) =>
  computeEffectiveGrants({
    assignments: [],
    overrides: [],
    rolePermissions,
    roleUnitPermissions: [],
    supportGrants: new Map(),
    allUnits: [
      { id: POT, type: 'HOTEL' },
      { id: CEN, type: 'CENTRAL' },
    ],
    groupMembers: new Map(),
    ...inputs,
  });
const context = (userId: string, employeeId: string | null, grants: EffectiveGrants, viewAs?: AuthContext['viewAs']): AuthContext => ({
  principal: { userId, kind: 'INTERNAL', employeeId, displayName: userId, locale: 'de' },
  grants,
  now: new Date('2027-01-15T10:00:00Z'),
  headedDepartments: new Map(),
  stages: new Map(),
  ...(viewAs ? { viewAs } : {}),
});

describe('R3b: own ∩ own in a view', () => {
  const admin = { userId: 'admin', employeeId: 'emp-admin' };
  const viewed = { userId: 'viewed', employeeId: 'emp-viewed' };
  const own = compute({ assignments: [assignment('EMP')] });

  it('since the fix (V-8): a right both hold for their own records only is not part of the view', () => {
    const both = intersectGrants(own, own);
    expect(both.units.get(POT)?.has('hr.employee_view')).toBe(false);
  });

  it('an admin holding a right for their own records only reads none of the viewed person’s records in a view', () => {
    const adminCtx = context(admin.userId, admin.employeeId, own);
    const viewedRecord = { unitId: POT, record: { ownerEmployeeIds: [viewed.employeeId] } };
    const adminInfo = own.units.get(POT)?.get('hr.employee_view');
    // Without a view: refused.
    expect(adminInfo).toBeDefined();
    expect(adminInfo !== undefined && recordPasses(adminCtx, adminInfo, viewedRecord)).toBe(false);
    // In the view (principal = viewed person, grants = intersection): must be refused as well.
    const viewCtx = context(viewed.userId, viewed.employeeId, intersectGrants(own, own), {
      adminUserId: admin.userId,
      viewAsSessionId: 'v',
    });
    const info = viewCtx.grants.units.get(POT)?.get('hr.employee_view');
    expect(info !== undefined && recordPasses(viewCtx, info, viewedRecord)).toBe(false);
  });

  it('an admin holding the right for all records sees the viewed person’s own records (intended, V-4)', () => {
    const superAdmin = compute({ assignments: [assignment('SA', { scopeType: 'GROUP_WIDE', scopeUnitId: null })] });
    const viewCtx = context(viewed.userId, viewed.employeeId, intersectGrants(superAdmin, own), {
      adminUserId: admin.userId,
      viewAsSessionId: 'v',
    });
    const info = viewCtx.grants.units.get(POT)?.get('hr.employee_view');
    expect(info?.scopes).toEqual(['OWN']);
    expect(info !== undefined && recordPasses(viewCtx, info, { unitId: POT, record: { ownerEmployeeIds: [viewed.employeeId] } })).toBe(
      true,
    );
    expect(info !== undefined && recordPasses(viewCtx, info, { unitId: POT, record: { ownerEmployeeIds: ['someone-else'] } })).toBe(false);
  });
});

describe('R5: fields the subject sees "if marked employee-visible" / "after release"', () => {
  const subjectCtx = context('subject', 'emp-subject', compute({ assignments: [assignment('EMP')] }));
  // Every shape of input canReveal accepts, for the subject's own row.
  const inputs: FieldSubject[] = [
    { unitId: POT, subjectUserId: 'subject' },
    { unitId: POT, subjectEmployeeId: 'emp-subject' },
    { unitId: null, subjectEmployeeId: 'emp-subject' },
    { unitId: POT, subjectEmployeeId: 'emp-subject', record: {} },
    { unitId: POT, subjectEmployeeId: 'emp-subject', record: { ownerEmployeeIds: [] } },
    { unitId: POT, subjectEmployeeId: 'emp-subject', record: { subjectEmployeeId: 'emp-subject', ownerEmployeeIds: ['emp-subject'] } },
    { unitId: POT, subjectEmployeeId: 'emp-subject', entityType: 'Employee', entityId: 'doc-1' },
    // Step 3, part 2: a document not marked for the person (or not yet released).
    { unitId: POT, subjectEmployeeId: 'emp-subject', entityType: 'PersonnelDocument', entityId: 'doc-2', shownToSubject: false },
  ];

  it('a field without "self" (hr.file.internal) stays hidden from the subject', () => {
    const internal = protectedField('hr.file.internal');
    for (const input of inputs) expect(canReveal(subjectCtx, internal, input)).toBe(false);
  });

  it('every input that does not say "not marked" reveals both fields to the subject', () => {
    for (const key of ['hr.file.disciplinary', 'payroll.document.others']) {
      const definition = protectedField(key);
      expect(definition.selfVisible, key).toBe(true);
      for (const input of inputs.filter((entry) => entry.shownToSubject !== false))
        expect(canReveal(subjectCtx, definition, input), `${key} ${JSON.stringify(input)}`).toBe(true);
    }
    // Someone else without the reveal right does not see them.
    const colleague = context('colleague', 'emp-colleague', compute({ assignments: [assignment('EMP')] }));
    expect(canReveal(colleague, protectedField('hr.file.disciplinary'), inputs[1] as FieldSubject)).toBe(false);
  });

  // Fixed with step 3, part 2 (`shownToSubject`): was a known issue (review 01, F-20).
  it('a disciplinary document not marked employee-visible, and a payroll document not yet released, can be hidden from the subject', () => {
    for (const key of ['hr.file.disciplinary', 'payroll.document.others']) {
      const definition = protectedField(key);
      // At least one input (a not-released / not-employee-visible document) must hide it from the subject.
      expect(
        inputs.some((input) => !canReveal(subjectCtx, definition, input)),
        key,
      ).toBe(true);
    }
  });
});
