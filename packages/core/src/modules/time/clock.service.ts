// Build step 6, part 1 (docs/plans/time-clock.md, rules T-4 to T-11): the reception phone's PIN and buttons.
// Everything here runs in the phone's hotel only (scope: that one hotel, no person): the phone is no one's session.
// "One open session per person" therefore holds per hotel; a person in service in another hotel can start here.
// Lock order: the phone's row (PIN failures), or the person (`lockEmployee`: one open session per person, T-8),
// then the person's record rows. A clock never takes a week or a shift.
import { withScope, type Tx } from '../../db/scope';
import { isUniqueViolation, violatedConstraint } from '../../db/conflicts';
import { berlinDate, dateOnly, dayOf, nextDay } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { newId } from '../../platform/ids';
import { isUuid } from '../../platform/lists';
import { TIME_CLOCK_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { writeSecurityEvent, type ClientInfo } from '../auth/events';
import { lockEmployee } from '../hr/shared';
import { whoWorks } from '../roster/presence';
import { issueTicket, personOfTicket, pinDigest } from './secrets';
import { assertTimeClockOn } from './shared';

/** The phone a request came from, as `kioskRoute()` found it by its key. */
export interface KioskContext {
  deviceId: string;
  unitId: string;
  now: Date;
  client?: ClientInfo;
}

export const CLOCK_ACTIONS = ['WORK_START', 'WORK_END', 'PAUSE_START', 'PAUSE_END'] as const;
export type ClockAction = (typeof CLOCK_ACTIONS)[number];
export type ClockState = 'OFF' | 'IN_SERVICE' | 'PAUSE';

export interface PlannedShift {
  day: string;
  startAt: Date;
  endAt: Date;
  department: string | null;
}

export interface KioskPerson {
  ticket: string;
  ticketUntil: Date;
  name: string;
  department: string | null;
  plannedShift: PlannedShift | null;
  state: ClockState;
  sinceAt: Date | null;
}

export interface ClockResult {
  /** When the button was pressed, by the server's clock (the clock event's moment). */
  at: Date;
  state: ClockState;
  sinceAt: Date | null;
  startAt: Date;
  endAt: Date | null;
  workedMinutes: number | null;
  pauseMinutes: number;
  noShiftPlanned: boolean;
  lateMinutes: number;
  lateBeyondTolerance: boolean;
  /** Work end with a pause still open closed the pause at the same moment (T-11). */
  pauseClosed: boolean;
}

/** A request may arrive a few seconds after the phone went back to its pad (the network): the ticket allows them. */
const TICKET_GRACE_SECONDS = 10;

const kioskScope = (k: KioskContext) => ({ kind: 'units' as const, unitIds: [k.unitId] });

const pinNotRecognised = () => new AppError('PIN_NOT_RECOGNISED', 401, 'This PIN is not recognised.');
const pinLocked = (until: Date) =>
  new AppError('PIN_LOCKED', 429, 'Too many wrong PINs. Please wait a moment.', [
    { field: 'pin', code: 'paused', message: until.toISOString() },
  ]);
const notAssigned = () => new AppError('NOT_ASSIGNED_TO_HOTEL', 403, 'You do not work in this hotel today.');
export const deviceNotRegistered = () => new AppError('DEVICE_NOT_REGISTERED', 401, 'This phone is not a registered reception phone.');
const stateError = (code: string, message: string, since: Date | null) =>
  new AppError(code, 409, message, since ? [{ field: 'since', code: 'since', message: since.toISOString() }] : undefined);
const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');

/** Whole minutes between two instants, counted down: kept to the second, never rounded to a step (T-9). */
const minutesBetween = (from: Date, to: Date) => Math.max(0, Math.floor((to.getTime() - from.getTime()) / 60_000));

/** One version row of a record, with its pauses. */
async function versionRow(tx: Tx, id: string) {
  return tx.timeRecord.findUniqueOrThrow({ where: { id }, include: { pauses: { orderBy: { startAt: 'asc' } } } });
}

type RecordRow = Awaited<ReturnType<typeof versionRow>>;

/** The person's session still open in this hotel: the current version of a record without an end. */
export async function openSession(tx: Tx, unitId: string, employeeId: string): Promise<RecordRow | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT t.id FROM time_records t
    WHERE t.employee_id = ${employeeId}::uuid AND t.unit_id = ${unitId}::uuid AND t.end_at IS NULL
      AND t.version_reason <> 'VOIDED'
      AND NOT EXISTS (SELECT 1 FROM time_records n WHERE n.record_key = t.record_key AND n.version_no > t.version_no)
    ORDER BY t.start_at DESC LIMIT 1`;
  return rows[0] ? versionRow(tx, rows[0].id) : null;
}

const stateOf = (open: RecordRow | null): { state: ClockState; sinceAt: Date | null } => {
  if (!open) return { state: 'OFF', sinceAt: null };
  const pause = open.pauses.find((p) => p.endAt === null);
  return pause ? { state: 'PAUSE', sinceAt: pause.startAt } : { state: 'IN_SERVICE', sinceAt: open.startAt };
};

interface Candidate {
  shiftKey: string;
  day: string;
  startAt: Date;
  endAt: Date;
  unitDepartmentId: string;
}

/** The person's published shifts in this hotel from `from` to `to` (each week's latest publication). */
async function publishedShiftsOf(tx: Tx, unitId: string, employeeId: string, from: string, to: string): Promise<Candidate[]> {
  const rows = await tx.$queryRaw<
    { shift_key: string; shift_date: Date; planned_start_at: Date; planned_end_at: Date; unit_department_id: string }[]
  >`
    SELECT ps.shift_key, ps.shift_date, ps.planned_start_at, ps.planned_end_at, ps.unit_department_id
    FROM published_shifts ps
    JOIN roster_versions rv ON rv.id = ps.roster_version_id
    JOIN roster_weeks rw ON rw.id = rv.roster_week_id AND rw.latest_version_no = rv.version_no
    WHERE ps.unit_id = ${unitId}::uuid AND ps.employee_id = ${employeeId}::uuid
      AND ps.shift_date BETWEEN ${dateOnly(from)} AND ${dateOnly(to)}
    ORDER BY ps.planned_start_at, ps.shift_key`;
  return rows.map((r) => ({
    shiftKey: r.shift_key,
    day: dayOf(r.shift_date),
    startAt: r.planned_start_at,
    endAt: r.planned_end_at,
    unitDepartmentId: r.unit_department_id,
  }));
}

const dayBefore = (day: string) => dayOf(new Date(dateOnly(day).getTime() - 86_400_000));

/**
 * T-9 (decision 5): the published shift a clock-in at `now` belongs to: from `windowMinutes` before its start until
 * its end, the one whose start is nearest. `match` null: no shift planned. `next`: the person's next shift today,
 * for the screen when nothing matches yet.
 */
export async function matchShift(tx: Tx, unitId: string, employeeId: string, now: Date, windowMinutes: number) {
  const today = berlinDate(now);
  const shifts = await publishedShiftsOf(tx, unitId, employeeId, dayBefore(today), nextDay(today));
  const open = shifts.filter((s) => s.startAt.getTime() - windowMinutes * 60_000 <= now.getTime() && now <= s.endAt);
  open.sort((a, b) => Math.abs(a.startAt.getTime() - now.getTime()) - Math.abs(b.startAt.getTime() - now.getTime()));
  const next = shifts.find((s) => s.day === today && s.startAt > now) ?? null;
  return { match: open[0] ?? null, next };
}

async function departmentName(tx: Tx, unitDepartmentId: string | null): Promise<string | null> {
  if (!unitDepartmentId) return null;
  const row = await tx.unitDepartment.findUnique({ where: { id: unitDepartmentId }, select: { department: { select: { name: true } } } });
  return row?.department.name ?? null;
}

/** The person's department in the hotel on a day (their assignment's), for a clock-in without a shift (condition 4). */
async function assignmentDepartment(tx: Tx, unitId: string, employeeId: string, day: string): Promise<string | null> {
  const date = dateOnly(day);
  const row = await tx.employeeUnit.findFirst({
    where: { unitId, employeeId, effectiveFrom: { lte: date }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: date } }] },
    select: { unitDepartmentId: true },
  });
  return row?.unitDepartmentId ?? null;
}

/** Whether the person works in the hotel on the work date: the matched shift's day, else today (condition 2). */
async function worksOn(tx: Tx, unitId: string, employeeId: string, day: string): Promise<boolean> {
  return (await whoWorks(tx, unitId, [employeeId], day, day))(employeeId, day);
}

type IdentifyOutcome = { ok: KioskPerson } | { failed: 'unknown' } | { failed: 'paused'; until: Date } | { refused: true } | { gone: true };

/**
 * T-4, T-5, T-6: a PIN typed on the phone. A wrong PIN counts on the phone; after `auth.kiosk.maxPinFailures` in a row
 * the pad pauses for `auth.kiosk.pinPauseSeconds` (a security event); a right PIN resets the count. The count is
 * written even though the call fails: the transaction returns the outcome and the error is thrown after it. A PIN works
 * only for a person who works in the phone's hotel on the work date, or who is still in service there (the exit day
 * is a working day: the PIN stays valid until the last shift is clocked out; review 09, section 12). A deactivated
 * person's PIN counts as unknown.
 */
export async function identify(k: KioskContext, pin: string): Promise<KioskPerson> {
  const outcome = await withScope(kioskScope(k), async (tx): Promise<IdentifyOutcome> => {
    const [device] = await tx.$queryRaw<
      { status: string; pin_fail_count: number; pin_paused_until: Date | null; idle_return_seconds: number }[]
    >`SELECT status, pin_fail_count, pin_paused_until, idle_return_seconds FROM kiosk_devices WHERE id = ${k.deviceId}::uuid FOR UPDATE`;
    if (!device || device.status !== 'ACTIVE') return { gone: true };
    await assertTimeClockOn(tx, k.unitId);
    if (device.pin_paused_until && device.pin_paused_until > k.now) return { failed: 'paused', until: device.pin_paused_until };
    const at = { unitId: k.unitId, at: k.now };
    const pinLength = await getSetting(tx, TIME_CLOCK_SETTINGS.pinLength, at);
    const found = new RegExp(`^[0-9]{${pinLength}}$`).test(pin)
      ? await tx.kioskPin.findFirst({ where: { pinDigest: pinDigest(pin), revokedAt: null }, select: { employeeId: true } })
      : null;
    const person = found
      ? await tx.employee.findUnique({
          where: { id: found.employeeId },
          select: { id: true, firstName: true, lastName: true, lifecycleStatus: true },
        })
      : null;
    if (!person || person.lifecycleStatus === 'DEACTIVATED') {
      const count = device.pin_fail_count + 1;
      if (count >= (await getSetting(tx, TIME_CLOCK_SETTINGS.maxPinFailures, at))) {
        const until = new Date(k.now.getTime() + (await getSetting(tx, TIME_CLOCK_SETTINGS.pinPauseSeconds, at)) * 1000);
        await tx.$executeRaw`UPDATE kiosk_devices SET pin_fail_count = 0, pin_paused_until = ${until} WHERE id = ${k.deviceId}::uuid`;
        await writeSecurityEvent(tx, {
          type: 'KIOSK_PIN_PAUSED',
          kioskDeviceId: k.deviceId,
          suspicious: true,
          detail: { unitId: k.unitId, failures: count },
          client: k.client,
          at: k.now,
        });
        return { failed: 'paused', until };
      }
      await tx.$executeRaw`UPDATE kiosk_devices SET pin_fail_count = ${count} WHERE id = ${k.deviceId}::uuid`;
      await writeSecurityEvent(tx, {
        type: 'KIOSK_PIN_FAILED',
        kioskDeviceId: k.deviceId,
        detail: { unitId: k.unitId },
        client: k.client,
        at: k.now,
      });
      return { failed: 'unknown' };
    }
    if (device.pin_fail_count > 0) await tx.$executeRaw`UPDATE kiosk_devices SET pin_fail_count = 0 WHERE id = ${k.deviceId}::uuid`;
    const today = berlinDate(k.now);
    const open = await openSession(tx, k.unitId, person.id);
    const { match, next } = await matchShift(
      tx,
      k.unitId,
      person.id,
      k.now,
      await getSetting(tx, TIME_CLOCK_SETTINGS.matchWindowMinutes, at),
    );
    if (!open && !(await worksOn(tx, k.unitId, person.id, match?.day ?? today))) return { refused: true };
    const shown = match ?? next;
    const departmentId = open
      ? open.unitDepartmentId
      : (shown?.unitDepartmentId ?? (await assignmentDepartment(tx, k.unitId, person.id, today)));
    const until = new Date(k.now.getTime() + (device.idle_return_seconds + TICKET_GRACE_SECONDS) * 1000);
    return {
      ok: {
        ticket: issueTicket(k.deviceId, person.id, until),
        ticketUntil: until,
        name: `${person.firstName} ${person.lastName}`,
        department: await departmentName(tx, departmentId),
        plannedShift: shown
          ? { day: shown.day, startAt: shown.startAt, endAt: shown.endAt, department: await departmentName(tx, shown.unitDepartmentId) }
          : null,
        ...stateOf(open),
      },
    };
  });
  if ('ok' in outcome) return outcome.ok;
  if ('gone' in outcome) throw deviceNotRegistered();
  if ('refused' in outcome) throw notAssigned();
  if (outcome.failed === 'paused') throw pinLocked(outcome.until);
  throw pinNotRecognised();
}

function answerOf(at: Date, version: RecordRow, open: RecordRow | null, pauseClosed: boolean): ClockResult {
  return {
    at,
    ...stateOf(open),
    startAt: version.startAt,
    endAt: version.endAt,
    workedMinutes: version.workedMinutes,
    pauseMinutes: version.pauseMinutes,
    noShiftPlanned: version.noShiftPlanned,
    lateMinutes: version.lateMinutes,
    lateBeyondTolerance: version.lateBeyondTolerance,
    pauseClosed,
  };
}

/**
 * X-19: the answer a clock event sent before got (the version it made), `undefined` when no event has this id, and
 * "not found" when the id belongs to another person's event or one this phone's hotel cannot see.
 */
async function resultOf(tx: Tx, clientEventId: string, employeeId: string): Promise<ClockResult | undefined> {
  const event = await tx.clockEvent.findUnique({ where: { clientEventId }, select: { id: true, employeeId: true, occurredAt: true } });
  if (!event) return undefined;
  const made =
    event.employeeId === employeeId
      ? await tx.timeRecord.findFirst({ where: { causedByClockEventId: event.id }, select: { id: true } })
      : null;
  if (!made) throw notFound();
  const version = await versionRow(tx, made.id);
  return answerOf(
    event.occurredAt,
    version,
    version.endAt === null ? version : null,
    version.autoClosed === 'FORGOTTEN_PAUSE' && version.endAt !== null,
  );
}

/** Pause and work minutes: whole minutes of the session without its pauses (T-9); an open pause ends at `endAt`. */
function totals(startAt: Date, endAt: Date, pauses: { startAt: Date; endAt: Date | null }[]) {
  const pauseMs = pauses.reduce((sum, p) => sum + ((p.endAt ?? endAt).getTime() - p.startAt.getTime()), 0);
  return {
    pauseMinutes: Math.floor(pauseMs / 60_000),
    workedMinutes: Math.max(0, Math.floor((endAt.getTime() - startAt.getTime() - pauseMs) / 60_000)),
  };
}

export interface ClockInput {
  ticket: string;
  action: ClockAction;
  deviceRecordedAt?: Date | null;
}

type PauseRow = Pick<RecordRow['pauses'][number], 'startAt' | 'endAt' | 'startSource' | 'endSource' | 'autoClosed'>;

/**
 * T-7 to T-11: a button on the reception phone. The ticket names the person; one open session per person and hotel
 * (the person's lock); the same `clientEventId` twice is one event (X-19). Each action writes its clock event and a new
 * version of the record, the pauses copied forward.
 */
export async function clock(k: KioskContext, clientEventId: string, input: ClockInput): Promise<ClockResult> {
  if (!isUuid(clientEventId)) throw notFound();
  const employeeId = personOfTicket(input.ticket, k.deviceId, k.now);
  return withScope(kioskScope(k), async (tx) => {
    const done = await resultOf(tx, clientEventId, employeeId);
    if (done) return done;
    await lockEmployee(tx, employeeId);
    const again = await resultOf(tx, clientEventId, employeeId);
    if (again) return again;
    const [device] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM kiosk_devices WHERE id = ${k.deviceId}::uuid`;
    if (device?.status !== 'ACTIVE') throw deviceNotRegistered();
    await assertTimeClockOn(tx, k.unitId);
    const person = await tx.employee.findUnique({ where: { id: employeeId }, select: { lifecycleStatus: true } });
    if (!person || person.lifecycleStatus === 'DEACTIVATED') throw pinNotRecognised();
    const at = { unitId: k.unitId, at: k.now };
    const open = await openSession(tx, k.unitId, employeeId);
    const { sinceAt } = stateOf(open);
    const event = async () => {
      const id = newId();
      await tx.clockEvent.create({
        data: {
          id,
          unitId: k.unitId,
          clientEventId,
          employeeId,
          eventType: input.action,
          source: 'KIOSK',
          kioskDeviceId: k.deviceId,
          occurredAt: k.now,
          deviceRecordedAt: input.deviceRecordedAt ?? null,
          receivedAt: k.now,
        },
      });
      return id;
    };

    if (input.action === 'WORK_START') {
      if (open) throw stateError('ALREADY_IN_SERVICE', 'You are already in service.', sinceAt);
      const { match } = await matchShift(tx, k.unitId, employeeId, k.now, await getSetting(tx, TIME_CLOCK_SETTINGS.matchWindowMinutes, at));
      // Review 09, section 12, condition 2: "works in this hotel" is asked for the work date, the day the shift starts.
      const workDate = match?.day ?? berlinDate(k.now);
      if (!(await worksOn(tx, k.unitId, employeeId, workDate))) throw notAssigned();
      const tolerance = await getSetting(tx, TIME_CLOCK_SETTINGS.toleranceMinutes, at);
      const late = match ? minutesBetween(match.startAt, k.now) : 0;
      const causedBy = await event();
      const id = newId();
      await tx.timeRecord.create({
        data: {
          id,
          recordKey: newId(),
          versionNo: 1,
          unitId: k.unitId,
          employeeId,
          workDate: dateOnly(workDate),
          unitDepartmentId: match?.unitDepartmentId ?? (await assignmentDepartment(tx, k.unitId, employeeId, workDate)),
          shiftKey: match?.shiftKey ?? null,
          plannedStartAt: match?.startAt ?? null,
          plannedEndAt: match?.endAt ?? null,
          startAt: k.now,
          startSource: 'KIOSK',
          noShiftPlanned: !match,
          lateMinutes: late,
          toleranceMinutes: tolerance,
          lateBeyondTolerance: late > tolerance,
          versionReason: 'CLOCK_EVENT',
          causedByClockEventId: causedBy,
          createdAt: k.now,
        },
      });
      const version = await versionRow(tx, id);
      return answerOf(k.now, version, version, false);
    }

    if (!open) throw stateError('NOT_IN_SERVICE', 'You are not in service.', null);
    const openPause = open.pauses.find((p) => p.endAt === null) ?? null;
    if (input.action === 'PAUSE_START' && openPause)
      throw stateError('ALREADY_IN_PAUSE', 'Your pause has already started.', openPause.startAt);
    if (input.action === 'PAUSE_END' && !openPause) throw stateError('NO_PAUSE_OPEN', 'No pause is open.', sinceAt);

    const causedBy = await event();
    const ending = input.action === 'WORK_END';
    // T-11: work end with a pause still open closes it at the same moment, marked; the correction comes with part 3.
    const forgotten = ending && openPause !== null;
    const pauses: PauseRow[] = open.pauses.map((p) =>
      p.endAt === null && (input.action === 'PAUSE_END' || ending)
        ? { ...p, endAt: k.now, endSource: forgotten ? 'SYSTEM' : 'KIOSK', autoClosed: forgotten ? 'FORGOTTEN_PAUSE' : 'NONE' }
        : p,
    );
    if (input.action === 'PAUSE_START')
      pauses.push({ startAt: k.now, endAt: null, startSource: 'KIOSK', endSource: null, autoClosed: 'NONE' });
    const sums = ending
      ? totals(open.startAt, k.now, pauses)
      : {
          pauseMinutes: totals(
            open.startAt,
            k.now,
            pauses.filter((p) => p.endAt !== null),
          ).pauseMinutes,
          workedMinutes: null,
        };
    const id = newId();
    await tx.timeRecord.create({
      data: {
        // What a press does not change is carried over from the version before.
        recordKey: open.recordKey,
        unitId: open.unitId,
        employeeId: open.employeeId,
        workDate: open.workDate,
        unitDepartmentId: open.unitDepartmentId,
        shiftKey: open.shiftKey,
        plannedStartAt: open.plannedStartAt,
        plannedEndAt: open.plannedEndAt,
        startAt: open.startAt,
        isHomeOffice: open.isHomeOffice,
        startSource: open.startSource,
        capturedOffline: open.capturedOffline,
        noShiftPlanned: open.noShiftPlanned,
        lateMinutes: open.lateMinutes,
        toleranceMinutes: open.toleranceMinutes,
        lateBeyondTolerance: open.lateBeyondTolerance,
        id,
        versionNo: open.versionNo + 1,
        endAt: ending ? k.now : null,
        endSource: ending ? 'KIOSK' : null,
        autoClosed: forgotten ? 'FORGOTTEN_PAUSE' : open.autoClosed,
        pauseMinutes: sums.pauseMinutes,
        workedMinutes: sums.workedMinutes,
        versionReason: 'CLOCK_EVENT',
        causedByClockEventId: causedBy,
        causedByCorrectionId: null,
        createdById: null,
        createdAt: k.now,
      },
    });
    if (pauses.length > 0)
      await tx.timeRecordPause.createMany({
        data: pauses.map((p) => ({
          id: newId(),
          unitId: k.unitId,
          timeRecordId: id,
          startAt: p.startAt,
          endAt: p.endAt,
          startSource: p.startSource,
          endSource: p.endSource,
          autoClosed: p.autoClosed,
        })),
      });
    const version = await versionRow(tx, id);
    return answerOf(k.now, version, ending ? null : version, forgotten);
  }).catch(async (error: unknown) => {
    // X-19: the same id from another request at the same moment (another person's, or a hotel this phone cannot
    // see): the database refuses the second event; the answer is what a read would give.
    if (!isUniqueViolation(error) || !/clock_events_client_event_id_key/.test(violatedConstraint(error))) throw error;
    const found = await withScope(kioskScope(k), (tx) => resultOf(tx, clientEventId, employeeId));
    if (!found) throw notFound();
    return found;
  });
}
