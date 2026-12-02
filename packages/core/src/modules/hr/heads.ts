// Department heads that follow the facts (review 05 fixes, F-12; decision 15). Being head ends with the
// head's assignment in that hotel, with their deactivation, and when the department is switched off in the
// hotel; a department switched on again starts without a head. A head that had not started yet when its
// end comes is withdrawn (an empty period, `effective_to = effective_from`). Setting a head gives the head
// and employee profiles in that hotel when the account lacks them, through the rules of the rights page
// (review 06, F-01); ending it leaves them to the rights page, withdrawing it takes them back (decision 6).
import type { Tx } from '../../db/scope';
import { type Actor } from '../../platform/actor';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDayStart, dateOnly, dayOf } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { newId } from '../../platform/ids';
import { lockPerson } from '../../platform/locks';
import { notify } from '../../platform/notifications/notify';
import type { AuthContext } from '../../platform/rights/engine/types';
import { assignRoleTx, loadTarget } from '../access/granting.service';

/** Ends the heads that match from `endDay` (a Berlin day) on, or withdraws those that start on it or later. */
export async function endHeads(
  tx: Tx,
  where: { employeeId?: string; unitId?: string; unitDepartmentId?: string },
  endDay: string,
  actor: Actor,
  reason: string,
  now: Date,
): Promise<number> {
  const end = dateOnly(endDay);
  const rows = await tx.departmentHead.findMany({
    where: { ...where, OR: [{ effectiveTo: null }, { effectiveTo: { gt: end } }] },
    select: { id: true, unitId: true, unitDepartmentId: true, employeeId: true, effectiveFrom: true, effectiveTo: true },
  });
  for (const row of rows) {
    const to = row.effectiveFrom > end ? row.effectiveFrom : end;
    await tx.departmentHead.update({ where: { id: row.id }, data: { effectiveTo: to, version: { increment: 1 } } });
    // Withdrawn (it never ran, or ends on its first day): the profiles it gave go with it (decision 6).
    if (to.getTime() === row.effectiveFrom.getTime()) await takeHeadProfilesBack(tx, row.id, row.unitId, { actor, now });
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
 * Decision 15 with review 06, F-01 (decision 2): the head's account gets the department-head and employee
 * profiles in the hotel from the head's first day, each only when the account holds no running or planned
 * assignment of it there. They are given through `assignRoleTx`, with every rule of the rights page (the
 * right to manage rights there, the account in the setter's area, sensitive rights held, an identity check
 * for them); the person is told. When the setter may not give a profile, it is not given: the answer says
 * `pending`, and the holders of the right to manage rights in that hotel are asked (review 06 fixes, decision 3).
 */
export async function giveHeadProfiles(
  tx: Tx,
  ctx: AuthContext,
  head: { id: string; employeeId: string; unitId: string; effectiveFrom: string; name: string },
): Promise<{ pending: boolean }> {
  const account = await tx.user.findFirst({
    where: { employeeId: head.employeeId, kind: 'INTERNAL', status: { not: 'DEACTIVATED' } },
    select: { id: true },
  });
  if (!account) return { pending: false };
  const from = berlinDayStart(head.effectiveFrom);
  let pending = false;
  for (const profile of ['EMP', 'DH'] as const) {
    const role = await tx.role.findUnique({ where: { profile }, select: { id: true } });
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
    // A refusal of the granting rules leaves the transaction as it was: the head is set, the profile waits.
    await tx.$executeRaw`SAVEPOINT head_profile`;
    try {
      await assignRoleTx(
        tx,
        ctx,
        { stepUpAt: null },
        // The rights page's own checks of the person: not oneself, an account in the setter's area.
        await loadTarget(tx, ctx, account.id),
        newId(),
        { roleId: role.id, scopeType: 'UNIT', scopeUnitId: head.unitId, reason: 'Abteilungsleitung' },
        { from: from > ctx.now ? from : ctx.now, source: { source: 'DEPARTMENT_HEAD', sourceId: head.id } },
      );
      await tx.$executeRaw`RELEASE SAVEPOINT head_profile`;
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT head_profile`;
      pending = true;
    }
  }
  if (pending) {
    await notify(tx, {
      event: 'hr.department.head-profiles',
      recordType: 'User',
      recordId: account.id,
      unitId: head.unitId,
      recipients: { holders: { right: 'admin.rights_manage', unitId: head.unitId } },
      actorUserId: ctx.principal.userId,
      params: { name: head.name, href: `/settings/users/${account.id}/rights` },
      dedupeKey: `hr.department.head-profiles:${head.id}`,
    });
  }
  return { pending };
}

/**
 * Review 06 fixes, decision 6: a head withdrawn before or on its first day (a mistake, or ended before it
 * began) takes the profiles given with it away again; an ended head leaves them to the rights page
 * (decision 15). The person is told.
 */
export async function takeHeadProfilesBack(tx: Tx, headId: string, unitId: string, by: { actor: Actor; now: Date }): Promise<number> {
  const given = await tx.roleAssignment.findMany({
    where: { source: 'DEPARTMENT_HEAD', sourceId: headId, endedAt: null },
    select: { id: true, userId: true },
  });
  for (const row of given) {
    await lockPerson(tx, row.userId);
    await tx.roleAssignment.update({ where: { id: row.id }, data: { endedAt: by.now, endedById: by.actor.userId } });
    await writeAudit(tx, by.actor, {
      unitId,
      module: 'admin',
      entityType: 'RoleAssignment',
      entityId: row.id,
      root: { entityType: 'User', entityId: row.userId },
      action: 'UPDATE',
      changes: [{ field: 'endedAt', old: null, new: by.now.toISOString() }],
      reason: 'department head withdrawn',
    });
  }
  for (const userId of new Set(given.map((row) => row.userId))) {
    await notify(tx, {
      event: 'account.rights.changed',
      recordType: 'User',
      recordId: userId,
      unitId: null,
      recipients: { users: [userId] },
      actorUserId: by.actor.userId,
      params: { actor: by.actor.label },
      dedupeKey: `rights:${userId}:head-withdrawn:${headId}`,
    });
  }
  return given.length;
}
