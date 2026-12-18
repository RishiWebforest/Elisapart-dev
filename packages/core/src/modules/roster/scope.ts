// Review 08, F-03 (decision 3): which departments of a hotel a reader sees for a roster right. With the scope "all"
// every department (`null`); otherwise only the departments they head today (`ctx.headedDepartments`), which is none
// for a former head who kept the profiles. The week view, the draft comparison, the confirmations list and their
// alerts, and the print all ask this one rule; a check of the right without the department would let any scope through.
import type { AuthContext } from '../../platform/rights/engine/types';

export function departmentScopeOf(ctx: AuthContext, unitId: string, right: string): string[] | null {
  const scopes = ctx.grants.units.get(unitId)?.get(right)?.scopes ?? [];
  if (scopes.includes('ALL')) return null;
  // Review 09 decision 9, review 10 F-21: the headed departments only with the scope "department"; "own", "summary"
  // or none reach no department.
  return scopes.includes('DEPARTMENT') ? (ctx.headedDepartments?.get(unitId) ?? []) : [];
}

/** Whether a department is within such a scope. */
export const withinScope = (scope: string[] | null, unitDepartmentId: string | null | undefined) =>
  scope === null || (unitDepartmentId != null && scope.includes(unitDepartmentId));
