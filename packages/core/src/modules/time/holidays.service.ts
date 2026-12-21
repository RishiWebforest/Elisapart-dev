// Build step 6, part 4 (docs/plans/time-clock-part4.md, rules T-27, T-44, T-45; decisions 2 and 3): a hotel's
// holidays. The statutory ones are worked out (`holidays.ts`); a hotel's own days (OQ-48) are rows of
// `public_holidays`, added, renamed and switched off or on by who holds `time.settings_unit` there, never deleted.
// Own days are information only: they reduce nothing. Lock order: the day's row.
import { isUniqueViolation, violatedConstraint } from '../../db/conflicts';
import { withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { dateOnly, dayOf } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { isUuid } from '../../platform/lists';
import { authorize, unitsWhere } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { sameIdAgain } from '../../platform/same-id';
import { hasHolidayRules, statutoryHolidays, statutoryHolidaysBetween, type StatutoryHolidayKey } from './holidays';

const RIGHT = 'time.settings_unit';
const NAME_MAX = 100;

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const conflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);

export interface HotelHoliday {
  id: string;
  date: string;
  name: string;
  halfDay: boolean;
  switchedOff: boolean;
  version: number;
}

export interface HolidayYear {
  unitId: string;
  year: number;
  /** The hotel's federal state (ISO 3166-2), and whether the portal knows its holidays. */
  region: string | null;
  rulesKnown: boolean;
  statutory: { date: string; key: StatutoryHolidayKey }[];
  /** The hotel's own days of the year, switched-off ones included. */
  own: HotelHoliday[];
}

/** T-45: one day of a hotel's calendar, for the roster's grids. */
export type HolidayInCalendar =
  | { date: string; kind: 'STATUTORY'; key: StatutoryHolidayKey; region: string }
  | { date: string; kind: 'HOTEL'; id: string; name: string; halfDay: boolean };

export interface HolidayInput {
  date: string;
  name: string;
  halfDay: boolean;
}

function viewOf(row: {
  id: string;
  holidayDate: Date;
  name: string;
  halfDay: boolean;
  switchedOffAt: Date | null;
  version: number;
}): HotelHoliday {
  return {
    id: row.id,
    date: dayOf(row.holidayDate),
    name: row.name,
    halfDay: row.halfDay,
    switchedOff: row.switchedOffAt !== null,
    version: row.version,
  };
}

async function regionOf(tx: Tx, unitId: string): Promise<string | null> {
  const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { federalState: true } });
  if (!unit) throw notFound();
  return unit.federalState;
}

function checkInput(input: HolidayInput): { date: string; name: string; halfDay: boolean } {
  const date = typeof input.date === 'string' ? input.date : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || dayOf(dateOnly(date)) !== date)
    throw invalid('date', 'date.invalid', 'A day as YYYY-MM-DD');
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length < 1 || name.length > NAME_MAX) throw invalid('name', 'name.length', `1 to ${NAME_MAX} characters`);
  if (typeof input.halfDay !== 'boolean') throw invalid('halfDay', 'halfDay.invalid', 'Yes or no');
  return { date, name, halfDay: input.halfDay };
}

/** T-44: a hotel's own day is never on one of its statutory holidays. */
function assertNotStatutory(region: string | null, date: string): void {
  if (statutoryHolidays(region, Number(date.slice(0, 4))).some((h) => h.date === date))
    throw invalid('date', 'date.statutory', 'This day is a statutory holiday there already');
}

/** Two own days on one date: the database's unique key answers as the read would. */
function sameDate(error: unknown): never {
  if (isUniqueViolation(error) && violatedConstraint(error).includes('public_holidays_unit_date_key'))
    throw invalid('date', 'date.taken', 'The hotel has a day of its own on this date');
  throw error;
}

/** ADM-18's card: the statutory days of the year and the hotel's own, for who holds the right there. */
export async function hotelHolidays(ctx: AuthContext, unitId: string, year: number): Promise<HolidayYear> {
  if (!isUuid(unitId)) throw notFound();
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw invalid('year', 'year.invalid', '2000 to 2100');
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, RIGHT, { unitId, access: 'read', hotelOnly: true });
    const region = await regionOf(tx, unitId);
    const own = await tx.publicHoliday.findMany({
      where: { unitId, holidayDate: { gte: dateOnly(`${year}-01-01`), lte: dateOnly(`${year}-12-31`) } },
      orderBy: { holidayDate: 'asc' },
    });
    return {
      unitId,
      year,
      region,
      rulesKnown: hasHolidayRules(region),
      statutory: statutoryHolidays(region, year),
      own: own.map(viewOf),
    };
  });
}

async function holidayOf(tx: Tx, id: string): Promise<HotelHoliday | null> {
  const row = await tx.publicHoliday.findUnique({ where: { id } });
  return row ? viewOf(row) : null;
}

/** T-44: adds a day of the hotel's own; the same id again answers the day (X-19). */
export async function addHotelHoliday(ctx: AuthContext, id: string, input: HolidayInput & { unitId: string }): Promise<HotelHoliday> {
  if (!isUuid(id) || !isUuid(input.unitId)) throw notFound();
  const day = checkInput(input);
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, RIGHT, { unitId: input.unitId, access: 'write', hotelOnly: true });
    const done = await tx.publicHoliday.findUnique({ where: { id } });
    if (done) {
      if (done.unitId !== input.unitId) throw notFound();
      return viewOf(done);
    }
    assertNotStatutory(await regionOf(tx, input.unitId), day.date);
    const row = await tx.publicHoliday
      .create({
        data: {
          id,
          unitId: input.unitId,
          holidayDate: dateOnly(day.date),
          name: day.name,
          halfDay: day.halfDay,
          createdById: ctx.principal.userId,
          createdAt: ctx.now,
          updatedById: ctx.principal.userId,
          updatedAt: ctx.now,
        },
      })
      .catch(sameDate);
    await writeAudit(tx, actorOf(ctx, input.unitId), {
      unitId: input.unitId,
      module: 'time',
      entityType: 'PublicHoliday',
      entityId: id,
      action: 'CREATE',
      changes: [
        { field: 'date', old: null, new: day.date },
        { field: 'name', old: null, new: day.name },
        { field: 'halfDay', old: null, new: day.halfDay },
      ],
    });
    return viewOf(row);
  }).catch((error: unknown) =>
    sameIdAgain(error, async () => {
      const found = await withScope(scopeOf(ctx), (tx) => holidayOf(tx, id));
      return found;
    }),
  );
}

/** The day under its row lock, after the right in its hotel (a day of a hotel the reader cannot see: not found). */
async function lockedHoliday(tx: Tx, ctx: AuthContext, id: string) {
  if (!isUuid(id)) throw notFound();
  const seen = await tx.publicHoliday.findUnique({ where: { id }, select: { unitId: true } });
  if (!seen) throw notFound();
  await authorize(tx, ctx, RIGHT, { unitId: seen.unitId, access: 'write', hotelOnly: true });
  await tx.$queryRaw`SELECT 1 AS locked FROM public_holidays WHERE id = ${id}::uuid FOR UPDATE`;
  return tx.publicHoliday.findUniqueOrThrow({ where: { id } });
}

/** T-44: renames a day, moves it, makes it a half day or a whole one; with its version. */
export async function updateHotelHoliday(ctx: AuthContext, id: string, input: HolidayInput & { version: number }): Promise<HotelHoliday> {
  const day = checkInput(input);
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await lockedHoliday(tx, ctx, id);
    if (row.version !== input.version) throw conflict();
    const before = viewOf(row);
    const changes = (
      [
        ['date', before.date, day.date],
        ['name', before.name, day.name],
        ['halfDay', before.halfDay, day.halfDay],
      ] as const
    )
      .filter(([, old, value]) => old !== value)
      .map(([field, old, value]) => ({ field, old, new: value }));
    if (changes.length === 0) return before;
    if (day.date !== before.date) assertNotStatutory(await regionOf(tx, row.unitId), day.date);
    const updated = await tx.publicHoliday
      .update({
        where: { id },
        data: {
          holidayDate: dateOnly(day.date),
          name: day.name,
          halfDay: day.halfDay,
          updatedById: ctx.principal.userId,
          updatedAt: ctx.now,
          version: { increment: 1 },
        },
      })
      .catch(sameDate);
    await writeAudit(tx, actorOf(ctx, row.unitId), {
      unitId: row.unitId,
      module: 'time',
      entityType: 'PublicHoliday',
      entityId: id,
      action: 'UPDATE',
      changes,
    });
    return viewOf(updated);
  });
}

/** T-44: switches a day off or on again; the same state twice answers the day as it is. */
export async function switchHotelHoliday(ctx: AuthContext, id: string, input: { on: boolean; version: number }): Promise<HotelHoliday> {
  if (typeof input.on !== 'boolean') throw invalid('on', 'on.invalid', 'Yes or no');
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await lockedHoliday(tx, ctx, id);
    if (row.version !== input.version) throw conflict();
    if ((row.switchedOffAt === null) === input.on) return viewOf(row);
    const updated = await tx.publicHoliday.update({
      where: { id },
      data: {
        switchedOffAt: input.on ? null : ctx.now,
        switchedOffById: input.on ? null : ctx.principal.userId,
        updatedById: ctx.principal.userId,
        updatedAt: ctx.now,
        version: { increment: 1 },
      },
    });
    await writeAudit(tx, actorOf(ctx, row.unitId), {
      unitId: row.unitId,
      module: 'time',
      entityType: 'PublicHoliday',
      entityId: id,
      action: 'STATUS_CHANGE',
      changes: [{ field: 'switchedOn', old: !input.on, new: input.on }],
    });
    return viewOf(updated);
  });
}

/**
 * T-45: the holidays of a hotel between two days (both included), statutory and its own (switched-off ones left
 * out), in date order, for the roster's grid, its print view, the head's draft and "Mein Dienstplan". The caller has
 * checked who may read the hotel's roster; a hotel the scope hides has none.
 */
export async function holidaysIn(tx: Tx, unitId: string, from: string, to: string): Promise<HolidayInCalendar[]> {
  const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { federalState: true } });
  if (!unit) return [];
  const region = unit.federalState;
  const own = await tx.publicHoliday.findMany({
    where: { unitId, switchedOffAt: null, holidayDate: { gte: dateOnly(from), lte: dateOnly(to) } },
    orderBy: { holidayDate: 'asc' },
  });
  const days: HolidayInCalendar[] = [
    ...statutoryHolidaysBetween(region, from, to).map((h) => ({
      date: h.date,
      kind: 'STATUTORY' as const,
      key: h.key,
      region: region as string,
    })),
    ...own.map((row) => ({ date: dayOf(row.holidayDate), kind: 'HOTEL' as const, id: row.id, name: row.name, halfDay: row.halfDay })),
  ];
  return days.sort((a, b) => a.date.localeCompare(b.date));
}

/** The roster's rights: who sees a hotel's roster grid (published, the draft, the planner's, the print) sees its holidays. */
const ROSTER_READS = ['roster.view_published', 'roster.view_draft', 'roster.edit', 'roster.export_pdf'] as const;

/**
 * T-45 (slice 4c-3): the holidays of the roster's grids (ADM-02, the print view, the head's draft, "Mein Dienstplan"),
 * per hotel, between two days. Cut by the hotels where the reader holds a roster right (X-18); a hotel outside them,
 * or an unknown id, gives nothing. The roster module does not read the time module: the pages ask for both.
 */
export async function rosterHolidays(
  ctx: AuthContext,
  unitIds: readonly string[],
  from: string,
  to: string,
): Promise<Record<string, HolidayInCalendar[]>> {
  const allowed = new Set(ROSTER_READS.flatMap((right) => unitsWhere(ctx, right).unitIds));
  const asked = [...new Set(unitIds)].filter((id) => isUuid(id) && allowed.has(id));
  if (asked.length === 0 || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return {};
  return withScope(scopeOf(ctx), async (tx) => {
    const out: Record<string, HolidayInCalendar[]> = {};
    for (const unitId of asked) out[unitId] = await holidaysIn(tx, unitId, from, to);
    return out;
  });
}
