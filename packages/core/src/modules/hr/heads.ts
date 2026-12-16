// Department heads that follow the facts (review 05 fixes, F-12; decision 15). Being head ends with the
// head's assignment in that hotel, with their deactivation, and when the department is switched off in the
// hotel; a department switched on again starts without a head. A head that had not started yet when its
// end comes is withdrawn (an empty period, `effective_to = effective_from`). Setting a head gives the head
// and employee profiles in that hotel when the account lacks them, through the rules of the rights page
// (review 06, F-01); ending it leaves them to the rights page, withdrawing it takes them back (decision 6).
import type { Tx } from '../../db/scope';
import { type Actor } from '../../platform/actor';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate, berlinDayStart, dateOnly, dayOf } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { newId } from '../../platform/ids';
import { lockPerson } from '../../platform/locks';
import { notify } from '../../platform/notifications/notify';
import type { AuthContext } from '../../platform/rights/engine/types';
import { assignRoleTx, loadTarget } from '../access/granting.service';

/**
 * Review 09, F-09 (decision 7): the head rows of one person that `endHeads` would end from `endDay`, locked in id
 * order and not yet written. The deactivation takes them first (the order of switching a department off), then the
 * people, and only then ends them: ending a head writes the account row (its rights version), which would take the
 * person's lock out of the lowest-first order.
 */
export async function lockHeadRows(tx: Tx, employeeId: string, endDay: string): Promise<void> {
  await tx.$queryRaw`
    SELECT 1 AS locked FROM department_heads
    WHERE employee_id = ${employeeId}::uuid AND (effective_to IS NULL OR effective_to > ${endDay}::date)
    ORDER BY id FOR NO KEY UPDATE`;
}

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
  const start = from > ctx.now ? from : ctx.now;
  for (const profile of ['EMP', 'DH'] as const) {
    const role = await tx.role.findUnique({ where: { profile }, select: { id: true } });
    if (!role) continue;
    // Review 08, F-19: running at the head's start (not one that ended earlier today: from the start, not the day's
    // first moment).
    const held = await tx.roleAssignment.findFirst({
      where: {
        userId: account.id,
        roleId: role.id,
        scopeType: 'UNIT',
        scopeUnitId: head.unitId,
        AND: [{ OR: [{ endedAt: null }, { endedAt: { gt: start } }] }, { OR: [{ validTo: null }, { validTo: { gt: start } }] }],
      },
      orderBy: { validFrom: 'asc' },
      select: { id: true, validFrom: true, source: true, endedAt: true, validTo: true },
    });
    // Review 07, F-03 (decision 4): held from this head's first day, nothing to give. A profile another head
    // gave for a later day is given again from this head's first day, through the same rules (the later one is
    // withdrawn in the same step). A profile given by hand for a later day is the rights page's: it waits.
    // Review 08, F-19: held only without an end; one that ends on a later day would leave the head without it, so
    // the admins are asked (the rights page would refuse the same role twice while it runs).
    if (held && held.validFrom <= start && held.endedAt === null && held.validTo === null) continue;
    if (held && held.validFrom <= start) {
      pending = true;
      continue;
    }
    const later = held && held.source === 'DEPARTMENT_HEAD' ? held : null;
    if (held && !later) {
      pending = true;
      continue;
    }
    // A refusal of the granting rules leaves the transaction as it was: the head is set, the profile waits.
    await tx.$executeRaw`SAVEPOINT head_profile`;
    try {
      // Withdrawn before it began (ended at the new start, so the duplicate check of the rights page sees it gone).
      if (later) await tx.roleAssignment.update({ where: { id: later.id }, data: { endedAt: start, endedById: ctx.principal.userId } });
      await assignRoleTx(
        tx,
        ctx,
        { stepUpAt: null },
        // The rights page's own checks of the person: not oneself, an account in the setter's area.
        await loadTarget(tx, ctx, account.id),
        newId(),
        { roleId: role.id, scopeType: 'UNIT', scopeUnitId: head.unitId, reason: 'Abteilungsleitung' },
        { from: start, source: { source: 'DEPARTMENT_HEAD', sourceId: head.id } },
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
      // `headId`: the fan-out sends nothing once this head is withdrawn (review 07, F-15).
      params: { name: head.name, href: `/settings/users/${account.id}/rights`, headId: head.id },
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
  if (given.length === 0) return 0;
  // Review 07, F-03 (decision 4): the profiles belong to "head of a department in this hotel". While another
  // head of the same person there runs or is planned, they stay and are tied to it instead.
  const withdrawn = await tx.departmentHead.findUniqueOrThrow({ where: { id: headId }, select: { employeeId: true } });
  const today = dateOnly(berlinDate(by.now));
  const other = (
    await tx.departmentHead.findMany({
      where: { employeeId: withdrawn.employeeId, unitId, id: { not: headId }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: today } }] },
      orderBy: [{ effectiveFrom: 'asc' }, { id: 'asc' }],
      select: { id: true, unitDepartmentId: true, effectiveFrom: true, effectiveTo: true },
    })
  ).find((head) => head.effectiveTo === null || head.effectiveTo > head.effectiveFrom);
  if (other) {
    for (const row of given) {
      // Review 08, F-21: the person before the role row (its trigger writes the account row), as the rights page does.
      await lockPerson(tx, row.userId);
      await tx.roleAssignment.update({ where: { id: row.id }, data: { sourceId: other.id } });
      await writeAudit(tx, by.actor, {
        unitId,
        module: 'admin',
        entityType: 'RoleAssignment',
        entityId: row.id,
        root: { entityType: 'User', entityId: row.userId },
        action: 'UPDATE',
        changes: [{ field: 'sourceId', old: headId, new: other.id }],
        reason: 'department head withdrawn; tied to the head of another department',
      });
    }
    return 0;
  }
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

/**
 * Review 07, F-15: whether a head's profiles still wait: its person's active account lacks the employee or the
 * department-head profile in the hotel from the head's first day (or from now, for a head that began). The
 * same request sent again answers what the first one did.
 */
export async function headProfilesWaiting(tx: Tx, headId: string, now: Date): Promise<boolean> {
  const head = await tx.departmentHead.findUnique({
    where: { id: headId },
    select: { employeeId: true, unitId: true, effectiveFrom: true },
  });
  if (!head) return false;
  const account = await tx.user.findFirst({
    where: { employeeId: head.employeeId, kind: 'INTERNAL', status: { not: 'DEACTIVATED' } },
    select: { id: true },
  });
  if (!account) return false;
  const from = berlinDayStart(dayOf(head.effectiveFrom));
  const at = from > now ? from : now;
  const held = await tx.roleAssignment.findMany({
    where: {
      userId: account.id,
      scopeType: 'UNIT',
      scopeUnitId: head.unitId,
      validFrom: { lte: at },
      role: { profile: { in: ['EMP', 'DH'] } },
      AND: [{ OR: [{ endedAt: null }, { endedAt: { gt: at } }] }, { OR: [{ validTo: null }, { validTo: { gt: at } }] }],
    },
    select: { role: { select: { profile: true } } },
  });
  const profiles = new Set(held.map((row) => row.role.profile));
  return !profiles.has('EMP') || !profiles.has('DH');
}
