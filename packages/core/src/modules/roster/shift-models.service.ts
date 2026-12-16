// Shift models (build step 5, part 1; docs/plans/roster.md, decision 9; TIME-08, TIME-10, PLAT-64): the values of
// the master list `shift-model`, each with its times in `shift_models` (a side table, like working-time models).
// The list, its names and a hotel's own models are master data (created on SA-08 or ADM-79, or from ADM-05 through
// the same route); this file keeps the times. A shift copies a model's times and name when it is made, so a
// changed model changes no shift by itself (applying it to drafts comes in part 3).
import { withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDayTime, berlinTime, nextDay } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { isUuid } from '../../platform/lists';
import { lockMasterList } from '../../platform/locks';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';

export const SHIFT_MODEL_LIST = 'shift-model';
export const SHIFT_COLOURS = ['blue', 'teal', 'green', 'violet', 'amber', 'rose', 'grey'] as const;
export type ShiftColour = (typeof SHIFT_COLOURS)[number];

const MODELS = 'roster.shift_models_manage';
const EDIT = 'roster.edit';
const CENTRAL = 'admin.master_data_central';
const LOCAL = 'admin.master_data_local';
/** "HH:MM", 00:00 to 23:59. */
export const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);

export interface ShiftModelValues {
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
  colour: ShiftColour;
  /** A hotel's own model only: the department a new shift of this model starts in. */
  defaultUnitDepartmentId: string | null;
  /** Free parameters of a model (TIME-08 "name, times and parameters"): a few named texts. */
  parameters: Record<string, string>;
}

export interface ShiftModelOption extends ShiftModelValues {
  id: string;
  label: string;
  labelEn: string | null;
  /** A hotel's own model; a central one is used as it is (PLAT-64). */
  local: boolean;
  active: boolean;
  /** False while no times were entered: such a model cannot be chosen for a shift. */
  hasValues: boolean;
  /** 0 while no times were entered. */
  version: number;
}

const english = (labels: unknown): string | null => {
  const value = (labels as { en?: unknown } | null)?.en;
  return typeof value === 'string' && value.trim() ? value : null;
};

/** Minutes from start to end, across midnight when the shift ends the next day. */
export function minutesOf(startTime: string, endTime: string, endsNextDay: boolean): number {
  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);
  return (eh as number) * 60 + (em as number) + (endsNextDay ? 1440 : 0) - ((sh as number) * 60 + (sm as number));
}

/** Review 08, F-14 (DT-1): whether a clock time exists on a day in Berlin (not 02:00 to 02:59 on the last Sunday of March). */
export function existsOn(day: string, time: string): boolean {
  return berlinTime(berlinDayTime(day, time)) === time;
}

/**
 * Review 08, F-14: the moment a clock time stands for on a Berlin day. A time the clock jumps over (spring) counts from
 * the first minute after the jump, so an end never falls before its start; a time that happens twice is its first
 * (`berlinDayTime`, since review 09 F-05).
 */
export function momentOf(day: string, time: string): Date {
  if (existsOn(day, time)) return berlinDayTime(day, time);
  const [h, m] = time.split(':').map(Number);
  let minutes = (h ?? 0) * 60 + (m ?? 0);
  for (let step = 0; step < 180; step += 1) {
    minutes += 1;
    const next = `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    if (existsOn(day, next)) return berlinDayTime(day, next);
  }
  return berlinDayTime(day, time);
}

/**
 * Review 08, F-14: the real minutes of a shift on its day in Berlin, so a night shift across a clock change counts 420
 * or 540. A time in the hour that happens twice (October) is its first occurrence, as `plannedTimes` takes it.
 */
export function shiftMinutes(day: string, startTime: string, endTime: string, endsNextDay: boolean): number {
  const start = momentOf(day, startTime).getTime();
  const end = momentOf(endsNextDay ? nextDay(day) : day, endTime).getTime();
  return Math.round((end - start) / 60_000);
}

/** The times rule shared by models and shifts (R-4): whole minutes; an end before the start needs the next day. */
export function checkTimes(startTime: unknown, endTime: unknown, endsNextDay: unknown): void {
  if (typeof startTime !== 'string' || !TIME.test(startTime)) throw invalid('startTime', 'invalid', 'A time HH:MM');
  if (typeof endTime !== 'string' || !TIME.test(endTime)) throw invalid('endTime', 'invalid', 'A time HH:MM');
  if (endsNextDay !== true && endsNextDay !== false) throw invalid('endsNextDay', 'invalid', 'Yes or no');
  const minutes = minutesOf(startTime, endTime, endsNextDay);
  if (!endsNextDay && minutes <= 0) throw invalid('endTime', 'before_start', 'After the start, or ends the next day');
  if (minutes <= 0 || minutes > 1440) throw invalid('endTime', 'too_long', 'At most 24 hours');
}

type ModelRow = {
  id: string;
  label: string;
  labels: unknown;
  unitId: string | null;
  active: boolean;
  shiftModel: {
    startTime: string;
    endTime: string;
    endsNextDay: boolean;
    colour: string;
    defaultUnitDepartmentId: string | null;
    parameters: unknown;
    version: number;
  } | null;
};

const optionOf = (row: ModelRow): ShiftModelOption => ({
  id: row.id,
  label: row.label,
  labelEn: english(row.labels),
  local: row.unitId !== null,
  active: row.active,
  hasValues: row.shiftModel !== null,
  version: row.shiftModel?.version ?? 0,
  startTime: row.shiftModel?.startTime ?? '',
  endTime: row.shiftModel?.endTime ?? '',
  endsNextDay: row.shiftModel?.endsNextDay ?? false,
  colour: (row.shiftModel?.colour ?? 'grey') as ShiftColour,
  defaultUnitDepartmentId: row.shiftModel?.defaultUnitDepartmentId ?? null,
  parameters: (row.shiftModel?.parameters ?? {}) as Record<string, string>,
});

const modelSelect = {
  id: true,
  label: true,
  labels: true,
  unitId: true,
  active: true,
  shiftModel: {
    select: {
      startTime: true,
      endTime: true,
      endsNextDay: true,
      colour: true,
      defaultUnitDepartmentId: true,
      parameters: true,
      version: true,
    },
  },
} as const;

/** The models of a hotel: central values and the hotel's own, active ones first; `usable` only those with times. */
export async function shiftModelsFor(
  tx: Tx,
  unitId: string,
  options: { usable?: boolean; inactive?: boolean } = {},
): Promise<ShiftModelOption[]> {
  const rows = await tx.masterValue.findMany({
    where: { listKey: SHIFT_MODEL_LIST, ...(options.inactive ? {} : { active: true }), OR: [{ unitId: null }, { unitId }] },
    orderBy: [{ active: 'desc' }, { sortOrder: 'asc' }, { label: 'asc' }, { id: 'asc' }],
    select: modelSelect,
  });
  const all = rows.map(optionOf);
  return options.usable ? all.filter((model) => model.hasValues && model.active) : all;
}

export interface ShiftModelList {
  unitId: string;
  models: ShiftModelOption[];
  /** The hotel's departments, for a model's default department. */
  departments: { id: string; name: string }[];
  may: {
    /** Add a model of the hotel's own (a value of the list in the hotel: `admin.master_data_local`). */
    add: boolean;
    /** Change the times of the hotel's own models. */
    editLocal: boolean;
    /** Change the times of central models (who keeps the central lists). */
    editCentral: boolean;
    /** Part 3: apply a changed model to draft shifts (who plans the roster, R-14). */
    apply: boolean;
  };
}

/** ADM-05: the shift models of a hotel, for who keeps them or plans the roster there (R-1). */
export async function listShiftModels(ctx: AuthContext, unitId: string, options: { inactive?: boolean } = {}): Promise<ShiftModelList> {
  if (!isUuid(unitId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const editLocal = await can(tx, ctx, MODELS, { unitId, access: 'write' });
    if (!editLocal) await authorize(tx, ctx, EDIT, { unitId, access: 'read' });
    const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { id: true } });
    if (!unit) throw notFound();
    const departments = await tx.unitDepartment.findMany({
      where: { unitId, active: true },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: { id: true, department: { select: { name: true } } },
    });
    return {
      unitId,
      models: await shiftModelsFor(tx, unitId, { inactive: options.inactive }),
      departments: departments.map((row) => ({ id: row.id, name: row.department.name })),
      may: {
        add: await can(tx, ctx, LOCAL, { unitId, access: 'write' }),
        editLocal,
        editCentral: await can(tx, ctx, CENTRAL, { unitId: null, access: 'write' }),
        apply: !ctx.viewAs && (await can(tx, ctx, EDIT, { unitId, access: 'write' })),
      },
    };
  });
}

const sameValues = (a: ShiftModelValues, b: ShiftModelValues) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Sets the times of a model (R-1): a hotel's own with `roster.shift_models_manage` there, a central one with
 * `admin.master_data_central`. A model's first times have version 0; later ones the version read. The history
 * is the master value's own.
 */
export async function setShiftModelValues(
  ctx: AuthContext,
  valueId: string,
  input: ShiftModelValues & { version: number },
): Promise<ShiftModelOption> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(valueId)) throw notFound();
  checkTimes(input.startTime, input.endTime, input.endsNextDay);
  if (!(SHIFT_COLOURS as readonly string[]).includes(input.colour)) throw invalid('colour', 'invalid', 'A colour of the list');
  const parameters = input.parameters ?? {};
  const entries = Object.entries(parameters);
  if (
    entries.length > 10 ||
    entries.some(([key, value]) => !key.trim() || key.length > 40 || typeof value !== 'string' || value.length > 200)
  )
    throw invalid('parameters', 'invalid', 'Up to 10 named texts');
  return withScope(scopeOf(ctx), async (tx) => {
    await lockMasterList(tx, SHIFT_MODEL_LIST, 'shared');
    const value = await tx.masterValue.findUnique({ where: { id: valueId }, select: { listKey: true, unitId: true } });
    if (!value || value.listKey !== SHIFT_MODEL_LIST) throw notFound();
    if (value.unitId === null) {
      const info = ctx.grants.group.get(CENTRAL);
      if (!info || info.missing.length > 0 || info.scopes.length === 0)
        throw new AppError('PERMISSION_DENIED', 403, 'Central shift models are kept by Central.');
    } else {
      await authorize(tx, ctx, MODELS, { unitId: value.unitId, access: 'write' });
    }
    const defaultUnitDepartmentId = input.defaultUnitDepartmentId ?? null;
    if (defaultUnitDepartmentId !== null) {
      if (value.unitId === null) throw invalid('defaultUnitDepartmentId', 'central', 'Only a hotel model has a department');
      const department = isUuid(defaultUnitDepartmentId)
        ? await tx.unitDepartment.findFirst({
            where: { id: defaultUnitDepartmentId, unitId: value.unitId, active: true },
            select: { id: true },
          })
        : null;
      if (!department) throw invalid('defaultUnitDepartmentId', 'not_in_hotel', 'A department of this hotel');
    }
    // The value's row is locked (the model's row may not exist yet), so two first saves give one model.
    await tx.$queryRaw`SELECT 1 AS locked FROM master_values WHERE id = ${valueId}::uuid FOR UPDATE`;
    const before = await tx.shiftModel.findUnique({ where: { valueId } });
    if ((before?.version ?? 0) !== input.version) throw new AppError('VERSION_CONFLICT', 409, 'The model was changed meanwhile.');
    const next: ShiftModelValues = {
      startTime: input.startTime,
      endTime: input.endTime,
      endsNextDay: input.endsNextDay,
      colour: input.colour,
      defaultUnitDepartmentId,
      parameters,
    };
    const old: ShiftModelValues | null = before
      ? {
          startTime: before.startTime,
          endTime: before.endTime,
          endsNextDay: before.endsNextDay,
          colour: before.colour as ShiftColour,
          defaultUnitDepartmentId: before.defaultUnitDepartmentId,
          parameters: before.parameters as Record<string, string>,
        }
      : null;
    if (!old || !sameValues(old, next)) {
      const data = { ...next, updatedById: ctx.principal.userId };
      if (before) await tx.shiftModel.update({ where: { valueId }, data: { ...data, version: { increment: 1 } } });
      else await tx.shiftModel.create({ data: { valueId, ...data } });
      await writeAudit(tx, actorOf(ctx, value.unitId), {
        unitId: value.unitId,
        module: 'roster',
        entityType: 'MasterValue',
        entityId: valueId,
        action: before ? 'UPDATE' : 'CREATE',
        changes: [
          { field: 'shiftTimes', old: old ? timesText(old) : null, new: timesText(next) },
          ...(old?.colour !== next.colour ? [{ field: 'colour', old: old?.colour ?? null, new: next.colour }] : []),
          ...(old?.defaultUnitDepartmentId !== next.defaultUnitDepartmentId
            ? [{ field: 'defaultDepartment', old: old?.defaultUnitDepartmentId ?? null, new: next.defaultUnitDepartmentId }]
            : []),
          ...(JSON.stringify(old?.parameters ?? {}) !== JSON.stringify(next.parameters)
            ? [{ field: 'parameters', old: old ? JSON.stringify(old.parameters) : null, new: JSON.stringify(next.parameters) }]
            : []),
        ].filter((change) => change.old !== change.new),
      });
    }
    const row = await tx.masterValue.findUniqueOrThrow({ where: { id: valueId }, select: modelSelect });
    return optionOf(row);
  });
}

export const timesText = (values: Pick<ShiftModelValues, 'startTime' | 'endTime' | 'endsNextDay'>) =>
  `${values.startTime}–${values.endTime}${values.endsNextDay ? ' (+1)' : ''}`;
