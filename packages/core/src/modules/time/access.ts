// Build step 6, part 3 (docs/plans/time-clock-part3.md), slice 3b-2: the time module's answers to "may this reader open
// this record, and what is it" (RA-1, `platform/registry/access.ts`), for the History panel, comments and files
// (review 10 section 12, condition 6). Each is the record's own read check: a panel never shows more than its page.
import { withScope } from '../../db/scope';
import { dayOf } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { isUuid } from '../../platform/lists';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { correctionDetail } from './queues.service';

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const day = (d: Date) => dayOf(d).split('-').reverse().join('.');

export interface TimeAccess {
  unitId: string;
  label: string;
  href: string | null;
  manage: boolean;
}

/** A correction: the person it is about, or who may decide it (`correctionDetail`). */
export async function correctionAccess(ctx: AuthContext, id: string): Promise<TimeAccess> {
  const { correction } = await correctionDetail(ctx, id);
  return {
    unitId: correction.unitId,
    label: `${correction.number} · ${correction.name} · ${correction.workDate.split('-').reverse().join('.')}`,
    href: `/time/corrections/${id}`,
    manage: correction.mayDecide,
  };
}

/** A record by its key: the person's own (`time.records_view` OWN), or who sees all the hotel's records. */
export async function timeRecordAccess(ctx: AuthContext, recordKey: string): Promise<TimeAccess> {
  if (!isUuid(recordKey)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const latest = await tx.timeRecord.findFirst({ where: { recordKey }, orderBy: { versionNo: 'desc' } });
    if (!latest) throw notFound();
    const { scopes } = await authorize(tx, ctx, 'time.records_view', {
      unitId: latest.unitId,
      access: 'read',
      detail: true,
      record: { ownerEmployeeIds: [latest.employeeId], subjectEmployeeId: latest.employeeId },
    });
    const person = await tx.employee.findUnique({ where: { id: latest.employeeId }, select: { firstName: true, lastName: true } });
    const month = dayOf(latest.workDate).slice(0, 7);
    return {
      unitId: latest.unitId,
      label: `${person ? `${person.firstName} ${person.lastName}` : ''} · ${day(latest.workDate)}`,
      href: scopes.includes('ALL') ? `/admin/time/records?month=${month}&record=${recordKey}` : `/time/records?month=${month}`,
      manage: false,
    };
  });
}

/** A live status: the person's own, or who holds the details right for the session's department (T-15). */
export async function statusEntryAccess(ctx: AuthContext, id: string): Promise<TimeAccess> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const entry = await tx.presenceStatusEntry.findUnique({ where: { id } });
    if (!entry) throw notFound();
    const record = await tx.timeRecord.findFirst({
      where: { recordKey: entry.timeRecordKey },
      orderBy: { versionNo: 'desc' },
      select: { unitDepartmentId: true },
    });
    const mine = ctx.principal.employeeId === entry.employeeId;
    const sees =
      mine ||
      (await can(tx, ctx, 'time.live_status_details_view', {
        unitId: entry.unitId,
        access: 'read',
        record: { subjectEmployeeId: entry.employeeId, departmentIds: record?.unitDepartmentId ? [record.unitDepartmentId] : [] },
      }));
    if (!sees) throw notFound();
    return {
      unitId: entry.unitId,
      label: `${entry.kind === 'OUT_OF_HOUSE' ? 'Außer Haus' : (entry.label ?? '')} · ${day(entry.startsAt)}`,
      href: mine ? '/time' : '/admin/time/live',
      manage: false,
    };
  });
}

/** A published shift by its key, as last published: who sees the hotel's published roster (R-2). */
export async function shiftAccess(ctx: AuthContext, shiftKey: string): Promise<TimeAccess> {
  if (!isUuid(shiftKey)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const shift = await tx.publishedShift.findFirst({ where: { shiftKey }, orderBy: { plannedStartAt: 'desc' } });
    if (!shift) throw notFound();
    await authorize(tx, ctx, 'roster.view_published', {
      unitId: shift.unitId,
      access: 'read',
      detail: true,
      record: { ownerEmployeeIds: [shift.employeeId], subjectEmployeeId: shift.employeeId },
    });
    return {
      unitId: shift.unitId,
      label: `${day(shift.shiftDate)} · ${shift.startTime}–${shift.endTime}`,
      href: null,
      manage: false,
    };
  });
}

/** Part 4: a hotel's own holiday, for who keeps the hotel's time settings (ADM-18's holidays card). */
export async function holidayAccess(ctx: AuthContext, id: string): Promise<TimeAccess> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const holiday = await tx.publicHoliday.findUnique({ where: { id } });
    if (!holiday) throw notFound();
    await authorize(tx, ctx, 'time.settings_unit', { unitId: holiday.unitId, access: 'read' });
    return {
      unitId: holiday.unitId,
      label: `${holiday.name} · ${day(holiday.holidayDate)}`,
      href: '/admin/time/settings',
      manage: !ctx.viewAs && (await can(tx, ctx, 'time.settings_unit', { unitId: holiday.unitId, access: 'write' })),
    };
  });
}
