// Onboarding and offboarding (build step 3, part 3; docs/plans/employees.md, rules ON-1 to ON-4 and OF-1
// to OF-5). The onboarding checklist is worked out from the record itself, not ticked by hand (ON-1); an
// item that does not apply is marked so with a reason (ON-2). Offboarding shows what is still open (OF-1);
// the hourly job `hr.tick` tells who manages offboarding before the exit (OF-2) and deactivates the person
// after it (OF-3). Nothing is deleted.
import { withScope, systemScope, type Tx } from '../../db/scope';
import { SYSTEM_ACTOR, SYSTEM_USER_ID } from '../../platform/actor';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate, dayOf } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { captureError } from '../../platform/error-log/capture';
import { logger } from '../../platform/logger';
import { raisedByDatabase } from '../../db/conflicts';
import { isUuid } from '../../platform/lists';
import { notifyOnce } from '../../platform/notifications/notify';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import { assertUserVisible, holdsBeyond, openAssignment, openGrant } from '../../platform/rights/visibility';
import type { AuthContext } from '../../platform/rights/engine/types';
import { HR_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { endSessionsOf } from '../auth/tokens.service';
import { detailOf, forChange, loadVisible, type EmployeeDetail } from './employees.service';
import { acrossHotels, invalidState, lockEmployee, notFound, validation } from './shared';
import { endRepresentationsWhereGone, lockPersonAndSubstitutes } from './representation.service';
import { endHeads, lockHeadRows } from './heads';
import { futureShiftCount, releaseShiftsOf } from '../roster/leavers';
import { closeSessionsOfLeaver, shiftRunningFor } from '../time/leavers';
import { hasActivePin, revokePinOf, timeClockOn } from '../time/shared';

const CREATE = 'hr.employee_create';
const OFFBOARD = 'hr.offboarding_manage';
const SALARY_EDIT = 'hr.salary_edit';
const USERS_MANAGE = 'admin.users_manage';

/**
 * ON-1: the items of the checklist. `document:<typeId>` for each personnel type required at onboarding; `kiosk-pin`
 * (build step 6) only where the home hotel uses the time clock.
 */
export type OnboardingKey = 'account' | 'invitation' | 'role' | 'kiosk-pin' | 'working-time' | 'leave' | 'salary' | `document:${string}`;

export interface OnboardingItem {
  key: OnboardingKey;
  /** For a document: the type's name. */
  label: string | null;
  labelEn: string | null;
  done: boolean;
  /** ON-2: marked "does not apply", with the reason. */
  notApplicable: string | null;
  /** Who completes it: the hotel, or Central (the salary, OQ-3). */
  by: 'hotel' | 'central';
  /** The item may be marked "does not apply" (not the working time, leave or salary). */
  skippable: boolean;
}

export interface Onboarding {
  employeeId: string;
  status: EmployeeDetail['status'];
  onboardedAt: string | null;
  items: OnboardingItem[];
  done: number;
  total: number;
  version: number;
  /** F-22: the reader does not see the person's home hotel; onboarding is kept there. */
  managedElsewhere: boolean;
  may: { finish: boolean; markNotApplicable: boolean };
}

const notApplicableOf = (value: unknown): Record<string, string> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, string>) : {};
const english = (labels: unknown): string | null => {
  const value = (labels as { en?: unknown } | null)?.en;
  return typeof value === 'string' && value.trim() ? value : null;
};

/** The facts behind the checklist, read in system scope by the caller or as the reader. */
async function checklistOf(tx: Tx, employeeId: string, homeUnitId: string, now: Date): Promise<Omit<OnboardingItem, 'notApplicable'>[]> {
  const employee = await tx.employee.findUniqueOrThrow({
    where: { id: employeeId },
    select: { user: { select: { id: true, status: true } } },
  });
  const user = employee.user;
  const role = user
    ? await tx.roleAssignment.count({
        where: { userId: user.id, scopeUnitId: homeUnitId, endedAt: null, OR: [{ validTo: null }, { validTo: { gt: now } }] },
      })
    : 0;
  const terms = await tx.employeeTerms.findMany({ where: { employeeId }, select: { annualLeaveDays: true } });
  const salaries = await tx.employeeSalary.count({ where: { employeeId } });
  const required = await tx.masterValue.findMany({
    where: {
      listKey: 'document-type',
      active: true,
      OR: [{ unitId: null }, { unitId: homeUnitId }],
      documentType: { requiredAtOnboarding: true },
    },
    orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
    select: { id: true, label: true, labels: true },
  });
  const filed = new Set(
    (
      await tx.personnelDocument.findMany({
        where: { employeeId, removedAt: null, fileId: { not: null }, documentTypeId: { in: required.map((type) => type.id) } },
        select: { documentTypeId: true },
      })
    ).map((row) => row.documentTypeId),
  );
  // Build step 6 (T-3): a clock-in PIN, only where the home hotel uses the time clock (its module not OFF).
  const pin = (await timeClockOn(tx, homeUnitId)) ? await hasActivePin(tx, employeeId) : null;
  return [
    { key: 'account', label: null, labelEn: null, done: user !== null, by: 'hotel', skippable: true },
    {
      key: 'invitation',
      label: null,
      labelEn: null,
      done: user?.status === 'INVITED' || user?.status === 'ACTIVE',
      by: 'hotel',
      skippable: true,
    },
    { key: 'role', label: null, labelEn: null, done: role > 0, by: 'hotel', skippable: true },
    ...(pin === null ? [] : [{ key: 'kiosk-pin' as const, label: null, labelEn: null, done: pin, by: 'hotel' as const, skippable: true }]),
    { key: 'working-time', label: null, labelEn: null, done: terms.length > 0, by: 'hotel', skippable: false },
    { key: 'leave', label: null, labelEn: null, done: terms.some((row) => Number(row.annualLeaveDays) > 0), by: 'hotel', skippable: false },
    { key: 'salary', label: null, labelEn: null, done: salaries > 0, by: 'central', skippable: false },
    ...required.map((type) => ({
      key: `document:${type.id}` as const,
      label: type.label,
      labelEn: english(type.labels),
      done: filed.has(type.id),
      by: 'hotel' as const,
      skippable: true,
    })),
  ];
}

function withSkips(items: Omit<OnboardingItem, 'notApplicable'>[], skips: Record<string, string>): OnboardingItem[] {
  return items.map((item) => ({ ...item, notApplicable: item.skippable && !item.done ? (skips[item.key] ?? null) : null }));
}
const open = (items: OnboardingItem[]) => items.filter((item) => !item.done && item.notApplicable === null);

/** ADM-22: the checklist of a person the reader may see (E-1). */
export async function onboardingOf(ctx: AuthContext, employeeId: string): Promise<Onboarding> {
  if (!isUuid(employeeId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const employee = await loadVisible(tx, ctx, employeeId);
    // F-22: onboarding belongs to the home hotel; a reader who does not see it gets the tab without actions.
    const home = employee.assignments.find((row) => row.isHome) ?? null;
    if (!home)
      return {
        employeeId,
        status: employee.lifecycleStatus,
        onboardedAt: employee.onboardedAt?.toISOString() ?? null,
        items: [],
        done: 0,
        total: 0,
        version: employee.version,
        managedElsewhere: true,
        may: { finish: false, markNotApplicable: false },
      };
    const items = withSkips(await checklistOf(tx, employeeId, home.unitId, ctx.now), notApplicableOf(employee.onboardingNotApplicable));
    const mayCreate =
      !ctx.viewAs && (await can(tx, ctx, CREATE, { unitId: home.unitId, access: 'write', record: { subjectEmployeeId: employeeId } }));
    return {
      employeeId,
      status: employee.lifecycleStatus,
      onboardedAt: employee.onboardedAt?.toISOString() ?? null,
      items,
      done: items.filter((item) => item.done || item.notApplicable !== null).length,
      total: items.length,
      version: employee.version,
      managedElsewhere: false,
      may: {
        finish: mayCreate && employee.onboardedAt === null && open(items).length === 0,
        markNotApplicable: mayCreate && employee.onboardedAt === null,
      },
    };
  });
}

/** ON-2: an item marked "does not apply" (with a reason), or taken back (reason null). */
export async function markOnboardingItem(
  ctx: AuthContext,
  employeeId: string,
  key: string,
  input: { version: number; reason: string | null },
): Promise<Onboarding> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  await withScope(scopeOf(ctx), async (tx) => {
    const { employee, home } = await forChange(tx, ctx, employeeId, CREATE, input.version);
    if (employee.onboardedAt) throw invalidState('Onboarding is finished.');
    const items = await checklistOf(tx, employeeId, home.unitId, ctx.now);
    const item = items.find((entry) => entry.key === key);
    if (!item) throw notFound();
    if (!item.skippable) throw validation('key', 'not_skippable', 'This item always applies.');
    const reason = input.reason?.trim() || null;
    if (reason && reason.length > 300) throw validation('reason', 'too_long', 'At most 300 characters');
    const current = notApplicableOf(employee.onboardingNotApplicable);
    const before = current[key] ?? null;
    const skips = Object.fromEntries(Object.entries(current).filter(([entry]) => entry !== key));
    if (reason) skips[key] = reason;
    await tx.employee.update({
      where: { id: employeeId },
      data: { onboardingNotApplicable: skips, version: { increment: 1 }, updatedById: ctx.principal.userId },
    });
    await writeAudit(tx, actorOf(ctx, home.unitId), {
      unitId: home.unitId,
      module: 'hr',
      entityType: 'Employee',
      entityId: employeeId,
      action: 'UPDATE',
      changes: [{ field: 'onboardingNotApplicable', old: before ? { [key]: before } : null, new: reason ? { [key]: reason } : null }],
    });
  });
  return onboardingOf(ctx, employeeId);
}

/** ON-2: "Finish onboarding", only when every item is done or does not apply. */
export async function finishOnboarding(ctx: AuthContext, employeeId: string, input: { version: number }): Promise<EmployeeDetail> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  return withScope(scopeOf(ctx), async (tx) => {
    const { employee, home } = await forChange(tx, ctx, employeeId, CREATE, input.version);
    if (employee.onboardedAt || (employee.lifecycleStatus !== 'ONBOARDING' && employee.lifecycleStatus !== 'EXIT_SCHEDULED')) {
      throw invalidState('Onboarding is finished.');
    }
    const items = withSkips(await checklistOf(tx, employeeId, home.unitId, ctx.now), notApplicableOf(employee.onboardingNotApplicable));
    const missing = open(items);
    if (missing.length > 0) {
      throw new AppError(
        'CHECKLIST_INCOMPLETE',
        422,
        'Onboarding can be finished once every item is done or does not apply.',
        missing.map((item) => ({ field: item.key, code: 'missing', message: 'Not done' })),
      );
    }
    const status = employee.lifecycleStatus === 'EXIT_SCHEDULED' ? 'EXIT_SCHEDULED' : 'ACTIVE';
    await tx.employee.update({
      where: { id: employeeId },
      data: {
        lifecycleStatus: status,
        onboardedAt: ctx.now,
        onboardedById: ctx.principal.userId,
        version: { increment: 1 },
        updatedById: ctx.principal.userId,
      },
    });
    await writeAudit(tx, actorOf(ctx, home.unitId), {
      unitId: home.unitId,
      module: 'hr',
      entityType: 'Employee',
      entityId: employeeId,
      action: 'STATUS_CHANGE',
      changes: [{ field: 'status', old: employee.lifecycleStatus, new: status }],
    });
    return detailOf(tx, ctx, await loadVisible(tx, ctx, employeeId));
  });
}

// ── Offboarding ──────────────────────────────────────────────────────────────

export interface OffboardingCheck {
  key: 'acknowledgments' | 'tasks' | 'roles' | 'representations' | 'shifts' | 'leave' | 'day-account' | 'time-items';
  /** How many are open; null for a check of a later step. */
  count: number | null;
  /** The build step that brings the check (OF-1: shown, never blocking). */
  laterStep: number | null;
}

export interface Offboarding {
  employeeId: string;
  status: EmployeeDetail['status'];
  exitDate: string | null;
  /** The day the job deactivates the person (OF-3). */
  deactivationOn: string | null;
  deactivatedAt: string | null;
  alertDaysBefore: number[];
  checks: OffboardingCheck[];
  userId: string | null;
  version: number;
  /** F-22: the reader does not see the person's home hotel; offboarding is kept there. */
  managedElsewhere: boolean;
  may: { deactivateNow: boolean; reactivate: boolean };
}

const addDays = (day: string, days: number) => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

async function checksOf(
  tx: Tx,
  userId: string | null,
  unitId: string,
  now: Date,
  person: { employeeId: string; exitDate: string | null },
): Promise<OffboardingCheck[]> {
  const counts = userId
    ? {
        acknowledgments: await tx.acknowledgment.count({ where: { userId, unitId, status: 'PENDING' } }),
        tasks: await tx.task.count({ where: { assigneeUserId: userId, unitId, status: { in: ['OPEN', 'IN_PROGRESS', 'FOR_REVIEW'] } } }),
        // F-35: roles and rights given by hand, running or planned.
        roles:
          (await tx.roleAssignment.count({ where: { userId, endedAt: null, OR: [{ validTo: null }, { validTo: { gt: now } }] } })) +
          (await tx.permissionOverride.count({
            where: { userId, effect: 'GRANT', revokedAt: null, OR: [{ validTo: null }, { validTo: { gt: now } }] },
          })),
        representations: await tx.representation.count({ where: { substituteUserId: userId, status: { in: ['SCHEDULED', 'ACTIVE'] } } }),
      }
    : { acknowledgments: 0, tasks: 0, roles: 0, representations: 0 };
  return [
    { key: 'acknowledgments', count: counts.acknowledgments, laterStep: null },
    { key: 'tasks', count: counts.tasks, laterStep: null },
    { key: 'roles', count: counts.roles, laterStep: null },
    { key: 'representations', count: counts.representations, laterStep: null },
    // Review 08, F-01: shifts after the exit day, in every hotel (draft, or published and not yet published as removed).
    { key: 'shifts', count: await futureShiftCount(tx, person.employeeId, person.exitDate, now), laterStep: null },
    { key: 'leave', count: null, laterStep: 7 },
    { key: 'day-account', count: null, laterStep: 6 },
    { key: 'time-items', count: null, laterStep: 6 },
  ];
}

/** ADM-23: the exit, the day of deactivation and the open checks (OF-1). */
export async function offboardingOf(ctx: AuthContext, employeeId: string): Promise<Offboarding> {
  if (!isUuid(employeeId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const employee = await loadVisible(tx, ctx, employeeId);
    // F-22: offboarding belongs to the home hotel; a reader who does not see it gets the tab without actions.
    const home = employee.assignments.find((row) => row.isHome) ?? null;
    const user = await tx.user.findFirst({ where: { employeeId }, select: { id: true } });
    const delay = await getSetting(tx, HR_SETTINGS.deactivationDelayDays);
    const exitDate = employee.exitDate ? dayOf(employee.exitDate) : null;
    if (!home)
      return {
        employeeId,
        status: employee.lifecycleStatus,
        exitDate,
        deactivationOn: exitDate ? addDays(exitDate, delay) : null,
        deactivatedAt: employee.deactivatedAt?.toISOString() ?? null,
        alertDaysBefore: [],
        checks: [],
        userId: user?.id ?? null,
        version: employee.version,
        managedElsewhere: true,
        may: { deactivateNow: false, reactivate: false },
      };
    const record = { subjectEmployeeId: employeeId };
    const offboard = !ctx.viewAs && (await can(tx, ctx, OFFBOARD, { unitId: home.unitId, access: 'write', record }));
    const manageUsers = await can(tx, ctx, USERS_MANAGE, { unitId: home.unitId, access: 'write' });
    return {
      employeeId,
      status: employee.lifecycleStatus,
      exitDate,
      deactivationOn: exitDate ? addDays(exitDate, delay) : null,
      deactivatedAt: employee.deactivatedAt?.toISOString() ?? null,
      alertDaysBefore: await getSetting(tx, HR_SETTINGS.alertDaysBefore),
      checks: await checksOf(tx, user?.id ?? null, home.unitId, ctx.now, { employeeId, exitDate }),
      userId: user?.id ?? null,
      version: employee.version,
      managedElsewhere: false,
      may: {
        deactivateNow: offboard && manageUsers && employee.lifecycleStatus !== 'DEACTIVATED' && user?.id !== ctx.principal.userId,
        reactivate: offboard && manageUsers && employee.lifecycleStatus === 'DEACTIVATED',
      },
    };
  });
}

/**
 * OF-3, OF-4: deactivates a person: the account (sessions end, open links stop), its role assignments, its
 * fixed substitute entries and representations; the status "deactivated". Nothing is deleted.
 * Lock order: the employee, then the person (`endSessionsOf`).
 */
async function deactivate(
  tx: Tx,
  employeeId: string,
  by: { userId: string; actor: Parameters<typeof writeAudit>[1] },
  now: Date,
  note: string | null,
  due?: { delayDays: number },
) {
  await lockEmployee(tx, employeeId);
  const employee = await tx.employee.findUniqueOrThrow({
    where: { id: employeeId },
    select: {
      exitDate: true,
      lifecycleStatus: true,
      user: { select: { id: true, status: true } },
      assignments: { where: { isHome: true }, select: { unitId: true }, take: 1 },
    },
  });
  if (employee.lifecycleStatus === 'DEACTIVATED') return false;
  // F-21: the job reads its list first; under the lock it looks again. An exit cancelled or moved meanwhile is left.
  if (
    due &&
    (employee.lifecycleStatus !== 'EXIT_SCHEDULED' ||
      !employee.exitDate ||
      addDays(dayOf(employee.exitDate), due.delayDays) > berlinDate(now))
  )
    return false;
  // Review 10 F-04 (fix plan, part 3): the job waits while a published shift of the person runs, in any hotel, so a
  // shift past the exit day is worked to its end and clocked out at reception.
  // Review 11 F-34 (R-8): and until the end of the last shift planned on the exit day.
  const exitDay = employee.exitDate ? dayOf(employee.exitDate) : undefined;
  if (due && (await acrossHotels(tx, () => shiftRunningFor(tx, employeeId, now, exitDay)))) return false;
  const unitId = employee.assignments[0]?.unitId ?? null;
  const user = employee.user;
  let sessionsClosed = 0;
  // Review 08, F-07 (decision 6): what follows reads and ends the person's assignments, heads, roles and
  // representations in every hotel, not only those of the actor's scope (`acrossHotels`, for this one person).
  await acrossHotels(tx, async () => {
    // F-12: a deactivated person heads no department any more. Review 07, F-16: the head rows first, before the
    // roles, in the order of switching a department off (the head row, then the person and the roles its profiles
    // are): the two met in a deadlock when the heads ended last.
    await lockHeadRows(tx, employeeId, berlinDate(now));
    // Review 08, F-21 (decision 10): then the person (and the people of their representations), before any role or
    // right is written: every change of a role writes the account row through the rights-version trigger, so a writer
    // that changed a role first met the rights page in the opposite order. Review 09, F-09 (decision 7): before the
    // heads end, too: ending one writes the account row (its rights version), which took the person's lock before
    // the people of their representations, out of the lowest-first order.
    if (user) await lockPersonAndSubstitutes(tx, user.id);
    await endHeads(tx, { employeeId }, berlinDate(now), by.actor, 'deactivated', now);
    // Review 08, F-01 (decision 2): the draft shifts go, in every hotel (plan decision 3): from today for
    // "deactivate now", after the exit day for the job (anything left since the exit was set).
    await releaseShiftsOf(tx, employeeId, {
      from: due && employee.exitDate ? dayOf(new Date(employee.exitDate.getTime() + 86_400_000)) : berlinDate(now),
      reason: 'deactivated',
      actor: by.actor,
      now,
    });
    // Review 10 F-04: an open session ends now, in every hotel, through the time clock's one writer (marked, so part 3
    // offers a correction), with its pause and status.
    sessionsClosed = await closeSessionsOfLeaver(tx, employeeId, now);
    // Review 05, F-07 (decision 7): the person leaves the hotels of their assignments. Roles there end;
    // roles elsewhere (another hotel without an assignment, a group of hotels, the group) stay, and the
    // account is deactivated only when nothing remains.
    // Review 07, F-02 (decision 2): "deactivate now" counts from today, never from a later exit date; the job
    // from the exit day. A hotel whose assignment runs on that day is left with everything held there. A
    // hotel whose assignments all ended before it is left too, but a role or right given there after the
    // last of them ended stays: it was given again on purpose. Roles and rights with a planned end count.
    const leftOn = due && employee.exitDate ? employee.exitDate : new Date(`${berlinDate(now)}T00:00:00Z`);
    const lastEnd = new Map<string, Date | null>();
    for (const row of await tx.employeeUnit.findMany({ where: { employeeId }, select: { unitId: true, effectiveTo: true } })) {
      const before = lastEnd.get(row.unitId);
      if (row.effectiveTo === null || row.effectiveTo >= leftOn || before === null) lastEnd.set(row.unitId, null);
      else if (!before || row.effectiveTo > before) lastEnd.set(row.unitId, row.effectiveTo);
    }
    // Per hotel: everything held there, or only what was given before its last assignment ended (the end day
    // is the first day without it).
    const leftWhere = [...lastEnd].map(([unitId, end]) => ({ scopeUnitId: unitId, ...(end ? { createdAt: { lt: end } } : {}) }));
    if (user && leftWhere.length > 0) {
      await tx.roleAssignment.updateMany({
        where: { userId: user.id, scopeType: 'UNIT', AND: [openAssignment(now), { OR: leftWhere }] },
        data: { endedAt: now },
      });
      // Review 06, F-02 (decision 3): rights given by hand in those hotels end with the roles there; a deny
      // stays (it gives nothing), and so do rights elsewhere.
      await tx.permissionOverride.updateMany({
        where: { userId: user.id, scopeType: 'UNIT', AND: [openGrant(now), { OR: leftWhere }] },
        data: { revokedAt: now, revokedById: by.userId === SYSTEM_USER_ID ? null : by.userId, revokeReason: 'OFFBOARDING' },
      });
    }
    if (user) {
      const remaining = await tx.roleAssignment.count({ where: { userId: user.id, ...openAssignment(now) } });
      if (remaining === 0 && user.status !== 'DEACTIVATED') {
        await tx.user.update({
          where: { id: user.id },
          data: {
            status: 'DEACTIVATED',
            deactivatedAt: now,
            deactivatedById: by.userId === SYSTEM_USER_ID ? null : by.userId,
            deactivationReason: 'OFFBOARDING',
            rightsVersion: { increment: 1 },
            version: { increment: 1 },
          },
        });
        await tx.accountToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: now } });
        await endSessionsOf(tx, user.id, 'ACCOUNT_DEACTIVATED', { endedById: by.userId === SYSTEM_USER_ID ? null : by.userId, now });
      } else {
        await tx.user.update({ where: { id: user.id }, data: { rightsVersion: { increment: 1 } } });
      }
      // Decision 5e (F-10): representations and fixed-substitute entries end through the one way they end.
      await endRepresentationsWhereGone(tx, user.id, now, by.actor);
    }
  });
  // Build step 6, T-4: the clock-in PIN ends with the deactivation (after the person's lock, the order of `assignPin`).
  // Until then it works on the exit day and for a last clock-out (whoWorks, review 09 section 12).
  const pinRevoked = await revokePinOf(tx, employeeId, by.userId === SYSTEM_USER_ID ? null : by.userId, now);
  await tx.employee.update({
    where: { id: employeeId },
    data: { lifecycleStatus: 'DEACTIVATED', deactivatedAt: now, deactivationNote: note, version: { increment: 1 } },
  });
  await writeAudit(tx, by.actor, {
    unitId,
    module: 'hr',
    entityType: 'Employee',
    entityId: employeeId,
    action: 'STATUS_CHANGE',
    changes: [
      { field: 'status', old: employee.lifecycleStatus, new: 'DEACTIVATED' },
      ...(pinRevoked ? [{ field: 'kioskPin', old: 'assigned', new: null }] : []),
      ...(sessionsClosed > 0 ? [{ field: 'openTimeSessions', old: sessionsClosed, new: 0 }] : []),
    ],
    reason: note ?? undefined,
  });
  return true;
}

/** OF-4: the Super Admin deactivates at once, with a reason (who manages offboarding and accounts in the home hotel). */
export async function deactivateNow(
  ctx: AuthContext,
  employeeId: string,
  input: { version: number; reason: string },
): Promise<EmployeeDetail> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  const reason = input.reason.trim();
  if (!reason) throw validation('reason', 'required', 'A reason');
  if (reason.length > 500) throw validation('reason', 'too_long', 'At most 500 characters');
  return withScope(scopeOf(ctx), async (tx) => {
    const { employee, home } = await forChange(tx, ctx, employeeId, OFFBOARD, input.version);
    await authorize(tx, ctx, USERS_MANAGE, { unitId: home.unitId, access: 'write' });
    if (employee.lifecycleStatus === 'DEACTIVATED') throw invalidState('This employee is deactivated.');
    const linked = await tx.user.findFirst({ where: { employeeId }, select: { id: true } });
    // Review 08, F-07 (decision 6): the exit date's area check (`AGENT.md` X-21): a person who holds a role or right
    // beyond where the actor manages offboarding is deactivated only by who manages that account on the Users page.
    if (linked && (await holdsBeyond(tx, ctx, OFFBOARD, linked.id))) await assertUserVisible(tx, ctx, USERS_MANAGE, linked.id, 'write');
    if (linked?.id === ctx.principal.userId) throw invalidState('You cannot deactivate yourself.');
    await deactivate(tx, employeeId, { userId: ctx.principal.userId, actor: actorOf(ctx, home.unitId) }, ctx.now, reason);
    return detailOf(tx, ctx, await loadVisible(tx, ctx, employeeId));
  }).catch((error: unknown) => {
    // F-35: the database keeps the last Super Admin; the answer says so plainly, as the Users page does.
    if (raisedByDatabase(error, 'LAST_SUPER_ADMIN'))
      throw new AppError('LAST_SUPER_ADMIN', 409, 'The last Super Admin cannot be deactivated.');
    throw error;
  });
}

/**
 * Review 05 fixes, decision 7: a deactivated employee comes back (the Super Admin: offboarding and account
 * rights in the home hotel), with a reason. The record is active again (or in onboarding, when it was never
 * finished) without an exit date; the account is reactivated on the Users page, as before.
 */
export async function reactivateEmployee(
  ctx: AuthContext,
  employeeId: string,
  input: { version: number; reason: string },
): Promise<EmployeeDetail> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  const reason = input.reason.trim();
  if (!reason) throw validation('reason', 'required', 'A reason');
  if (reason.length > 500) throw validation('reason', 'too_long', 'At most 500 characters');
  return withScope(scopeOf(ctx), async (tx) => {
    const { employee, home } = await forChange(tx, ctx, employeeId, OFFBOARD, input.version);
    await authorize(tx, ctx, USERS_MANAGE, { unitId: home.unitId, access: 'write' });
    if (employee.lifecycleStatus !== 'DEACTIVATED') throw invalidState('This employee is not deactivated.');
    const status = employee.onboardedAt ? 'ACTIVE' : 'ONBOARDING';
    await tx.employee.update({
      where: { id: employeeId },
      data: {
        lifecycleStatus: status,
        exitDate: null,
        reactivatedAt: ctx.now,
        reactivatedById: ctx.principal.userId,
        version: { increment: 1 },
        updatedById: ctx.principal.userId,
      },
    });
    await writeAudit(tx, actorOf(ctx, home.unitId), {
      unitId: home.unitId,
      module: 'hr',
      entityType: 'Employee',
      entityId: employeeId,
      action: 'STATUS_CHANGE',
      changes: [
        { field: 'status', old: 'DEACTIVATED', new: status },
        { field: 'exitDate', old: employee.exitDate ? dayOf(employee.exitDate) : null, new: null },
      ],
      reason,
    });
    return detailOf(tx, ctx, await loadVisible(tx, ctx, employeeId));
  });
}

// ── The hourly job `hr.tick` (part 3a: onboarding and offboarding) ──────────

export interface LifecycleTick {
  salaryMissing: number;
  alerts: number;
  deactivated: number;
  /** F-21: people the job could not handle; each is kept as an error and the others go on. */
  lifecycleFailed: number;
}

/**
 * ON-3, OF-2, OF-3, once an hour: tells the Super Admin once when only the salary is missing; tells who
 * manages offboarding the given days before an exit with something still open (once per lead time); and
 * deactivates the people whose exit lies `deactivationDelayDays` back. Running it twice changes nothing.
 */
export async function runLifecycleTick(
  now: Date = new Date(),
  /** Only these people (a test runs the job for its own, not the whole database's: as `fireDueReminders`' `only`). */
  options: { only?: readonly string[] } = {},
): Promise<LifecycleTick> {
  const only = options.only ? { id: { in: [...options.only] } } : {};
  const result: LifecycleTick = { salaryMissing: 0, alerts: 0, deactivated: 0, lifecycleFailed: 0 };
  // F-21: each person in a transaction of their own; one that fails is kept and the others go on.
  const each = async (employeeId: string, step: () => Promise<void>) => {
    try {
      await step();
    } catch (error) {
      result.lifecycleFailed += 1;
      logger.error({ employeeId, err: error }, 'hr.tick: a person failed');
      await captureError({ source: 'JOB', route: 'hr.tick', error, unitId: null });
    }
  };
  const today = berlinDate(now);
  // ON-3: who is onboarding and has only the salary missing.
  const onboarding = await withScope(systemScope('hr: tick, onboarding'), (tx) =>
    tx.employee.findMany({
      where: { lifecycleStatus: { in: ['ONBOARDING', 'EXIT_SCHEDULED'] }, onboardedAt: null, ...only },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        onboardingNotApplicable: true,
        assignments: { where: { isHome: true }, select: { unitId: true }, take: 1 },
      },
    }),
  );
  for (const person of onboarding) {
    const unitId = person.assignments[0]?.unitId;
    if (!unitId) continue;
    await each(person.id, () =>
      withScope(systemScope('hr: tick, onboarding'), async (tx) => {
        const items = withSkips(await checklistOf(tx, person.id, unitId, now), notApplicableOf(person.onboardingNotApplicable));
        const missing = open(items);
        if (missing.length !== 1 || missing[0]?.key !== 'salary') return;
        const told = await notifyOnce(tx, {
          event: 'hr.onboarding.salary-missing',
          recordType: 'Employee',
          recordId: person.id,
          unitId,
          recipients: { holders: { right: SALARY_EDIT, unitId } },
          actorUserId: null,
          params: { name: `${person.firstName} ${person.lastName}` },
          dedupeKey: `hr.onboarding.salary-missing:${person.id}`,
        });
        if (told) result.salaryMissing += 1;
      }),
    );
  }

  // OF-2 and OF-3: who has an exit date.
  const leaving = await withScope(systemScope('hr: tick, offboarding'), async (tx) => ({
    delay: await getSetting(tx, HR_SETTINGS.deactivationDelayDays),
    alertDays: await getSetting(tx, HR_SETTINGS.alertDaysBefore),
    people: await tx.employee.findMany({
      where: { lifecycleStatus: 'EXIT_SCHEDULED', exitDate: { not: null }, ...only },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        exitDate: true,
        user: { select: { id: true } },
        assignments: { where: { isHome: true }, select: { unitId: true }, take: 1 },
      },
    }),
  }));
  for (const person of leaving.people) {
    const exit = dayOf(person.exitDate as Date);
    const unitId = person.assignments[0]?.unitId;
    if (addDays(exit, leaving.delay) <= today) {
      await each(person.id, async () => {
        const done = await withScope(systemScope('hr: tick, deactivation'), (tx) =>
          deactivate(tx, person.id, { userId: SYSTEM_USER_ID, actor: SYSTEM_ACTOR }, now, null, { delayDays: leaving.delay }),
        );
        if (done) result.deactivated += 1;
      });
      continue;
    }
    if (!unitId) continue;
    for (const days of leaving.alertDays) {
      // The alert of a lead time is due from that day on until the exit, once (a worker that was down catches up).
      if (addDays(exit, -days) > today || exit < today) continue;
      await each(person.id, () =>
        withScope(systemScope('hr: tick, offboarding alert'), async (tx) => {
          const checks = await checksOf(tx, person.user?.id ?? null, unitId, now, { employeeId: person.id, exitDate: exit });
          // F-35: roles and rights end by themselves at the deactivation; they are listed, not "open".
          const openCount = checks.filter((check) => check.key !== 'roles').reduce((sum, check) => sum + (check.count ?? 0), 0);
          if (openCount === 0) return;
          const told = await notifyOnce(tx, {
            event: 'hr.offboarding.alert',
            recordType: 'Employee',
            recordId: person.id,
            unitId,
            recipients: { holders: { right: OFFBOARD, unitId } },
            actorUserId: null,
            params: { name: `${person.firstName} ${person.lastName}`, date: exit, count: openCount },
            dedupeKey: `hr.offboarding.alert:${person.id}:${exit}:${days}`,
          });
          if (told) result.alerts += 1;
        }),
      );
    }
  }
  return result;
}
