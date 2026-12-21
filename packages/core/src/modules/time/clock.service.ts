// Build step 6 (docs/plans/time-clock.md, rules T-4 to T-12, T-17; part 2: time-clock-part2.md): the reception
// phone's PIN and buttons, the own phone's pauses and home office, and the portal's closing of a forgotten session.
// Rule X-21: all three write through `applyPress`, which takes who is clocking (the phone, the person, the portal).
// The reception phone runs in its hotel only (scope: that one hotel, no person): the phone is no one's session. "One
// open session per person" therefore holds per hotel; a person in service in another hotel can start here.
// Lock order: the phone's row (PIN failures), or the person (`lockEmployee`: one open session per person, T-8),
// then the person's record rows, then their status rows (work end ends a status). A clock never takes a week or a shift.
import { withScope, type Tx } from '../../db/scope';
import { isUniqueViolation, violatedConstraint } from '../../db/conflicts';
import { berlinDate, dateOnly, dayOf, nextDay } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { newId } from '../../platform/ids';
import { isUuid } from '../../platform/lists';
import { authorize } from '../../platform/rights/engine/authorize';
import { scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { TIME_CLOCK_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { notify } from '../../platform/notifications/notify';
import { writeSecurityEvent, type ClientInfo } from '../auth/events';
import { acrossHotels, lockEmployee } from '../hr/shared';
import { whoWorks } from '../roster/presence';
import { contentOf, versionRow, writeRecordVersion, type PauseDraft, type RecordRow } from './records';
import { saveVerifier } from './offline-verifiers';
import { issueTicket, personOfTicket, pinDigest } from './secrets';
import { assertStillEmployed, assertTimeClockOn } from './shared';
import { publishedShiftByKey, publishedShifts } from './shifts';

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

export const kioskScope = (k: KioskContext) => ({ kind: 'units' as const, unitIds: [k.unitId] });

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
const receptionOnly = () =>
  new AppError('CLOCK_IN_REQUIRES_RECEPTION_DEVICE', 422, 'Work start and end are clocked at the reception phone with the PIN.');
const notRosteredHomeOffice = () =>
  new AppError('NOT_ROSTERED_HOME_OFFICE', 422, 'The published roster has no home-office shift for you now.');

/** Whole minutes between two instants, counted down: kept to the second, never rounded to a step (T-9). */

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

export const stateOf = (open: Pick<RecordRow, 'startAt' | 'pauses'> | null): { state: ClockState; sinceAt: Date | null } => {
  if (!open) return { state: 'OFF', sinceAt: null };
  const pause = open.pauses.find((p) => p.endAt === null);
  return pause ? { state: 'PAUSE', sinceAt: pause.startAt } : { state: 'IN_SERVICE', sinceAt: open.startAt };
};

const dayBefore = (day: string) => dayOf(new Date(dateOnly(day).getTime() - 86_400_000));

/**
 * T-9 (decision 5): the published shift a clock-in at `now` belongs to: from `windowMinutes` before its start until
 * its end, the one whose start is nearest. `match` null: no shift planned. `next`: the person's next shift today,
 * for the screen when nothing matches yet. T-12: `homeOffice` looks at home-office shifts only (the own phone).
 */
export async function matchShift(
  tx: Tx,
  unitId: string,
  employeeId: string,
  now: Date,
  windowMinutes: number,
  options: { homeOffice?: boolean } = {},
) {
  const today = berlinDate(now);
  const all = await publishedShifts(tx, {
    unitIds: [unitId],
    employeeIds: [employeeId],
    days: { from: dayBefore(today), to: nextDay(today) },
  });
  const shifts = options.homeOffice ? all.filter((s) => s.isHomeOffice) : all;
  const open = shifts.filter((s) => s.startAt.getTime() - windowMinutes * 60_000 <= now.getTime() && now <= s.endAt);
  open.sort((a, b) => Math.abs(a.startAt.getTime() - now.getTime()) - Math.abs(b.startAt.getTime() - now.getTime()));
  const next = shifts.find((s) => s.day === today && s.startAt > now) ?? null;
  return { match: open[0] ?? null, next };
}

export async function departmentName(tx: Tx, unitDepartmentId: string | null): Promise<string | null> {
  if (!unitDepartmentId) return null;
  const row = await tx.unitDepartment.findUnique({ where: { id: unitDepartmentId }, select: { department: { select: { name: true } } } });
  return row?.department.name ?? null;
}

/** The person's department in the hotel on a day (their assignment's), for a clock-in without a shift (condition 4). */
export async function assignmentDepartment(tx: Tx, unitId: string, employeeId: string, day: string): Promise<string | null> {
  const date = dateOnly(day);
  const row = await tx.employeeUnit.findFirst({
    where: { unitId, employeeId, effectiveFrom: { lte: date }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: date } }] },
    select: { unitDepartmentId: true },
  });
  return row?.unitDepartmentId ?? null;
}

/** Whether the person works in the hotel on the work date: the matched shift's day, else today (condition 2). */
export async function worksOn(tx: Tx, unitId: string, employeeId: string, day: string): Promise<boolean> {
  return (await whoWorks(tx, unitId, [employeeId], day, day))(employeeId, day);
}

type IdentifyOutcome = { ok: KioskPerson } | { failed: 'unknown' } | { failed: 'paused'; until: Date } | { gone: true };

/**
 * T-5 (review 10 F-01, decision 2): a PIN that is not good on this phone counts as wrong: wrong PINs are counted within
 * `auth.kiosk.pinFailWindowMinutes` from the first, and a right PIN in between does not reset the count; at
 * `auth.kiosk.maxPinFailures` the pad pauses for `auth.kiosk.pinPauseSeconds`, the count starts again, and whoever
 * manages the hotel's phones is told (decision D-1). Each wrong PIN is a security event.
 */
async function countWrongPin(tx: Tx, k: KioskContext, device: { pin_fail_count: number; pin_fail_window_from: Date | null }) {
  const at = { unitId: k.unitId, at: k.now };
  const windowMs = (await getSetting(tx, TIME_CLOCK_SETTINGS.pinFailWindowMinutes, at)) * 60_000;
  const fresh = !device.pin_fail_window_from || device.pin_fail_window_from.getTime() + windowMs <= k.now.getTime();
  const count = fresh ? 1 : device.pin_fail_count + 1;
  const from = fresh ? k.now : device.pin_fail_window_from;
  await writeSecurityEvent(tx, {
    type: 'KIOSK_PIN_FAILED',
    kioskDeviceId: k.deviceId,
    detail: { unitId: k.unitId },
    client: k.client,
    at: k.now,
  });
  if (count >= (await getSetting(tx, TIME_CLOCK_SETTINGS.maxPinFailures, at))) {
    const until = new Date(k.now.getTime() + (await getSetting(tx, TIME_CLOCK_SETTINGS.pinPauseSeconds, at)) * 1000);
    await tx.$executeRaw`UPDATE kiosk_devices SET pin_fail_count = 0, pin_fail_window_from = NULL, pin_paused_until = ${until} WHERE id = ${k.deviceId}::uuid`;
    await writeSecurityEvent(tx, {
      type: 'KIOSK_PIN_PAUSED',
      kioskDeviceId: k.deviceId,
      suspicious: true,
      detail: { unitId: k.unitId, failures: count },
      client: k.client,
      at: k.now,
    });
    const phone = await tx.kioskDevice.findUnique({ where: { id: k.deviceId }, select: { name: true } });
    await notify(tx, {
      event: 'time.kiosk.pin-paused',
      recordType: 'KioskDevice',
      recordId: k.deviceId,
      unitId: k.unitId,
      recipients: { holders: { right: 'admin.kiosk_devices_manage', unitId: k.unitId } },
      actorUserId: null,
      params: { phone: phone?.name ?? '', failures: count },
      dedupeKey: `kiosk-paused:${k.deviceId}:${until.toISOString()}`,
    });
    return { failed: 'paused' as const, until };
  }
  await tx.$executeRaw`UPDATE kiosk_devices SET pin_fail_count = ${count}, pin_fail_window_from = ${from} WHERE id = ${k.deviceId}::uuid`;
  return { failed: 'unknown' as const };
}

/**
 * T-4, T-5, T-6: a PIN typed on the phone. A PIN is good on this phone for a person who is not deactivated and works
 * in the phone's hotel on the work date, or is still in service there (the exit day is a working day). Any other PIN
 * (unknown, deactivated, or of someone who does not work here) answers and counts like an unknown one (review 10
 * F-01): the answer never tells the typist that a number is somebody's live PIN. The count is written even though the
 * call fails: the transaction returns the outcome and the error is thrown after it.
 */
export async function identify(k: KioskContext, pin: string): Promise<KioskPerson> {
  const outcome = await withScope(kioskScope(k), async (tx): Promise<IdentifyOutcome> => {
    const [device] = await tx.$queryRaw<
      {
        status: string;
        pin_fail_count: number;
        pin_fail_window_from: Date | null;
        pin_paused_until: Date | null;
        idle_return_seconds: number;
        offline_enabled: boolean;
      }[]
    >`SELECT status, pin_fail_count, pin_fail_window_from, pin_paused_until, idle_return_seconds, offline_enabled
        FROM kiosk_devices WHERE id = ${k.deviceId}::uuid FOR UPDATE`;
    if (!device || device.status !== 'ACTIVE') return { gone: true };
    await assertTimeClockOn(tx, k.unitId);
    if (device.pin_paused_until && device.pin_paused_until > k.now) return { failed: 'paused', until: device.pin_paused_until };
    const at = { unitId: k.unitId, at: k.now };
    const pinLength = await getSetting(tx, TIME_CLOCK_SETTINGS.pinLength, at);
    const found = new RegExp(`^[0-9]{${pinLength}}$`).test(pin)
      ? await tx.kioskPin.findFirst({ where: { pinDigest: pinDigest(pin), revokedAt: null }, select: { id: true, employeeId: true } })
      : null;
    const person = found
      ? await tx.employee.findUnique({
          where: { id: found.employeeId },
          select: { id: true, firstName: true, lastName: true, lifecycleStatus: true },
        })
      : null;
    if (!found || !person || person.lifecycleStatus === 'DEACTIVATED') return countWrongPin(tx, k, device);
    const today = berlinDate(k.now);
    const open = await openSession(tx, k.unitId, person.id);
    const { match, next } = await matchShift(
      tx,
      k.unitId,
      person.id,
      k.now,
      await getSetting(tx, TIME_CLOCK_SETTINGS.matchWindowMinutes, at),
    );
    if (!open && !(await worksOn(tx, k.unitId, person.id, match?.day ?? today))) return countWrongPin(tx, k, device);
    const shown = match ?? next;
    // Review 10 F-12: an open record follows its shift's department as last published.
    const departmentId = open
      ? ((open.shiftKey ? (await publishedShiftByKey(tx, k.unitId, open.shiftKey))?.unitDepartmentId : null) ?? open.unitDepartmentId)
      : (shown?.unitDepartmentId ?? (await assignmentDepartment(tx, k.unitId, person.id, today)));
    // T-42: the first right PIN on a phone with the buffer on gives the phone its check value for it.
    if (
      device.offline_enabled &&
      (await tx.kioskOfflineVerifier.count({ where: { kioskDeviceId: k.deviceId, kioskPinId: found.id } })) === 0
    )
      await saveVerifier(tx, { id: k.deviceId, unitId: k.unitId }, found.id, pin);
    const until = new Date(k.now.getTime() + (device.idle_return_seconds + TICKET_GRACE_SECONDS) * 1000);
    return {
      ok: {
        ticket: issueTicket(k.deviceId, person.id, found.id, until),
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
  if (outcome.failed === 'paused') throw pinLocked(outcome.until);
  throw pinNotRecognised();
}

/**
 * What a press from the reception phone checks under the person's lock (`clock`, `setStatusAtKiosk`): the phone's row
 * is read with a share lock, so a revoke at the same moment wins or waits (review 10 F-06); the hotel's time module is
 * on; the person is not deactivated; the PIN the ticket came from is still their active one (a replaced PIN's ticket
 * presses no more).
 */
export async function assertKioskPress(tx: Tx, k: KioskContext, ticket: { employeeId: string; pinId: string }): Promise<void> {
  const [device] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM kiosk_devices WHERE id = ${k.deviceId}::uuid FOR SHARE`;
  if (device?.status !== 'ACTIVE') throw deviceNotRegistered();
  await assertTimeClockOn(tx, k.unitId);
  const person = await tx.employee.findUnique({ where: { id: ticket.employeeId }, select: { lifecycleStatus: true } });
  if (!person || person.lifecycleStatus === 'DEACTIVATED') throw pinNotRecognised();
  const pinActive = await tx.kioskPin.count({ where: { id: ticket.pinId, employeeId: ticket.employeeId, revokedAt: null } });
  if (pinActive === 0) throw pinNotRecognised();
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

export interface ClockInput {
  ticket: string;
  action: ClockAction;
  deviceRecordedAt?: Date | null;
}

/**
 * Who is clocking (rule X-21): the reception phone (a person identified by PIN), the person on their own phone
 * (pauses), the person in home office (work start and end, T-12), or the portal closing a forgotten session at a
 * moment it names (T-17).
 */
export type ClockBy =
  | { kind: 'KIOSK'; deviceId: string; deviceRecordedAt?: Date | null; offline?: OfflinePress }
  | { kind: 'OWN_PHONE'; userId: string }
  | { kind: 'HOME_OFFICE_PHONE'; userId: string }
  | { kind: 'SYSTEM'; reason: 'STALE_SESSION_AUTO_CLOSE'; at: Date };

/**
 * Part 4 (T-26, review 11 P4-1): a press the reception phone kept offline, sent with its batch. `at` is the press moment
 * (the phone's time, its clock's skew taken out); the settings are read at that moment.
 */
export interface OfflinePress {
  at: Date;
  deviceRecordedAt: Date;
  batchId: string;
  skewSeconds: number;
}

interface Press {
  unitId: string;
  employeeId: string;
  clientEventId: string;
  action: ClockAction;
  by: ClockBy;
  /** When the request arrived (the clock event's `received_at`, the version's `created_at`). */
  now: Date;
}

/**
 * T-7 to T-12, T-17: one press, written through this one function whoever presses (X-21). The caller holds the
 * person's lock and has looked for the press id (X-19). One open session per person and hotel; each action writes its
 * clock event and a new version of the record, the pauses copied forward; work end ends the open status (T-13).
 */
async function applyPress(tx: Tx, press: Press): Promise<ClockResult> {
  const { unitId, employeeId, by, now } = press;
  // The moment of the press: now, the moment the portal closes a forgotten session at, or (part 4) when the phone took it
  // offline; the settings of an offline press are those of its moment (P4-1).
  const offline = by.kind === 'KIOSK' ? (by.offline ?? null) : null;
  const at = by.kind === 'SYSTEM' ? by.at : (offline?.at ?? now);
  const source = by.kind;
  const settingsAt = { unitId, at: offline ? at : now };
  const reason = offline ? ('OFFLINE_SYNC' as const) : ('CLOCK_EVENT' as const);
  const open = await openSession(tx, unitId, employeeId);
  const { sinceAt } = stateOf(open);
  const event = async () => {
    const id = newId();
    await tx.clockEvent.create({
      data: {
        id,
        unitId,
        clientEventId: press.clientEventId,
        employeeId,
        eventType: press.action,
        source,
        kioskDeviceId: by.kind === 'KIOSK' ? by.deviceId : null,
        occurredAt: at,
        deviceRecordedAt: offline?.deviceRecordedAt ?? (by.kind === 'KIOSK' ? (by.deviceRecordedAt ?? null) : null),
        receivedAt: now,
        capturedOffline: offline !== null,
        syncBatchId: offline?.batchId ?? null,
        clockSkewSeconds: offline?.skewSeconds ?? null,
        pinVerifiedOffline: offline !== null,
        systemReason: by.kind === 'SYSTEM' ? by.reason : null,
        createdById: pressedBy(by),
      },
    });
    return id;
  };

  if (press.action === 'WORK_START') {
    if (by.kind !== 'KIOSK' && by.kind !== 'HOME_OFFICE_PHONE') throw receptionOnly();
    if (open) throw stateError('ALREADY_IN_SERVICE', 'You are already in service.', sinceAt);
    const homeOffice = by.kind === 'HOME_OFFICE_PHONE';
    const { match } = await matchShift(
      tx,
      unitId,
      employeeId,
      at,
      await getSetting(tx, TIME_CLOCK_SETTINGS.matchWindowMinutes, settingsAt),
      {
        homeOffice,
      },
    );
    // T-12: home office only with a home-office shift in the published roster, now.
    if (homeOffice && !match) throw notRosteredHomeOffice();
    // Review 09, section 12, condition 2: "works in this hotel" is asked for the work date, the day the shift starts.
    const workDate = match?.day ?? berlinDate(at);
    if (!(await worksOn(tx, unitId, employeeId, workDate))) throw notAssigned();
    // P4-2: a start in the past overlaps no other record of the person, in any hotel (R-5).
    if (offline && (await overlapsSince(tx, employeeId, at, now))) throw pastPress('time.overlap');
    const causedBy = await event();
    // T-10 and review 10 F-02 (decision 3): the writer works out the lateness; a shift that already has a session
    // counts none for a later one, which still belongs to the shift, for its hours and department.
    const version = await writeRecordVersion(
      tx,
      null,
      {
        recordKey: newId(),
        unitId,
        employeeId,
        workDate: dateOnly(workDate),
        unitDepartmentId: match?.unitDepartmentId ?? (await assignmentDepartment(tx, unitId, employeeId, workDate)),
        shiftKey: match?.shiftKey ?? null,
        plannedStartAt: match?.startAt ?? null,
        plannedEndAt: match?.endAt ?? null,
        startAt: at,
        endAt: null,
        isHomeOffice: homeOffice,
        startSource: source,
        endSource: null,
        noShiftPlanned: !match,
        toleranceMinutes: await getSetting(tx, TIME_CLOCK_SETTINGS.toleranceMinutes, settingsAt),
        autoClosed: 'NONE',
        pauses: [],
      },
      { reason, causedByClockEventId: causedBy, createdById: by.kind === 'HOME_OFFICE_PHONE' ? by.userId : null, now },
    );
    return answerOf(at, version, version, false);
  }

  if (!open) throw stateError('NOT_IN_SERVICE', 'You are not in service.', null);
  const openPause = open.pauses.find((p) => p.endAt === null) ?? null;
  if (press.action === 'PAUSE_START' && openPause)
    throw stateError('ALREADY_IN_PAUSE', 'Your pause has already started.', openPause.startAt);
  if (press.action === 'PAUSE_END' && !openPause) throw stateError('NO_PAUSE_OPEN', 'No pause is open.', sinceAt);
  const ending = press.action === 'WORK_END';
  // T-7: work end on the own phone only in home office (T-12); the reception phone may end any session.
  if (ending && by.kind === 'OWN_PHONE') throw receptionOnly();
  if (ending && by.kind === 'HOME_OFFICE_PHONE' && !open.isHomeOffice) throw receptionOnly();
  // P4-2: a press in the past comes after the session's last entry (so inside it).
  if (offline && at < lastEntryOf(open)) throw pastPress('time.before_last_entry');

  const causedBy = await event();
  const stale = by.kind === 'SYSTEM';
  // Review 10 F-12 (decision 7): the version that closes a record takes its shift's department as last published; an
  // open record follows it in the live reads, a closed one keeps it.
  const shiftNow = ending && open.shiftKey ? await publishedShiftByKey(tx, open.unitId, open.shiftKey) : null;
  // Review 10 F-10 (decision 6, D-2): a clock-out by hand later than the planned end plus the missing-end reminder and
  // the grace is marked, so part 3 offers a correction.
  const plannedEnd = shiftNow?.endAt ?? open.plannedEndAt;
  const lateOut =
    ending &&
    !stale &&
    plannedEnd !== null &&
    at.getTime() >
      plannedEnd.getTime() +
        ((await getSetting(tx, TIME_CLOCK_SETTINGS.missingEndMinutes, settingsAt)) +
          (await getSetting(tx, TIME_CLOCK_SETTINGS.closeGraceMinutes, settingsAt))) *
          60_000;
  // T-11: work end with a pause still open closes it at the same moment, marked; the correction comes with part 3.
  // T-17: the portal's closing closes it too, marked as the session is.
  const forgotten = ending && openPause !== null && !stale;
  const pauseSource = stale || forgotten ? 'SYSTEM' : source;
  const pauses: PauseDraft[] = contentOf(open).pauses.map((p) =>
    p.endAt === null && (press.action === 'PAUSE_END' || ending)
      ? { ...p, endAt: at, endSource: pauseSource, autoClosed: stale ? 'STALE_SESSION' : forgotten ? 'FORGOTTEN_PAUSE' : 'NONE' }
      : p,
  );
  if (press.action === 'PAUSE_START') pauses.push({ startAt: at, endAt: null, startSource: source, endSource: null, autoClosed: 'NONE' });
  // X-21: the writer works out the minutes, takes the closing department and ends the open status (T-13).
  const version = await writeRecordVersion(
    tx,
    open,
    {
      ...contentOf(open),
      endAt: ending ? at : null,
      endSource: ending ? source : null,
      autoClosed: stale ? 'STALE_SESSION' : lateOut ? 'LATE_CLOCK_OUT' : forgotten ? 'FORGOTTEN_PAUSE' : open.autoClosed,
      pauses,
    },
    {
      reason: stale ? 'STALE_SESSION_AUTO_CLOSE' : reason,
      causedByClockEventId: causedBy,
      createdById: pressedBy(by),
      now,
      statusEndedById: ending && by.kind === 'KIOSK' ? await accountOf(tx, employeeId) : pressedBy(by),
      lastPublished: shiftNow,
    },
  );
  return answerOf(at, version, ending ? null : version, forgotten);
}

/** The latest entry of an open session: its start, or a pause's start or end. */
const lastEntryOf = (open: RecordRow): Date =>
  new Date(Math.max(open.startAt.getTime(), ...open.pauses.flatMap((p) => [p.startAt.getTime(), p.endAt?.getTime() ?? 0])));

/** P4-2: a press in the past the record refuses; the sync turns it into a conflict. */
const pastPress = (code: string) =>
  new AppError('INVALID_STATE', 409, 'This press does not fit the record.', [
    { field: 'at', code, message: 'This press does not fit the record.' },
  ]);

/** R-5 for a start in the past: another current record of the person, in any hotel, between that start and now. */
async function overlapsSince(tx: Tx, employeeId: string, at: Date, now: Date): Promise<boolean> {
  return acrossHotels(tx, async () => {
    const rows = await tx.$queryRaw<{ one: number }[]>`
      SELECT 1 AS one FROM time_records t
      WHERE t.employee_id = ${employeeId}::uuid AND t.version_reason <> 'VOIDED'
        AND NOT EXISTS (SELECT 1 FROM time_records n WHERE n.record_key = t.record_key AND n.version_no > t.version_no)
        AND t.start_at < ${now} AND coalesce(t.end_at, ${now}) > ${at}
      LIMIT 1`;
    return rows.length > 0;
  });
}

/** The account that pressed on a phone of its own; null for the reception phone and the portal. */
const pressedBy = (by: ClockBy): string | null => (by.kind === 'OWN_PHONE' || by.kind === 'HOME_OFFICE_PHONE' ? by.userId : null);

/** The person's account, if they have one (who ended a status at the reception phone). */
async function accountOf(tx: Tx, employeeId: string): Promise<string | null> {
  return (await tx.user.findFirst({ where: { employeeId }, select: { id: true } }))?.id ?? null;
}

/** X-19: the same id from another request at the same moment; the database refused the second event. */
const sameIdAtOnce = (error: unknown) => isUniqueViolation(error) && /clock_events_client_event_id_key/.test(violatedConstraint(error));

/**
 * T-7 to T-11: a button on the reception phone. The ticket names the person; one open session per person and hotel
 * (the person's lock); the same `clientEventId` twice is one event (X-19).
 */
export async function clock(k: KioskContext, clientEventId: string, input: ClockInput): Promise<ClockResult> {
  if (!isUuid(clientEventId)) throw notFound();
  const ticket = personOfTicket(input.ticket, k.deviceId, k.now);
  const { employeeId } = ticket;
  return withScope(kioskScope(k), async (tx) => {
    const done = await resultOf(tx, clientEventId, employeeId);
    if (done) return done;
    await lockEmployee(tx, employeeId);
    const again = await resultOf(tx, clientEventId, employeeId);
    if (again) return again;
    await assertKioskPress(tx, k, ticket);
    return applyPress(tx, {
      unitId: k.unitId,
      employeeId,
      clientEventId,
      action: input.action,
      by: { kind: 'KIOSK', deviceId: k.deviceId, deviceRecordedAt: input.deviceRecordedAt ?? null },
      now: k.now,
    });
  }).catch(async (error: unknown) => {
    // X-19: the same id from another request at the same moment (another person's, or a hotel this phone cannot
    // see): the database refuses the second event; the answer is what a read would give.
    if (!sameIdAtOnce(error)) throw error;
    const found = await withScope(kioskScope(k), (tx) => resultOf(tx, clientEventId, employeeId));
    if (!found) throw notFound();
    return found;
  });
}

/**
 * T-26 (part 4): one press the reception phone kept offline, sent with its batch. The caller (`syncOffline`) holds the
 * person's lock and has looked for the press id. Everything a press checks online is checked again at the press
 * moment: the phone still active (share lock), the hotel's time module on, the person not deactivated, the PIN still
 * the person's active one (review 11, P4-3); then the writer (state, T-6, P4-2).
 */
export async function applyOfflinePress(
  tx: Tx,
  k: KioskContext,
  press: { clientEventId: string; employeeId: string; pinId: string; action: ClockAction; offline: OfflinePress },
): Promise<ClockResult> {
  // P4-3: the PIN the phone's check value named is still the person's active one (a PIN replaced or revoked before or
  // after the press refuses it). The phone holds a PIN's value only from a list fetched after the PIN was given.
  await assertKioskPress(tx, k, { employeeId: press.employeeId, pinId: press.pinId });
  return applyPress(tx, {
    unitId: k.unitId,
    employeeId: press.employeeId,
    clientEventId: press.clientEventId,
    action: press.action,
    by: { kind: 'KIOSK', deviceId: k.deviceId, deviceRecordedAt: press.offline.deviceRecordedAt, offline: press.offline },
    now: k.now,
  });
}

export const OWN_ACTIONS = ['PAUSE_START', 'PAUSE_END', 'HOME_OFFICE_START', 'HOME_OFFICE_END', 'WORK_START', 'WORK_END'] as const;
export type OwnAction = (typeof OWN_ACTIONS)[number];

/**
 * T-7, T-12: a button on the person's own phone, for their session in the hotel named. Pauses with `time.clock_own`;
 * home-office start also with `time.clock_home_office` in the hotel at this moment (review 09, condition 6) and a
 * home-office shift now; home-office end only of a home-office session. Work start and end of a session at the hotel
 * are for the reception phone (`CLOCK_IN_REQUIRES_RECEPTION_DEVICE`). The same press id twice is one press (X-19).
 */
export async function clockOwn(
  ctx: AuthContext,
  clientEventId: string,
  input: { unitId: string; action: OwnAction },
): Promise<ClockResult> {
  if (!isUuid(clientEventId) || !isUuid(input.unitId)) throw notFound();
  if (input.action === 'WORK_START' || input.action === 'WORK_END') throw receptionOnly();
  const employeeId = ctx.principal.employeeId;
  const record = employeeId ? { ownerEmployeeIds: [employeeId], subjectEmployeeId: employeeId } : { ownerEmployeeIds: [] };
  const homeOffice = input.action === 'HOME_OFFICE_START' || input.action === 'HOME_OFFICE_END';
  const action: ClockAction =
    input.action === 'HOME_OFFICE_START' ? 'WORK_START' : input.action === 'HOME_OFFICE_END' ? 'WORK_END' : input.action;
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, 'time.clock_own', { unitId: input.unitId, access: 'write', record });
    if (!employeeId) throw new AppError('PERMISSION_DENIED', 403, 'Only a person with an employee record clocks time.');
    const done = await resultOf(tx, clientEventId, employeeId);
    if (done) return done;
    await lockEmployee(tx, employeeId);
    const again = await resultOf(tx, clientEventId, employeeId);
    if (again) return again;
    // Review 10 F-04: under the person's lock, as the reception phone's press checks it.
    await assertStillEmployed(tx, employeeId);
    if (input.action === 'HOME_OFFICE_START') {
      // Review 09, condition 6 (decision 3): the right, in this hotel, at the moment of clocking.
      try {
        await authorize(tx, ctx, 'time.clock_home_office', { unitId: input.unitId, access: 'write', record });
      } catch (error) {
        if (error instanceof AppError && error.code === 'PERMISSION_DENIED')
          throw new AppError('HOME_OFFICE_NOT_AUTHORISED', 403, 'You are not cleared for home office in this hotel.');
        throw error;
      }
    }
    return applyPress(tx, {
      unitId: input.unitId,
      employeeId,
      clientEventId,
      action,
      by: homeOffice ? { kind: 'HOME_OFFICE_PHONE', userId: ctx.principal.userId } : { kind: 'OWN_PHONE', userId: ctx.principal.userId },
      now: ctx.now,
    });
  }).catch(async (error: unknown) => {
    if (!sameIdAtOnce(error)) throw error;
    const found = await withScope(scopeOf(ctx), (tx) => resultOf(tx, clientEventId, employeeId ?? ''));
    if (!found) throw notFound();
    return found;
  });
}

/**
 * T-17 (decision 6): the portal closes a session left open, at `at` (its planned end, or its start plus the limit,
 * never before its last press). Runs in the minute job's transaction, which holds the person's lock and has read
 * the session again. Written as a press (X-21): source `SYSTEM`, reason `STALE_SESSION_AUTO_CLOSE`.
 */
export async function closeStaleSession(tx: Tx, unitId: string, employeeId: string, at: Date, now: Date): Promise<ClockResult> {
  return applyPress(tx, {
    unitId,
    employeeId,
    clientEventId: newId(),
    action: 'WORK_END',
    by: { kind: 'SYSTEM', reason: 'STALE_SESSION_AUTO_CLOSE', at },
    now,
  });
}

/**
 * Part 3, decision 7: the demos' past week, pressed at the reception phone at the moment `at`, through the one writer
 * (X-21), so the records look as staff would make them. Only the demo scripts call it (`scripts/demo-time.ts`); it is
 * not exported from the package and no route reaches it (`time-clock-admin.test.ts` checks the callers by name, so a
 * caller under another name would not be seen). The caller holds the person's lock.
 */
export async function demoPress(
  tx: Tx,
  press: { unitId: string; employeeId: string; deviceId: string; action: ClockAction; at: Date },
): Promise<ClockResult> {
  return applyPress(tx, {
    unitId: press.unitId,
    employeeId: press.employeeId,
    clientEventId: newId(),
    action: press.action,
    by: { kind: 'KIOSK', deviceId: press.deviceId },
    now: press.at,
  });
}
