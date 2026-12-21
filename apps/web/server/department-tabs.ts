// "Abteilung" (DH-01, DH-02, DH-04): the hotel a head's pages show, and which tabs they see there (step 6, part 3; plan
// row 14). The same check that opens each page (rule N-1).
import { accessToPath, type AuthContext } from '@elisapart/core';
import type { DepartmentTabsShown } from '@/components/department/department-tabs';

/**
 * The active hotel if the person heads a department there, else the first one they head in; with `right` (a page that
 * needs it, as DH-04 `time.correction_decide`), the first headed hotel where the right counts (review 11 F-23).
 */
export function headedUnitOf(ctx: AuthContext, activeUnitId: string | null | undefined, right?: string): string | undefined {
  const headed = [...(ctx.headedDepartments?.keys() ?? [])];
  if (activeUnitId && headed.includes(activeUnitId)) return activeUnitId;
  if (right === undefined) return headed[0];
  const holds = (unitId: string) => {
    const info = ctx.grants.units.get(unitId)?.get(right);
    return info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
  };
  return headed.find(holds) ?? headed[0];
}

export async function departmentTabsFor(ctx: AuthContext, unitId: string | undefined): Promise<DepartmentTabsShown> {
  return { corrections: unitId ? (await accessToPath(ctx, '/department/corrections', unitId)).access === 'ok' : false };
}
