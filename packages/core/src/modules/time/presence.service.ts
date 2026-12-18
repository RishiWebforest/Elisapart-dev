// Build step 6, part 2 (docs/plans/time-clock-part2.md, rules T-13, T-14, T-33): a live status beside the clocking.
// "Außer Haus" (a note, the expected return, who may see them) or a temporary status (a label of the list
// `presence-status`, maybe an end). Only while in service (decision 5); a new one ends the one before; work end ends
// it (clock.service); a temporary status ends at its end time (the minute job writes it, T-32).
// Lock order: the person (`lockEmployee`), then the session's record rows (read), then the master list (shared, the
// label), then the person's status rows: the order of `clock`, which ends a status at work end.
import { withScope, type Tx } from '../../db/scope';
import { AppError } from '../../platform/errors';
import { isUuid } from '../../platform/lists';
import { assertValueUsable } from '../../platform/masterdata/masterdata.service';
import { authorize } from '../../platform/rights/engine/authorize';
import { scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { sameIdAgain } from '../../platform/same-id';
import { lockEmployee } from '../hr/shared';
import { assertKioskPress, openSession, type KioskContext } from './clock.service';
import { endOpenStatus, stillOpen, type StatusRow } from './presence-store';
import { personOfTicket } from './secrets';
import { assertStillEmployed } from './shared';

const OWN = 'time.status_set_own';
const MANUAL = 'time.status_set_manual';
export const NOTE_MAX = 200;
export const STATUS_KINDS = ['OUT_OF_HOUSE', 'TEMPORARY'] as const;
export type StatusKind = (typeof STATUS_KINDS)[number];
export const VISIBILITIES = ['ALL_EMPLOYEES', 'LEADERSHIP_ONLY'] as const;
export type Visibility = (typeof VISIBILITIES)[number];

export interface StatusInput {
  unitId: string;
  kind: StatusKind;
  /** Temporary: a value of the list `presence-status` usable in the hotel. */
  labelValueId?: string | null;
  /** Out of house: up to 200 characters. */
  note?: string | null;
  /** Out of house: later than now. */
  expectedReturnAt?: Date | null;
  /** Out of house: who may see the note and the return; "leadership only" when not given (decision 6). */
  visibility?: Visibility | null;
  /** Temporary: later than now; none: until ended. */
  endsAt?: Date | null;
}

export interface StatusView {
  id: string;
  unitId: string;
  employeeId: string;
  kind: StatusKind;
  labelValueId: string | null;
  label: string | null;
  note: string | null;
  expectedReturnAt: Date | null;
  visibility: Visibility | null;
  startsAt: Date;
  endsAt: Date | null;
  setVia: 'EMPLOYEE' | 'ADMIN' | 'KIOSK';
  endedAt: Date | null;
  endReason: 'ENDED' | 'REPLACED' | 'WORK_END' | 'RAN_OUT' | null;
  version: number;
}

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const validation = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const notInService = () => new AppError('NOT_IN_SERVICE', 409, 'A status is set only while in service.');
const noEmployee = () => new AppError('PERMISSION_DENIED', 403, 'Only a person with an employee record sets a status.');

const viewOf = (row: StatusRow): StatusView => ({
  id: row.id,
  unitId: row.unitId,
  employeeId: row.employeeId,
  kind: row.kind,
  labelValueId: row.labelValueId,
  label: row.label,
  note: row.note,
  expectedReturnAt: row.expectedReturnAt,
  visibility: row.visibility,
  startsAt: row.startsAt,
  endsAt: row.endsAt,
  setVia: row.setVia,
  endedAt: row.endedAt,
  endReason: row.endReason,
  version: row.version,
});

interface Checked {
  kind: StatusKind;
  labelValueId: string | null;
  note: string | null;
  expectedReturnAt: Date | null;
  visibility: Visibility | null;
  endsAt: Date | null;
}

/** The input's fields for its kind; a field of the other kind is refused, not dropped. */
function checkInput(input: StatusInput, now: Date): Checked {
  if (!isUuid(input.unitId)) throw notFound();
  if (!STATUS_KINDS.includes(input.kind)) throw validation('kind', 'unknown', 'Not a kind of status');
  if (input.kind === 'OUT_OF_HOUSE') {
    if (input.labelValueId != null) throw validation('labelValueId', 'not_used', 'Out of house has no label');
    if (input.endsAt != null) throw validation('endsAt', 'not_used', 'Out of house has a return, not an end');
    const note = input.note?.trim() ? input.note.trim() : null;
    if (note !== null && note.length > NOTE_MAX) throw validation('note', 'length', `At most ${NOTE_MAX} characters`);
    if (input.expectedReturnAt != null && input.expectedReturnAt.getTime() <= now.getTime())
      throw validation('expectedReturnAt', 'after_now', 'The return lies after now');
    if (input.visibility != null && !VISIBILITIES.includes(input.visibility)) throw validation('visibility', 'unknown', 'Not a visibility');
    return {
      kind: 'OUT_OF_HOUSE',
      labelValueId: null,
      note,
      expectedReturnAt: input.expectedReturnAt ?? null,
      visibility: input.visibility ?? 'LEADERSHIP_ONLY',
      endsAt: null,
    };
  }
  if (input.note?.trim()) throw validation('note', 'not_used', 'A temporary status has no note');
  if (input.expectedReturnAt != null) throw validation('expectedReturnAt', 'not_used', 'A temporary status has an end, not a return');
  if (input.visibility != null) throw validation('visibility', 'not_used', 'A temporary status shows to all');
  if (!input.labelValueId) throw validation('labelValueId', 'required', 'Choose a status');
  if (input.endsAt != null && input.endsAt.getTime() <= now.getTime()) throw validation('endsAt', 'after_now', 'The end lies after now');
  return {
    kind: 'TEMPORARY',
    labelValueId: input.labelValueId,
    note: null,
    expectedReturnAt: null,
    visibility: null,
    endsAt: input.endsAt ?? null,
  };
}

interface Setter {
  setById: string | null;
  setVia: 'EMPLOYEE' | 'ADMIN' | 'KIOSK';
  kioskDeviceId: string | null;
}

/**
 * The one writer of a status (X-21): the person, an admin and the reception phone come here. The caller holds the
 * person's lock and has checked the right. The same id again answers the entry (X-19); another person's id: not found.
 */
async function writeStatus(tx: Tx, id: string, employeeId: string, unitId: string, input: Checked, setter: Setter, now: Date) {
  const done = await tx.presenceStatusEntry.findUnique({ where: { id } });
  if (done) {
    if (done.employeeId !== employeeId || done.unitId !== unitId) throw notFound();
    return viewOf(done);
  }
  const session = await openSession(tx, unitId, employeeId);
  if (!session) throw notInService();
  const label = input.labelValueId ? await assertValueUsable(tx, 'presence-status', unitId, input.labelValueId, 'labelValueId') : null;
  await endOpenStatus(tx, unitId, employeeId, now, 'REPLACED', setter.setById);
  const row = await tx.presenceStatusEntry.create({
    data: {
      id,
      unitId,
      employeeId,
      kind: input.kind,
      labelValueId: input.labelValueId,
      label,
      note: input.note,
      expectedReturnAt: input.expectedReturnAt,
      visibility: input.visibility,
      startsAt: now,
      endsAt: input.endsAt,
      setById: setter.setById,
      setVia: setter.setVia,
      kioskDeviceId: setter.kioskDeviceId,
      timeRecordKey: session.recordKey,
    },
  });
  return viewOf(row);
}

/** Ends one entry if it is still open (`ENDED`); one that ran out is written as run out. Ended already: as it is. */
async function endEntry(tx: Tx, row: StatusRow, endedById: string, now: Date): Promise<StatusView> {
  if (row.endedAt === null) await endOpenStatus(tx, row.unitId, row.employeeId, now, 'ENDED', endedById);
  return viewOf(await tx.presenceStatusEntry.findUniqueOrThrow({ where: { id: row.id } }));
}

/** The entry for a change, under the person's lock: found again after the lock. */
async function lockedEntry(tx: Tx, id: string): Promise<StatusRow> {
  const first = await tx.presenceStatusEntry.findUnique({ where: { id }, select: { employeeId: true } });
  if (!first) throw notFound();
  await lockEmployee(tx, first.employeeId);
  const row = await tx.presenceStatusEntry.findUnique({ where: { id } });
  if (!row) throw notFound();
  return row;
}

/** T-13: the person sets their own status in the hotel of their session (`time.status_set_own`). */
export async function setStatus(ctx: AuthContext, id: string, input: StatusInput): Promise<StatusView> {
  if (!isUuid(id)) throw notFound();
  const checked = checkInput(input, ctx.now);
  const employeeId = ctx.principal.employeeId;
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, OWN, {
      unitId: input.unitId,
      access: 'write',
      record: employeeId ? { ownerEmployeeIds: [employeeId], subjectEmployeeId: employeeId } : { ownerEmployeeIds: [] },
    });
    if (!employeeId) throw noEmployee();
    await lockEmployee(tx, employeeId);
    await assertStillEmployed(tx, employeeId);
    return writeStatus(
      tx,
      id,
      employeeId,
      input.unitId,
      checked,
      { setById: ctx.principal.userId, setVia: 'EMPLOYEE', kioskDeviceId: null },
      ctx.now,
    );
  }).catch((error: unknown) => sameIdAgain(error, () => statusAgain(ctx, id, employeeId)));
}

async function statusAgain(ctx: AuthContext, id: string, employeeId: string | null | undefined): Promise<StatusView | null> {
  const row = await withScope(scopeOf(ctx), (tx) => tx.presenceStatusEntry.findUnique({ where: { id } }));
  return row && (employeeId === undefined || row.employeeId === employeeId) ? viewOf(row) : null;
}

/** T-13: the person ends their own status (`ENDED`). The same end twice answers the entry as it is. */
export async function endStatus(ctx: AuthContext, id: string): Promise<StatusView> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await lockedEntry(tx, id);
    if (row.employeeId !== ctx.principal.employeeId) throw notFound();
    await authorize(tx, ctx, OWN, {
      unitId: row.unitId,
      access: 'write',
      record: { ownerEmployeeIds: [row.employeeId], subjectEmployeeId: row.employeeId },
    });
    return endEntry(tx, row, ctx.principal.userId, ctx.now);
  });
}

export interface StatusForInput extends StatusInput {
  employeeId: string;
}

/** T-14 (decision 7): who holds `time.status_set_manual` in the hotel sets a status for someone in service there. */
export async function setStatusFor(ctx: AuthContext, id: string, input: StatusForInput): Promise<StatusView> {
  if (!isUuid(id) || !isUuid(input.employeeId)) throw notFound();
  const checked = checkInput(input, ctx.now);
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, MANUAL, { unitId: input.unitId, access: 'write', record: { subjectEmployeeId: input.employeeId } });
    if (!(await tx.employee.findUnique({ where: { id: input.employeeId }, select: { id: true } }))) throw notFound();
    await lockEmployee(tx, input.employeeId);
    // Review 10 F-04: nobody sets a status for a person who was deactivated.
    await assertStillEmployed(tx, input.employeeId);
    return writeStatus(
      tx,
      id,
      input.employeeId,
      input.unitId,
      checked,
      { setById: ctx.principal.userId, setVia: 'ADMIN', kioskDeviceId: null },
      ctx.now,
    );
  }).catch((error: unknown) => sameIdAgain(error, () => statusAgain(ctx, id, input.employeeId)));
}

/** T-14: who holds `time.status_set_manual` in the entry's hotel ends it. */
export async function endStatusFor(ctx: AuthContext, id: string): Promise<StatusView> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await lockedEntry(tx, id);
    await authorize(tx, ctx, MANUAL, { unitId: row.unitId, access: 'write', record: { subjectEmployeeId: row.employeeId } });
    return endEntry(tx, row, ctx.principal.userId, ctx.now);
  });
}

export interface KioskStatusInput {
  ticket: string;
  kind: StatusKind;
  labelValueId?: string | null;
  /** Out of house: back in this many minutes; none: open. */
  returnInMinutes?: number | null;
  visibility?: Visibility | null;
  /** Temporary: ends in this many minutes; none: until ended. */
  endsInMinutes?: number | null;
}

const MAX_MINUTES = 24 * 60;
const inMinutes = (now: Date, minutes: number | null | undefined, field: string) => {
  if (minutes == null) return null;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) throw validation(field, 'range', 'Between 1 minute and 24 hours');
  return new Date(now.getTime() + minutes * 60_000);
};

/**
 * T-33 (decision 4): "Status setzen" on the reception phone after the PIN, with quick choices and no note. The ticket
 * names the person, as for a press; the phone's hotel only. The person's account, if any, is named as who set it.
 */
export async function setStatusAtKiosk(k: KioskContext, id: string, input: KioskStatusInput): Promise<StatusView> {
  if (!isUuid(id)) throw notFound();
  const ticket = personOfTicket(input.ticket, k.deviceId, k.now);
  const { employeeId } = ticket;
  // T-13 (review 10 F-08): a field of the other kind is refused, not dropped, as on the own phone.
  if (input.kind === 'TEMPORARY' && input.returnInMinutes != null) throw validation('returnInMinutes', 'not_used', 'Only for out of house');
  if (input.kind === 'OUT_OF_HOUSE' && input.endsInMinutes != null)
    throw validation('endsInMinutes', 'not_used', 'Only for a temporary status');
  const checked = checkInput(
    {
      unitId: k.unitId,
      kind: input.kind,
      labelValueId: input.labelValueId ?? null,
      expectedReturnAt: input.kind === 'OUT_OF_HOUSE' ? inMinutes(k.now, input.returnInMinutes, 'returnIn') : null,
      endsAt: input.kind === 'TEMPORARY' ? inMinutes(k.now, input.endsInMinutes, 'endsIn') : null,
      visibility: input.visibility ?? null,
    },
    k.now,
  );
  const scope = { kind: 'units' as const, unitIds: [k.unitId] };
  return withScope(scope, async (tx) => {
    await lockEmployee(tx, employeeId);
    await assertKioskPress(tx, k, ticket);
    const account = await tx.user.findFirst({ where: { employeeId }, select: { id: true } });
    return writeStatus(
      tx,
      id,
      employeeId,
      k.unitId,
      checked,
      { setById: account?.id ?? null, setVia: 'KIOSK', kioskDeviceId: k.deviceId },
      k.now,
    );
  }).catch((error: unknown) =>
    sameIdAgain(error, async () => {
      const row = await withScope(scope, (tx) => tx.presenceStatusEntry.findUnique({ where: { id } }));
      return row && row.employeeId === employeeId ? viewOf(row) : null;
    }),
  );
}

export interface KioskStatusLabel {
  id: string;
  label: string;
  labelEn: string | null;
}

/**
 * T-33 (slice 2c-1): the temporary statuses KIO-02 offers on the phone of a hotel: the active central values of the
 * list `presence-status` and the hotel's own, in the list's order. The words on a form, as `pickMasterValues` (PK-1);
 * the list is short, so the phone gets it whole when its page loads. A value switched off meanwhile is refused when
 * chosen (`assertValueUsable`).
 */
export async function kioskStatusLabels(unitId: string): Promise<KioskStatusLabel[]> {
  if (!isUuid(unitId)) return [];
  const rows = await withScope({ kind: 'units', unitIds: [unitId] }, (tx) =>
    tx.masterValue.findMany({
      where: { listKey: 'presence-status', active: true, OR: [{ unitId: null }, { unitId }] },
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }, { id: 'asc' }],
      take: 50,
      select: { id: true, label: true, labels: true },
    }),
  );
  return rows.map((row) => {
    const en = (row.labels as { en?: unknown } | null)?.en;
    return { id: row.id, label: row.label, labelEn: typeof en === 'string' && en.trim() ? en : null };
  });
}

/** Whether an entry counts at `at` (open, and not a temporary status past its end). */
export const statusCounts = (row: Pick<StatusRow, 'endedAt' | 'endsAt'>, at: Date) => row.endedAt === null && stillOpen(row, at);
