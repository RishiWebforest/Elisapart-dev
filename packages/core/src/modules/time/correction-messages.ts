// Build step 6, part 3 (docs/plans/time-clock-part3.md), slice 3b-2: what a correction tells and where it waits. T-39:
// an open correction is a request in My Approvals (source `time.correction`, routed by the record's department, never
// to the person it is about), opened, closed and cancelled in the correction's own transaction, after its row (the
// lock order: the person, the record, the correction, the approval). The person's messages: complete an automatic
// request (`time.correction.complete`), the decision (`time.correction.decided`), the management's change
// (`time.record.changed`); each to the person's active account, the fan-out checking they may open it.
import type { CorrectionRequest } from '../../generated/prisma/client';
import type { Tx } from '../../db/scope';
import { openApproval } from '../../platform/approvals/approvals.service';
import { dayOf } from '../../platform/dates';
import { notify } from '../../platform/notifications/notify';
import type { AuthContext } from '../../platform/rights/engine/types';

/** "09.03." as the time messages write a day. */
export const shortDay = (workDate: Date) => dayOf(workDate).split('-').reverse().join('.').slice(0, 6);

/** T-39: the correction waits in My Approvals; `ctx` null: the portal opened it (T-34). */
export async function openCorrectionApproval(tx: Tx, ctx: AuthContext | null, c: CorrectionRequest): Promise<void> {
  const person = await tx.employee.findUnique({ where: { id: c.employeeId }, select: { firstName: true, lastName: true } });
  await openApproval(tx, ctx, {
    source: 'time.correction',
    unitId: c.unitId,
    entityId: c.id,
    summary: `${person ? `${person.firstName} ${person.lastName}` : ''} · ${dayOf(c.workDate).split('-').reverse().join('.')} · ${c.number}`,
    unitDepartmentId: c.unitDepartmentId,
    subjectEmployeeId: c.employeeId,
  });
}

type PersonEvent = 'time.correction.complete' | 'time.correction.decided' | 'time.record.changed';

/** A message to the person a correction or record is about, at their active account (none: nobody is told). */
export async function tellPerson(
  tx: Tx,
  event: PersonEvent,
  about: { employeeId: string; unitId: string; correctionId: string; recordKey: string | null; workDate: Date },
  params: Record<string, string>,
  actorUserId: string | null,
): Promise<void> {
  const account = await tx.user.findFirst({ where: { employeeId: about.employeeId, status: 'ACTIVE' }, select: { id: true } });
  if (!account) return;
  const onRecord = event === 'time.record.changed' && about.recordKey !== null;
  await notify(tx, {
    event,
    recordType: onRecord ? 'TimeRecord' : 'CorrectionRequest',
    recordId: onRecord ? (about.recordKey as string) : about.correctionId,
    unitId: about.unitId,
    recipients: { users: [account.id] },
    actorUserId,
    params: {
      date: shortDay(about.workDate),
      href: onRecord ? `/time/records?month=${dayOf(about.workDate).slice(0, 7)}` : `/time/corrections/${about.correctionId}`,
      ...params,
    },
    dedupeKey: `${event}:${about.correctionId}`,
  });
}
