// Department heads that follow the facts (review 05 fixes, F-12; decision 15). Being head ends with the
// head's assignment in that hotel, with their deactivation, and when the department is switched off in the
// hotel; a department switched on again starts without a head. A head that had not started yet when its
// end comes is withdrawn (an empty period, `effective_to = effective_from`). Setting a head gives the head
// and employee profiles in that hotel when the account lacks them; ending it leaves them to the rights page.
import type { Tx } from '../../db/scope';
import { type Actor } from '../../platform/actor';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDayStart, dateOnly, dayOf } from '../../platform/dates';
import { newId } from '../../platform/ids';

/** Ends the heads that match from `endDay` (a Berlin day) on, or withdraws those that start on it or later. */
export async function endHeads(
  tx: Tx,
  where: { employeeId?: string; unitId?: string; unitDepartmentId?: string },
  endDay: string,
  actor: Actor,
  reason: string,
): Promise<number> {
  const end = dateOnly(endDay);
  const rows = await tx.departmentHead.findMany({
    where: { ...where, OR: [{ effectiveTo: null }, { effectiveTo: { gt: end } }] },
    select: { id: true, unitId: true, unitDepartmentId: true, employeeId: true, effectiveFrom: true, effectiveTo: true },
  });
  for (const row of rows) {
    const to = row.effectiveFrom > end ? row.effectiveFrom : end;
    await tx.departmentHead.update({ where: { id: row.id }, data: { effectiveTo: to, version: { increment: 1 } } });
    await tx.user.updateMany({ where: { employeeId: row.employeeId }, data: { rightsVersion: { increment: 1 } } });
    await writeAudit(tx, actor, {
      unitId: row.unitId,
      module: 'hr',
      entityType: 'UnitDepartment',
      entityId: row.unitDepartmentId,
      action: 'UPDATE',
      changes: [{ field: 'headUntil', old: row.effectiveTo ? dayOf(row.effectiveTo) : null, new: dayOf(to) }],
      reason,
    });
  }
  return rows.length;
}

/**
 * Decision 15: the head's account gets the department-head and employee profiles in the hotel from the
 * head's first day, each only when the account holds no running or planned assignment of it there.
 */
export async function giveHeadProfiles(
  tx: Tx,
  head: { id: string; employeeId: string; unitId: string; effectiveFrom: string },
  by: { userId: string; actor: Actor },
): Promise<void> {
  const account = await tx.user.findFirst({
    where: { employeeId: head.employeeId, kind: 'INTERNAL', status: { not: 'DEACTIVATED' } },
    select: { id: true },
  });
  if (!account) return;
  const from = berlinDayStart(head.effectiveFrom);
  for (const profile of ['EMP', 'DH'] as const) {
    const role = await tx.role.findUnique({ where: { profile }, select: { id: true, key: true } });
    if (!role) continue;
    const held = await tx.roleAssignment.findFirst({
      where: {
        userId: account.id,
        roleId: role.id,
        scopeType: 'UNIT',
        scopeUnitId: head.unitId,
        endedAt: null,
        OR: [{ validTo: null }, { validTo: { gt: from } }],
      },
      select: { id: true },
    });
    if (held) continue;
    const id = newId();
    await tx.roleAssignment.create({
      data: {
        id,
        userId: account.id,
        roleId: role.id,
        scopeType: 'UNIT',
        scopeUnitId: head.unitId,
        validFrom: from,
        assignedById: by.userId,
        source: 'DEPARTMENT_HEAD',
        sourceId: head.id,
        reason: 'Abteilungsleitung',
      },
    });
    await writeAudit(tx, by.actor, {
      unitId: head.unitId,
      module: 'admin',
      entityType: 'RoleAssignment',
      entityId: id,
      root: { entityType: 'User', entityId: account.id },
      action: 'CREATE',
      changes: [
        { field: 'role', old: null, new: `${role.key} (UNIT ${head.unitId})` },
        { field: 'validFrom', old: null, new: from.toISOString() },
      ],
      reason: 'Abteilungsleitung',
    });
  }
}
