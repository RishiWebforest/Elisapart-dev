// The demos' time clock (build step 6, part 3, decision 7; docs/plans/time-clock-part3.md): a reception phone, a PIN
// for each person on the roster, and the past week clocked at that phone through the clock's own writer (`demoPress`),
// so the records look as staff would make them. One person started late one day, one forgot to end a pause (the
// portal opened its automatic correction, waiting for the person to fill it in), one asked to correct a work end (open,
// for the hotel management); today's shifts that have begun are clocked in, so the live board has people in service.
// Part 4 (slice 4e): Heiligabend as the hotel's own half day, one person allowed to clock from home, and one person's
// clock-in today arriving from the reception phone as an offline sending (`syncOffline` itself), not reviewed yet, so
// ADM-07 and ADM-08 show "bitte prüfen".
// Used by the demo (Potsdam) and the client demo. The phone, the PINs and the request go through their services.
import { systemScope, withScope } from '../src/db/scope';
import {
  addHotelHoliday,
  assignPin,
  buildAuthContext,
  newId,
  registerKioskDevice,
  requestCorrection,
  setHomeOffice,
  syncOffline,
} from '../src';
import { berlinDate } from '../src/platform/dates';
import { lockEmployee } from '../src/modules/hr/shared';
import { demoPress } from '../src/modules/time/clock.service';
import { publishedShifts } from '../src/modules/time/shifts';
import type { ClockAction } from '../src/modules/time/clock.service';

const DAY = 86_400_000;
const MINUTE = 60_000;
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const system = <T>(fn: Parameters<typeof withScope<T>>[1]) => withScope(systemScope('demo: time'), fn);

type Person = { id: string; name: string };

export async function seedDemoTime(input: {
  unitId: string;
  /** Registers the phone and gives the PINs (the hotel director). */
  director: string;
  staff: Person[];
  /** Starts 25 minutes late on their first day of the week. */
  late: string;
  /** Forgets to end the pause on their second day. */
  forgetsPause: string;
  /** Asks to correct the work end of their last finished day. */
  asks: { id: string; userId: string };
  /** May clock from home (T-46; someone with an account who works in the hotel today). */
  homeOffice: string;
}): Promise<{ pins: { name: string; pin: string }[]; records: number; offline: string | null }> {
  const { unitId } = input;
  const director = await buildAuthContext(input.director);
  const { device } = await registerKioskDevice(director, newId(), {
    unitId,
    name: 'Rezeption',
    idleReturnSeconds: 20,
    displayLocale: 'de',
  });
  const pins: { name: string; pin: string }[] = [];
  for (const person of input.staff) pins.push({ name: person.name, pin: (await assignPin(director, person.id)).pin });

  const now = new Date();
  const today = berlinDate(now);
  const shifts = await system((tx) =>
    publishedShifts(tx, { unitIds: [unitId], employeeIds: input.staff.map((p) => p.id), days: { from: addDays(today, -7), to: today } }),
  );
  // T-26: the first shift of today begun within the last 11 hours (the phone's limit is 12) is clocked in offline.
  const offline = shifts.find(
    (s) =>
      berlinDate(s.startAt) === today &&
      s.startAt.getTime() < now.getTime() - 5 * MINUTE &&
      s.startAt.getTime() > now.getTime() - 11 * 60 * MINUTE,
  );
  const seen = new Map<string, number>();
  let records = 0;
  for (const [i, shift] of shifts.entries()) {
    if (shift === offline) continue;
    const nth = (seen.get(shift.employeeId) ?? 0) + 1;
    seen.set(shift.employeeId, nth);
    const late = shift.employeeId === input.late && nth === 1;
    const forgets = shift.employeeId === input.forgetsPause && nth === 2;
    // A few minutes early or just on time, a few seconds apart; the end a few minutes after the planned end.
    const start = shift.startAt.getTime() + (late ? 25 : ([-7, -4, -2, -5, 1, -3, 0][i % 7] as number)) * MINUTE + (i % 50) * 1000;
    const end = shift.endAt.getTime() + ([3, 6, 1, 9, 4, 2, 7][i % 7] as number) * MINUTE + (i % 40) * 1000;
    const pause = start + 4 * 60 * MINUTE;
    const presses: [ClockAction, number][] = [
      ['WORK_START', start],
      ['PAUSE_START', pause],
      ...(forgets ? [] : [['PAUSE_END', pause + 30 * MINUTE] as [ClockAction, number]]),
      ['WORK_END', end],
    ];
    const due = presses.filter(([, at]) => at < now.getTime());
    if (due.length === 0) continue;
    await system(async (tx) => {
      await lockEmployee(tx, shift.employeeId);
      for (const [action, at] of due)
        await demoPress(tx, { unitId, employeeId: shift.employeeId, deviceId: device.id, action, at: new Date(at) });
    });
    records += 1;
  }

  // The offline clock-in: kept on the phone two minutes before the shift, sent when the network came back.
  let offlineName: string | null = null;
  if (offline) {
    const pin = await system((tx) => tx.kioskPin.findFirstOrThrow({ where: { employeeId: offline.employeeId, revokedAt: null } }));
    const result = await syncOffline({ deviceId: device.id, unitId, now }, newId(), {
      sentAt: now,
      events: [
        {
          clientEventId: newId(),
          employeeId: offline.employeeId,
          pinId: pin.id,
          action: 'WORK_START',
          deviceRecordedAt: new Date(offline.startAt.getTime() - 2 * MINUTE),
        },
      ],
    });
    if (result.events[0]?.outcome === 'APPLIED') {
      offlineName = input.staff.find((p) => p.id === offline.employeeId)?.name ?? null;
      records += 1;
    }
  }

  // The hotel's own day (T-44, D-3) and a home-office permission (T-46), as the director sets them on ADM-18.
  await addHotelHoliday(director, newId(), { unitId, date: `${today.slice(0, 4)}-12-24`, name: 'Heiligabend', halfDay: true });
  await setHomeOffice(director, input.homeOffice, { unitId, allowed: true });

  // The request: the person stayed for the cash count after the end and forgot to clock out at once.
  const [last] = await system(
    (tx) => tx.$queryRaw<{ record_key: string; work_date: Date; end_at: Date }[]>`
      SELECT record_key, work_date, end_at FROM time_record_current
      WHERE unit_id = ${unitId}::uuid AND employee_id = ${input.asks.id}::uuid AND end_at IS NOT NULL AND work_date < ${today}::date
      ORDER BY work_date DESC LIMIT 1`,
  );
  if (last)
    await requestCorrection(await buildAuthContext(input.asks.userId), newId(), {
      unitId,
      workDate: last.work_date.toISOString().slice(0, 10),
      recordKey: last.record_key,
      target: 'WORK_END',
      requestedValue: { at: new Date(last.end_at.getTime() + 40 * MINUTE).toISOString() },
      reason: 'Nach Schichtende noch die Kasse gezählt und das Ausstempeln vergessen.',
    });
  return { pins, records, offline: offlineName };
}
