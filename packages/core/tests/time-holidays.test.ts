// Build step 6, part 4, slice 4a (docs/plans/time-clock-part4.md, T-27, T-44, T-45; D-8, D-9): the statutory holidays
// worked out, a hotel's own days, the calendar the roster reads, and the settings a hotel may only make stricter.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addHotelHoliday,
  AppError,
  buildAuthContext,
  changeSetting,
  clearGrantCache,
  disconnectDb,
  easterSunday,
  getSetting,
  holidaysIn,
  hotelHolidays,
  newId,
  rosterHolidays,
  statutoryHolidays,
  switchHotelHoliday,
  updateHotelHoliday,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ROSTER_SETTINGS, TIME_CLOCK_SETTINGS } from '../src/platform/settings/catalogue';
import { ownerQuery, ownerPool } from '../src/testing';
import { assignRole, createUnit, createUser, moduleLive, system } from './helpers';

const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const field = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => (error instanceof AppError ? `${error.code} ${error.details?.[0]?.code ?? ''}`.trim() : String(error)),
  );
const as = (userId: string) => buildAuthContext(userId);
const pool = ownerPool();
let unitA: string;
let unitB: string;
let unitNoState: string;
let superAdmin: string;
let director: string;
let directorB: string;
let employee: string;

beforeAll(async () => {
  unitA = await createUnit('FTA');
  unitB = await createUnit('FTB');
  unitNoState = await createUnit('FTN');
  await system((tx) => tx.unit.updateMany({ where: { id: { in: [unitA, unitB] } }, data: { federalState: 'DE-BB' } }));
  await system((tx) => tx.unit.update({ where: { id: unitNoState }, data: { federalState: 'DE-XX' } }));
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
  await assignRole(director, 'LA', unitNoState);
  directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
  employee = await createUser();
  await assignRole(employee, 'EMP', unitA);
  clearGrantCache();
  for (const unit of [unitA, unitB, unitNoState]) await moduleLive(unit, ['roster', 'time'], superAdmin);
});

afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('T-27: the statutory holidays of Brandenburg, worked out', () => {
  it('finds Easter Sunday', () => {
    expect([2024, 2025, 2026, 2027, 2038].map(easterSunday)).toEqual([
      '2024-03-31',
      '2025-04-20',
      '2026-04-05',
      '2027-03-28',
      '2038-04-25',
    ]);
  });

  it('lists the twelve days of 2026, Sundays and the Saturday included, in date order', () => {
    expect(statutoryHolidays('DE-BB', 2026)).toEqual([
      { date: '2026-01-01', key: 'new-year' },
      { date: '2026-04-03', key: 'good-friday' },
      { date: '2026-04-05', key: 'easter-sunday' },
      { date: '2026-04-06', key: 'easter-monday' },
      { date: '2026-05-01', key: 'labour-day' },
      { date: '2026-05-14', key: 'ascension' },
      { date: '2026-05-24', key: 'whit-sunday' },
      { date: '2026-05-25', key: 'whit-monday' },
      { date: '2026-10-03', key: 'german-unity' },
      { date: '2026-10-31', key: 'reformation' },
      { date: '2026-12-25', key: 'christmas-day' },
      { date: '2026-12-26', key: 'boxing-day' },
    ]);
  });

  it('knows no holidays for a state without rules', () => {
    expect(statutoryHolidays('DE-XX', 2026)).toEqual([]);
    expect(statutoryHolidays(null, 2026)).toEqual([]);
  });
});

describe("T-44: a hotel's own days", () => {
  it('the director adds, renames and switches a day off and on; the same id twice is one day', async () => {
    const id = newId();
    const day = await addHotelHoliday(await as(director), id, { unitId: unitA, date: '2026-12-24', name: 'Heiligabend', halfDay: true });
    expect(day).toMatchObject({ date: '2026-12-24', name: 'Heiligabend', halfDay: true, switchedOff: false, version: 1 });
    expect(
      await addHotelHoliday(await as(director), id, { unitId: unitA, date: '2026-12-24', name: 'Heiligabend', halfDay: true }),
    ).toEqual(day);
    const renamed = await updateHotelHoliday(await as(director), id, {
      date: '2026-12-24',
      name: ' Heiligabend (halber Tag) ',
      halfDay: true,
      version: 1,
    });
    expect(renamed).toMatchObject({ name: 'Heiligabend (halber Tag)', version: 2 });
    expect(await answer(updateHotelHoliday(await as(director), id, { date: '2026-12-24', name: 'Alt', halfDay: true, version: 1 }))).toBe(
      'VERSION_CONFLICT',
    );
    const off = await switchHotelHoliday(await as(director), id, { on: false, version: 2 });
    expect(off).toMatchObject({ switchedOff: true, version: 3 });
    // The same state twice answers the day as it is.
    expect(await switchHotelHoliday(await as(director), id, { on: false, version: 3 })).toEqual(off);
    expect((await switchHotelHoliday(await as(director), id, { on: true, version: 3 })).switchedOff).toBe(false);
    const year = await hotelHolidays(await as(director), unitA, 2026);
    expect(year).toMatchObject({ region: 'DE-BB', rulesKnown: true });
    expect(year.statutory).toHaveLength(12);
    expect(year.own.map((d) => d.id)).toContain(id);
  });

  it('refuses a statutory day, a second day on one date, a bad date and a long name', async () => {
    const ctx = await as(director);
    expect(await field(addHotelHoliday(ctx, newId(), { unitId: unitA, date: '2026-10-31', name: 'Reformation', halfDay: false }))).toBe(
      'VALIDATION_ERROR date.statutory',
    );
    await addHotelHoliday(ctx, newId(), { unitId: unitA, date: '2026-08-15', name: 'Sommerfest', halfDay: false });
    expect(await field(addHotelHoliday(ctx, newId(), { unitId: unitA, date: '2026-08-15', name: 'Noch eins', halfDay: false }))).toBe(
      'VALIDATION_ERROR date.taken',
    );
    expect(await field(addHotelHoliday(ctx, newId(), { unitId: unitA, date: '2026-02-30', name: 'Nie', halfDay: false }))).toBe(
      'VALIDATION_ERROR date.invalid',
    );
    expect(await field(addHotelHoliday(ctx, newId(), { unitId: unitA, date: '2026-08-16', name: 'x'.repeat(101), halfDay: false }))).toBe(
      'VALIDATION_ERROR name.length',
    );
    const moved = await addHotelHoliday(ctx, newId(), { unitId: unitA, date: '2026-08-17', name: 'Betriebsausflug', halfDay: false });
    expect(
      await field(updateHotelHoliday(ctx, moved.id, { date: '2026-12-25', name: 'Betriebsausflug', halfDay: false, version: 1 })),
    ).toBe('VALIDATION_ERROR date.statutory');
  });

  it("an employee may not; another hotel's director finds nothing; an id another hotel holds is not found", async () => {
    expect(
      await answer(addHotelHoliday(await as(employee), newId(), { unitId: unitA, date: '2026-09-01', name: 'X', halfDay: false })),
    ).toBe('PERMISSION_DENIED');
    const id = newId();
    await addHotelHoliday(await as(director), id, { unitId: unitA, date: '2026-09-02', name: 'Teamtag', halfDay: false });
    expect(await answer(switchHotelHoliday(await as(directorB), id, { on: false, version: 1 }))).toBe('NOT_FOUND');
    expect(
      await answer(addHotelHoliday(await as(directorB), id, { unitId: unitB, date: '2026-09-02', name: 'Teamtag', halfDay: false })),
    ).toBe('NOT_FOUND');
    expect(await answer(hotelHolidays(await as(directorB), unitA, 2026))).not.toBe('ok');
  });

  it('a hotel in a state without rules lists none and may add its own', async () => {
    const year = await hotelHolidays(await as(director), unitNoState, 2026);
    expect(year).toMatchObject({ region: 'DE-XX', rulesKnown: false, statutory: [] });
    expect(
      await answer(addHotelHoliday(await as(director), newId(), { unitId: unitNoState, date: '2026-10-31', name: 'Tag', halfDay: false })),
    ).toBe('ok');
  });
});

describe('T-45: the calendar the roster reads', () => {
  it('the statutory days and the switched-on own days between two days, across a year, in date order', async () => {
    const ctx = await as(directorB);
    const eve = await addHotelHoliday(ctx, newId(), { unitId: unitB, date: '2026-12-24', name: 'Heiligabend', halfDay: true });
    const off = await addHotelHoliday(ctx, newId(), { unitId: unitB, date: '2026-12-31', name: 'Silvester', halfDay: true });
    await switchHotelHoliday(ctx, off.id, { on: false, version: 1 });
    const days = await system((tx) => holidaysIn(tx, unitB, '2026-12-20', '2027-01-02'));
    expect(days).toEqual([
      { date: '2026-12-24', kind: 'HOTEL', id: eve.id, name: 'Heiligabend', halfDay: true },
      { date: '2026-12-25', kind: 'STATUTORY', key: 'christmas-day', region: 'DE-BB' },
      { date: '2026-12-26', kind: 'STATUTORY', key: 'boxing-day', region: 'DE-BB' },
      { date: '2027-01-01', kind: 'STATUTORY', key: 'new-year', region: 'DE-BB' },
    ]);
  });

  it("the roster's grids get each hotel's days where the reader holds a roster right there, nothing elsewhere (slice 4c-3)", async () => {
    // The employee of hotel A sees A's roster: Whit Monday 2026. Hotel B is not theirs.
    const own = await rosterHolidays(await as(employee), [unitA, unitB], '2026-05-25', '2026-05-31');
    expect(own).toEqual({ [unitA]: [{ date: '2026-05-25', kind: 'STATUTORY', key: 'whit-monday', region: 'DE-BB' }] });
    // B's director gets B's Christmas week with the hotel's own day; a bad range or an unknown id gives nothing.
    const b = await rosterHolidays(await as(directorB), [unitB, newId()], '2026-12-24', '2026-12-26');
    expect((b[unitB] ?? []).map((day) => day.date)).toEqual(['2026-12-24', '2026-12-25', '2026-12-26']);
    expect(Object.keys(b)).toEqual([unitB]);
    expect(await rosterHolidays(await as(directorB), [unitB], '2026-12-26', '2026-12-24')).toEqual({});
  });
});

describe('D-8, D-9: settings a hotel may only make stricter', () => {
  it('the PIN tries and the pause: fewer tries and a longer pause only', async () => {
    const sa = await as(superAdmin);
    expect(await answer(changeSetting(sa, 'auth.kiosk.maxPinFailures', { unitId: unitA, value: 6 }))).toBe('SETTING_POLICY_VIOLATION');
    expect(await answer(changeSetting(sa, 'auth.kiosk.maxPinFailures', { unitId: unitA, value: 3 }))).toBe('ok');
    expect(await answer(changeSetting(sa, 'auth.kiosk.pinPauseSeconds', { unitId: unitA, value: 30 }))).not.toBe('ok');
    expect(await answer(changeSetting(sa, 'auth.kiosk.pinPauseSeconds', { unitId: unitA, value: 300 }))).toBe('ok');
    // The window stays free within its bounds.
    expect(await answer(changeSetting(sa, 'time.clock.matchWindowMinutes', { unitId: unitA, value: 600 }))).toBe('ok');
    expect(await answer(changeSetting(await as(superAdmin), 'time.clock.matchWindowMinutes', { unitId: unitA, value: 30 }))).toBe('ok');
  });

  it('the deadline: hours before the shift are stricter than "before the start", more hours stricter than fewer', async () => {
    const sa = await as(superAdmin);
    expect(await answer(changeSetting(sa, 'roster.ack.deadlineMode', { unitId: unitB, value: 'HOURS_BEFORE_SHIFT' }))).toBe('ok');
    expect(await answer(changeSetting(sa, 'roster.ack.deadlineHours', { unitId: unitB, value: 12 }))).toBe('SETTING_POLICY_VIOLATION');
    expect(await answer(changeSetting(sa, 'roster.ack.deadlineHours', { unitId: unitB, value: 48 }))).toBe('ok');
    expect(await system((tx) => getSetting(tx, ROSTER_SETTINGS.deadlineHours, { unitId: unitB }))).toBe(48);
  });

  it('a hotel value the central value overtakes later gives way to it when read', async () => {
    await changeSetting(await as(superAdmin), 'auth.kiosk.maxPinFailures', { unitId: unitB, value: 4 });
    // A central value of 3 from 2100: other files read today's, so the central row is dated there.
    await ownerQuery(
      pool,
      `INSERT INTO settings (id, key, unit_id, value, effective_from, created_at, created_by_id)
       VALUES ($1, 'auth.kiosk.maxPinFailures', NULL, '3'::jsonb, '2100-01-01T00:00:00Z', now(), $2)`,
      [newId(), superAdmin],
    );
    const at = new Date('2100-06-01T00:00:00Z');
    expect(await system((tx) => getSetting(tx, TIME_CLOCK_SETTINGS.maxPinFailures, { unitId: unitB }))).toBe(4);
    expect(await system((tx) => getSetting(tx, TIME_CLOCK_SETTINGS.maxPinFailures, { unitId: unitB, at }))).toBe(3);
  });

  it("the migration puts a hotel's laxer value back to the central one, from now, and leaves a stricter one", async () => {
    const unit = await createUnit('FTM');
    const keep = await createUnit('FTK');
    const write = (unitId: string, key: string, value: unknown) =>
      ownerQuery(
        pool,
        `INSERT INTO settings (id, key, unit_id, value, effective_from, created_at, created_by_id)
         VALUES ($1, $2, $3, $4::jsonb, now() - interval '1 day', now(), $5)`,
        [newId(), key, unitId, JSON.stringify(value), superAdmin],
      );
    // As a hotel could have set them before: laxer than the central defaults (5 tries, 60 s, before the start, 24 h).
    await write(unit, 'auth.kiosk.maxPinFailures', 8);
    await write(unit, 'auth.kiosk.pinPauseSeconds', 300);
    await write(unit, 'roster.ack.deadlineMode', 'BEFORE_SHIFT_START');
    await write(unit, 'roster.ack.deadlineHours', 6);
    await write(keep, 'auth.kiosk.maxPinFailures', 4);
    const sql = readFileSync(
      resolve(import.meta.dirname, '../prisma/migrations/20261222110000_time_offline_holidays/migration.sql'),
      'utf8',
    );
    const repair = sql.slice(sql.indexOf('INSERT INTO settings'), sql.indexOf(';', sql.indexOf('AND true --')) + 1);
    const narrowed = repair.replace('AND true -- (tests narrow the statement to their hotel here)', 'AND h.unit_id = ANY($1::uuid[])');
    const done = await ownerQuery(pool, narrowed, [[unit, keep]]);
    expect(done).toEqual([]);
    const rows = await ownerQuery<{ key: string; value: unknown }>(
      pool,
      `SELECT key, value FROM settings WHERE unit_id = $1 AND effective_from > now() - interval '1 hour' ORDER BY key`,
      [unit],
    );
    expect(rows).toEqual([
      { key: 'auth.kiosk.maxPinFailures', value: null },
      { key: 'roster.ack.deadlineHours', value: null },
    ]);
    expect(await system((tx) => getSetting(tx, TIME_CLOCK_SETTINGS.maxPinFailures, { unitId: unit }))).toBe(5);
    expect(await system((tx) => getSetting(tx, TIME_CLOCK_SETTINGS.pinPauseSeconds, { unitId: unit }))).toBe(300);
    expect(await system((tx) => getSetting(tx, TIME_CLOCK_SETTINGS.maxPinFailures, { unitId: keep }))).toBe(4);
  });

  it('the two offline settings are central', async () => {
    expect(await system((tx) => getSetting(tx, TIME_CLOCK_SETTINGS.offlineMaxAgeHours, { unitId: unitA }))).toBe(12);
    expect(await system((tx) => getSetting(tx, TIME_CLOCK_SETTINGS.offlineMaxSkewMinutes, { unitId: unitA }))).toBe(5);
    expect(await answer(changeSetting(await as(superAdmin), 'time.offline.maxAgeHours', { unitId: unitA, value: 6 }))).toBe(
      'SETTING_POLICY_VIOLATION',
    );
  });
});
