// Working-time models (build step 3, part 1; OQ-20): the values of the master list `working-time-model`,
// each with its weekly hours, workdays and default leave in `working_time_models` (a side table, like the
// file rules of a document type). The list, its names, hotel values and their review are master data
// (SA-08); this file keeps the values. The values only time calculation needs come with steps 6 to 8.
import type { Tx } from '../../db/scope';
import { withScope } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { AppError } from '../../platform/errors';
import { isUuid } from '../../platform/lists';
import { lockMasterList } from '../../platform/locks';
import { assertValueUsable } from '../../platform/masterdata/masterdata.service';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';

export const WORKING_TIME_LIST = 'working-time-model';

export interface WorkingTimeValues {
  weeklyMinutes: number;
  workdaysPerWeek: number;
  defaultAnnualLeaveDays: number;
}

export interface WorkingTimeModelOption extends WorkingTimeValues {
  id: string;
  label: string;
  labelEn: string | null;
  local: boolean;
}

const english = (labels: unknown): string | null => {
  const value = (labels as { en?: unknown } | null)?.en;
  return typeof value === 'string' && value.trim() ? value : null;
};
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);

/** The models a person in this hotel can have: active central values and the hotel's own, with their values. */
export async function workingTimeModelsFor(tx: Tx, unitId: string | null): Promise<WorkingTimeModelOption[]> {
  const rows = await tx.masterValue.findMany({
    where: { listKey: WORKING_TIME_LIST, active: true, OR: [{ unitId: null }, ...(unitId ? [{ unitId }] : [])] },
    orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }, { id: 'asc' }],
    select: { id: true, label: true, labels: true, unitId: true, workingTimeModel: true },
  });
  return rows
    .filter((row) => row.workingTimeModel !== null)
    .map((row) => ({
      id: row.id,
      label: row.label,
      labelEn: english(row.labels),
      local: row.unitId !== null,
      weeklyMinutes: row.workingTimeModel?.weeklyMinutes ?? 0,
      workdaysPerWeek: Number(row.workingTimeModel?.workdaysPerWeek ?? 0),
      defaultAnnualLeaveDays: Number(row.workingTimeModel?.defaultAnnualLeaveDays ?? 0),
    }));
}

/**
 * E-12: a model usable in the hotel (active, central or the hotel's own) with its values. A model whose
 * values were never entered cannot be chosen. The list's lock is taken shared (`assertValueUsable`).
 */
export async function usableModel(tx: Tx, unitId: string, valueId: string, field: string): Promise<WorkingTimeValues & { label: string }> {
  const label = await assertValueUsable(tx, WORKING_TIME_LIST, unitId, valueId, field);
  const values = await tx.workingTimeModel.findUnique({ where: { valueId } });
  if (!values) throw invalid(field, 'no_values', 'This working-time model has no hours yet');
  return {
    label,
    weeklyMinutes: values.weeklyMinutes,
    workdaysPerWeek: Number(values.workdaysPerWeek),
    defaultAnnualLeaveDays: Number(values.defaultAnnualLeaveDays),
  };
}

export interface WorkingTimeModelView extends WorkingTimeValues {
  valueId: string;
  /** Build step 5 (TIME-55, decision 4): the weekly development budget in minutes; null: not shown. */
  developmentBudgetMinutes: number | null;
  /** 0 while no values were entered for this value. */
  version: number;
}

/** The values of a model, for its detail on Master data. */
export async function workingTimeModelValues(ctx: AuthContext, valueId: string): Promise<WorkingTimeModelView> {
  if (!isUuid(valueId)) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
  return withScope(scopeOf(ctx), async (tx) => {
    const value = await tx.masterValue.findUnique({ where: { id: valueId }, select: { listKey: true, unitId: true } });
    if (!value || value.listKey !== WORKING_TIME_LIST) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
    // F-33: the values are read with the list's right (MD-1): the central one, or the hotel's.
    const central = await can(tx, ctx, 'admin.master_data_central', { unitId: null, access: 'read' });
    if (!central) await authorize(tx, ctx, 'admin.master_data_local', { unitId: value.unitId ?? 'ANY', access: 'read' });
    const row = await tx.workingTimeModel.findUnique({ where: { valueId } });
    return {
      valueId,
      weeklyMinutes: row?.weeklyMinutes ?? 0,
      workdaysPerWeek: Number(row?.workdaysPerWeek ?? 0),
      defaultAnnualLeaveDays: Number(row?.defaultAnnualLeaveDays ?? 0),
      developmentBudgetMinutes: row?.developmentBudgetMinutes ?? null,
      version: row?.version ?? 0,
    };
  });
}

/**
 * Sets the values of a model, with the right that keeps the value itself (central:
 * `admin.master_data_central`; a hotel's own: `admin.master_data_local` there). Changing them does not
 * change anyone's working conditions: those were copied when they were set (E-12).
 */
export async function setWorkingTimeModelValues(
  ctx: AuthContext,
  valueId: string,
  input: WorkingTimeValues & { version: number; developmentBudgetMinutes?: number | null },
): Promise<WorkingTimeModelView> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  if (!isUuid(valueId)) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
  if (!Number.isInteger(input.weeklyMinutes) || input.weeklyMinutes < 60 || input.weeklyMinutes > 3600)
    throw invalid('weeklyMinutes', 'range', '1 to 60 hours');
  if (
    !(input.workdaysPerWeek >= 0.5 && input.workdaysPerWeek <= 7) ||
    Math.round(input.workdaysPerWeek * 10) !== input.workdaysPerWeek * 10
  )
    throw invalid('workdaysPerWeek', 'range', '0.5 to 7 days');
  if (!(input.defaultAnnualLeaveDays >= 0 && input.defaultAnnualLeaveDays <= 60))
    throw invalid('defaultAnnualLeaveDays', 'range', '0 to 60 days');
  const budget = input.developmentBudgetMinutes;
  if (budget !== undefined && budget !== null && (!Number.isInteger(budget) || budget < 0 || budget > 1200))
    throw invalid('developmentBudgetMinutes', 'range', '0 to 20 hours');
  await withScope(scopeOf(ctx), async (tx) => {
    await lockMasterList(tx, WORKING_TIME_LIST, 'shared');
    const value = await tx.masterValue.findUnique({ where: { id: valueId }, select: { listKey: true, unitId: true } });
    if (!value || value.listKey !== WORKING_TIME_LIST) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
    const central = value.unitId === null;
    const right = central ? 'admin.master_data_central' : 'admin.master_data_local';
    const info = central ? ctx.grants.group.get(right) : ctx.grants.units.get(value.unitId as string)?.get(right);
    if (!info || info.missing.length > 0 || info.scopes.length === 0) {
      throw new AppError('PERMISSION_DENIED', 403, 'Changing this model needs the right to keep its list.');
    }
    // F-33: the value's own row is locked (the model's row may not exist yet), so two first saves give one model.
    await tx.$queryRaw`SELECT 1 AS locked FROM master_values WHERE id = ${valueId}::uuid FOR UPDATE`;
    const before = await tx.workingTimeModel.findUnique({ where: { valueId } });
    if ((before?.version ?? 0) !== input.version) throw new AppError('VERSION_CONFLICT', 409, 'The model was changed meanwhile.');
    const data = {
      weeklyMinutes: input.weeklyMinutes,
      workdaysPerWeek: input.workdaysPerWeek,
      defaultAnnualLeaveDays: input.defaultAnnualLeaveDays,
      ...(budget !== undefined ? { developmentBudgetMinutes: budget } : {}),
      updatedById: ctx.principal.userId,
    };
    if (before) await tx.workingTimeModel.update({ where: { valueId }, data: { ...data, version: { increment: 1 } } });
    else await tx.workingTimeModel.create({ data: { valueId, ...data } });
    const old = {
      weeklyMinutes: before?.weeklyMinutes ?? null,
      workdaysPerWeek: before ? Number(before.workdaysPerWeek) : null,
      defaultAnnualLeaveDays: before ? Number(before.defaultAnnualLeaveDays) : null,
      developmentBudgetMinutes: before?.developmentBudgetMinutes ?? null,
    };
    const next = { ...input, developmentBudgetMinutes: budget === undefined ? old.developmentBudgetMinutes : budget };
    await writeAudit(tx, actorOf(ctx, value.unitId), {
      unitId: value.unitId,
      module: 'admin',
      entityType: 'MasterValue',
      entityId: valueId,
      action: 'UPDATE',
      changes: (['weeklyMinutes', 'workdaysPerWeek', 'defaultAnnualLeaveDays', 'developmentBudgetMinutes'] as const)
        .filter((field) => old[field] !== next[field])
        .map((field) => ({ field, old: old[field], new: next[field] })),
    });
  });
  return workingTimeModelValues(ctx, valueId);
}
