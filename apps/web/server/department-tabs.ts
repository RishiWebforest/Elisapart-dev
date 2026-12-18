// "Abteilung" (DH-01, DH-02, DH-04): the hotel a head's pages show, and which tabs they see there (step 6, part 3; plan
// row 14). The same check that opens each page (rule N-1).
import { accessToPath, type AuthContext } from '@elisapart/core';
import type { DepartmentTabsShown } from '@/components/department/department-tabs';

/** The active hotel if the person heads a department there, else the first one they head in. */
export function headedUnitOf(ctx: AuthContext, activeUnitId: string | null | undefined): string | undefined {
  const headed = [...(ctx.headedDepartments?.keys() ?? [])];
  return activeUnitId && headed.includes(activeUnitId) ? activeUnitId : headed[0];
}

export async function departmentTabsFor(ctx: AuthContext, unitId: string | undefined): Promise<DepartmentTabsShown> {
  return { corrections: unitId ? (await accessToPath(ctx, '/department/corrections', unitId)).access === 'ok' : false };
}
