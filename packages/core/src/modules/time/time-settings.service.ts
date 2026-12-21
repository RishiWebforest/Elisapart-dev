// Build step 6, part 4, slice 4a-2 (docs/plans/time-clock-part4.md, rules T-46 to T-48; decisions 8 to 10): the hotel's
// cards on ADM-18 (holidays, models in use, the confirmation deadline, home-office permission) for who holds
// `time.settings_unit` there, and SA-20's central time and roster standards for who holds `time.standards_central`.
// Home office is the individual right `time.clock_home_office` for the hotel, given and taken away through the rights
// engine's own grant (`grantUnitRightTx`, `revokeUnitRightTx`: its rules, history and message). The deadline is two
// settings a hotel may only make stricter; it applies from the next publication (a publication keeps its own).
import { withScope, type Tx } from '../../db/scope';
import { grantUnitRightTx, revokeUnitRightTx, unitRightGrants } from '../access/granting.service';
import { berlinDate, dateOnly } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { newId } from '../../platform/ids';
import { isUuid } from '../../platform/lists';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { ROSTER_SETTINGS, TIME_CLOCK_SETTINGS } from '../../platform/settings/catalogue';
import type { OverridePolicy, SettingDefinition } from '../../platform/settings/definition';
import { getSetting, setSetting } from '../../platform/settings/settings.service';
import { visibleAssignments } from '../hr/employees.service';
import { hotelHolidays, type HolidayYear } from './holidays.service';
import type { DeadlineMode } from '../roster/publication.service';
import { publishedShifts } from './shifts';

const UNIT_RIGHT = 'time.settings_unit';
const CENTRAL_RIGHT = 'time.standards_central';
const HOME_OFFICE = 'time.clock_home_office';
const REASON_MAX = 500;

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);

export interface Deadline {
  mode: DeadlineMode;
  /** Used with HOURS_BEFORE_SHIFT. */
  hours: number;
}

export interface DeadlineCard {
  central: Deadline;
  /** The hotel's own values where it set one that still counts; null where it follows Central. */
  hotel: Deadline | null;
  /** What the next publication takes as its default. */
  effective: Deadline;
}

export interface ModelInUse {
  valueId: string;
  name: string;
  weeklyMinutes: number;
  workdaysPerWeek: number;
  defaultAnnualLeaveDays: number;
  /** The hotel's people whose current terms name the model. */
  people: number;
}

export interface HomeOfficeLine {
  employeeId: string;
  firstName: string;
  lastName: string;
  /** The person's account; without one there is no own phone to clock from. */
  hasAccount: boolean;
  /** Since when the hotel allows home office (the grant's start), or null. */
  allowedSince: Date | null;
  /** Home-office shifts of the person in the hotel still published from today (T-46). */
  publishedHomeOfficeShifts: number;
}

export interface HotelTimeSettings {
  unitId: string;
  holidays: HolidayYear;
  models: ModelInUse[];
  deadline: DeadlineCard;
  homeOffice: HomeOfficeLine[];
  may: { edit: boolean };
}

async function deadlineIn(tx: Tx, unitId: string | null, at: Date): Promise<Deadline> {
  const options = unitId ? { unitId, at } : { at };
  return {
    mode: await getSetting(tx, ROSTER_SETTINGS.deadlineMode, options),
    hours: await getSetting(tx, ROSTER_SETTINGS.deadlineHours, options),
  };
}

async function deadlineCard(tx: Tx, unitId: string, at: Date): Promise<DeadlineCard> {
  const central = await deadlineIn(tx, null, at);
  const effective = await deadlineIn(tx, unitId, at);
  const own = effective.mode !== central.mode || effective.hours !== central.hours;
  return { central, hotel: own ? effective : null, effective };
}

/** The hotel's people today (a running assignment, not deactivated), as far as the reader sees them (E-1). */
async function peopleOf(tx: Tx, ctx: AuthContext, unitId: string) {
  const { visible } = await visibleAssignments(tx, ctx, [unitId]);
  const today = dateOnly(berlinDate(ctx.now));
  const here = { unitId, effectiveFrom: { lte: today }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: today } }] };
  return tx.employee.findMany({
    where: { lifecycleStatus: { not: 'DEACTIVATED' }, assignments: { some: { AND: [visible, here] } } },
    select: { id: true, firstName: true, lastName: true, user: { select: { id: true, status: true } } },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
  });
}

async function modelsIn(tx: Tx, ctx: AuthContext, unitId: string): Promise<ModelInUse[]> {
  const people = await peopleOf(tx, ctx, unitId);
  if (people.length === 0) return [];
  const today = dateOnly(berlinDate(ctx.now));
  const terms = await tx.employeeTerms.findMany({
    where: {
      employeeId: { in: people.map((p) => p.id) },
      effectiveFrom: { lte: today },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: today } }],
    },
    select: { employeeId: true, workingTimeModelId: true },
  });
  const counts = new Map<string, Set<string>>();
  for (const row of terms) counts.set(row.workingTimeModelId, (counts.get(row.workingTimeModelId) ?? new Set()).add(row.employeeId));
  if (counts.size === 0) return [];
  const models = await tx.workingTimeModel.findMany({
    where: { valueId: { in: [...counts.keys()] } },
    select: {
      valueId: true,
      weeklyMinutes: true,
      workdaysPerWeek: true,
      defaultAnnualLeaveDays: true,
      value: { select: { label: true } },
    },
  });
  return models
    .map((m) => ({
      valueId: m.valueId,
      name: m.value.label,
      weeklyMinutes: m.weeklyMinutes,
      workdaysPerWeek: Number(m.workdaysPerWeek),
      defaultAnnualLeaveDays: Number(m.defaultAnnualLeaveDays),
      people: counts.get(m.valueId)?.size ?? 0,
    }))
    .sort((a, b) => b.people - a.people || a.name.localeCompare(b.name, 'de'));
}

async function homeOfficeLines(tx: Tx, ctx: AuthContext, unitId: string, only?: string): Promise<HomeOfficeLine[]> {
  const people = (await peopleOf(tx, ctx, unitId)).filter((p) => !only || p.id === only);
  const userIds = people.flatMap((p) => (p.user ? [p.user.id] : []));
  const grants = await unitRightGrants(tx, userIds, HOME_OFFICE, unitId, ctx.now);
  const since = new Map<string, Date>();
  for (const grant of grants) if (!since.has(grant.userId)) since.set(grant.userId, grant.validFrom);
  const today = berlinDate(ctx.now);
  const shifts = (
    await publishedShifts(tx, { unitIds: [unitId], employeeIds: people.map((p) => p.id), days: { from: today, to: '9999-12-31' } })
  ).filter((s) => s.isHomeOffice && s.endAt > ctx.now);
  return people.map((p) => ({
    employeeId: p.id,
    firstName: p.firstName,
    lastName: p.lastName,
    hasAccount: p.user !== null && p.user.status !== 'DEACTIVATED',
    allowedSince: p.user ? (since.get(p.user.id) ?? null) : null,
    publishedHomeOfficeShifts: shifts.filter((s) => s.employeeId === p.id).length,
  }));
}

/** ADM-18's hotel cards: the holidays of the year, the models in use, the deadline and home office. */
export async function hotelTimeSettings(ctx: AuthContext, unitId: string, year: number): Promise<HotelTimeSettings> {
  if (!isUuid(unitId)) throw notFound();
  const holidays = await hotelHolidays(ctx, unitId, year);
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, UNIT_RIGHT, { unitId, access: 'read', hotelOnly: true });
    return {
      unitId,
      holidays,
      models: await modelsIn(tx, ctx, unitId),
      deadline: await deadlineCard(tx, unitId, ctx.now),
      homeOffice: await homeOfficeLines(tx, ctx, unitId),
      may: { edit: !ctx.viewAs && (await can(tx, ctx, UNIT_RIGHT, { unitId, access: 'write' })) },
    };
  });
}

/**
 * T-46 (D-8, TIME-17): gives or takes away a person's home-office permission in the hotel, from now; taking it away
 * needs a reason. Only for someone who works there with an account. Published home-office shifts stay; clocking from
 * home then refuses (T-12), and the line says how many are still published. The same state twice answers the line.
 */
export async function setHomeOffice(
  ctx: AuthContext,
  employeeId: string,
  input: { unitId: string; allowed: boolean; reason?: string },
): Promise<HomeOfficeLine> {
  if (!isUuid(employeeId) || !isUuid(input.unitId)) throw notFound();
  if (typeof input.allowed !== 'boolean') throw invalid('allowed', 'allowed.invalid', 'Yes or no');
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length > REASON_MAX) throw invalid('reason', 'reason.length', `At most ${REASON_MAX} characters`);
  if (!input.allowed && !reason) throw new AppError('REASON_REQUIRED', 422, 'Taking home office away needs a reason.');
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, UNIT_RIGHT, { unitId: input.unitId, access: 'write', hotelOnly: true });
    const [line] = await homeOfficeLines(tx, ctx, input.unitId, employeeId);
    if (!line) throw notFound();
    const account = await tx.user.findFirst({ where: { employeeId }, select: { id: true, status: true } });
    if (!account || account.status === 'DEACTIVATED') throw new AppError('INVALID_STATE', 409, 'The person has no account to clock from.');
    if (input.allowed && line.allowedSince === null)
      await grantUnitRightTx(tx, ctx, account.id, newId(), {
        permissionKey: HOME_OFFICE,
        unitId: input.unitId,
        ...(reason ? { reason } : {}),
      });
    if (!input.allowed && line.allowedSince !== null)
      await revokeUnitRightTx(tx, ctx, account.id, { permissionKey: HOME_OFFICE, unitId: input.unitId, reason });
    const [after] = await homeOfficeLines(tx, ctx, input.unitId, employeeId);
    if (!after) throw notFound();
    return after;
  });
}

/**
 * T-47 (D-9, OQ-47): the hotel's confirmation deadline, stricter than Central's only, or back to Central's (`central`).
 * From the next publication; deadlines already running stay (each publication keeps its own).
 */
export async function setHotelDeadline(
  ctx: AuthContext,
  input: { unitId: string; mode?: DeadlineMode; hours?: number | null; central?: boolean },
): Promise<DeadlineCard> {
  if (!isUuid(input.unitId)) throw notFound();
  const toCentral = input.central === true;
  if (!toCentral && input.mode !== 'BEFORE_SHIFT_START' && input.mode !== 'HOURS_BEFORE_SHIFT')
    throw invalid('mode', 'mode.unknown', 'Before the shift starts, or hours before it');
  if (!toCentral && input.mode === 'HOURS_BEFORE_SHIFT' && (typeof input.hours !== 'number' || !Number.isInteger(input.hours)))
    throw invalid('hours', 'hours.required', 'A whole number of hours');
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, UNIT_RIGHT, { unitId: input.unitId, access: 'write', hotelOnly: true });
    const actor = actorOf(ctx, input.unitId);
    const options = { unitId: input.unitId, effectiveFrom: ctx.now };
    if (toCentral) {
      await setSetting(tx, actor, ROSTER_SETTINGS.deadlineMode, null, options);
      await setSetting(tx, actor, ROSTER_SETTINGS.deadlineHours, null, options);
    } else {
      await setSetting(tx, actor, ROSTER_SETTINGS.deadlineMode, input.mode as DeadlineMode, options);
      // "Before the shift starts" uses no hours: the hotel's hours go back to Central's.
      await setSetting(
        tx,
        actor,
        ROSTER_SETTINGS.deadlineHours,
        input.mode === 'HOURS_BEFORE_SHIFT' ? (input.hours as number) : null,
        options,
      );
    }
    return deadlineCard(tx, input.unitId, ctx.now);
  });
}

export interface StandardSetting {
  key: string;
  value: unknown;
  default: unknown;
  policy: OverridePolicy;
  /** For a number: its bounds; for a choice: its options. */
  min: number | null;
  max: number | null;
  options: readonly string[] | null;
  /**
   * Hotels with a value of their own that counts now. `invalid`: the hotel's stored value is outside today's bounds
   * (review 10's migration brought such rows inside them; reading one fails), listed with its stored value so that
   * it can be set again, without stopping the page.
   */
  hotels: { unitId: string; name: string; value: unknown; invalid?: true }[];
}

export interface TimeStandards {
  roster: StandardSetting[];
  timeTracking: StandardSetting[];
  may: { edit: boolean };
}

function boundsOf(definition: SettingDefinition<unknown>): Pick<StandardSetting, 'min' | 'max' | 'options'> {
  const schema = definition.schema as unknown as { minValue?: number | null; maxValue?: number | null; options?: readonly string[] };
  return {
    min: typeof schema.minValue === 'number' ? schema.minValue : null,
    max: typeof schema.maxValue === 'number' ? schema.maxValue : null,
    options: Array.isArray(schema.options) ? schema.options : null,
  };
}

async function standardOf(
  tx: Tx,
  definition: SettingDefinition<unknown>,
  units: { id: string; name: string }[],
  at: Date,
): Promise<StandardSetting> {
  const value = await getSetting(tx, definition, { at });
  const hotels: StandardSetting['hotels'] = [];
  if (definition.overridePolicy !== 'CENTRAL_ONLY')
    for (const unit of units) {
      const row = await tx.setting.findFirst({
        where: { key: definition.key, unitId: unit.id, effectiveFrom: { lte: at } },
        orderBy: { effectiveFrom: 'desc' },
        select: { value: true },
      });
      if (!row || row.value === null) continue;
      if (!definition.schema.safeParse(row.value).success) {
        hotels.push({ unitId: unit.id, name: unit.name, value: row.value, invalid: true });
        continue;
      }
      const own = await getSetting(tx, definition, { unitId: unit.id, at });
      if (JSON.stringify(own) !== JSON.stringify(value)) hotels.push({ unitId: unit.id, name: unit.name, value: own });
    }
  return { key: definition.key, value, default: definition.default, policy: definition.overridePolicy, ...boundsOf(definition), hotels };
}

/**
 * T-48 (D-10): SA-20's cards Roster and Time tracking: each central value with its bounds, whether a hotel may set its
 * own (any value, or only stricter: P4-7), and every hotel whose own value counts now. Saved through
 * `PUT /admin/settings/:key`.
 */
export async function timeStandards(ctx: AuthContext): Promise<TimeStandards> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, CENTRAL_RIGHT, { unitId: null, access: 'read' });
    const units = await tx.unit.findMany({
      where: { type: 'HOTEL', status: { not: 'ARCHIVED' } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    const roster: StandardSetting[] = [];
    for (const definition of Object.values(ROSTER_SETTINGS))
      roster.push(await standardOf(tx, definition as SettingDefinition<unknown>, units, ctx.now));
    const timeTracking: StandardSetting[] = [];
    for (const definition of Object.values(TIME_CLOCK_SETTINGS))
      timeTracking.push(await standardOf(tx, definition as SettingDefinition<unknown>, units, ctx.now));
    return {
      roster,
      timeTracking,
      may: { edit: !ctx.viewAs && (await can(tx, ctx, 'admin.settings_central', { unitId: null, access: 'write' })) },
    };
  });
}
