// RA-1 (slice 2d): for each record type that has a History panel, comments or "read and understood",
// one answer to "may this reader open this record, and what is it": its hotel, its name and page, and
// whether the reader manages it. The answer is the record's own detail check, so a panel never shows
// more than the record's page would. A type without an answer has no panel (`NOT_FOUND`).
//
// The modules are imported when needed, like the reminder sources: they import the platform, the
// platform reads them only here.
import { AppError } from '../errors';
import { isUuid } from '../lists';
import type { AuthContext } from '../rights/engine/types';
import { isRecordType, type RecordType } from './record-types';

export interface RecordAccess {
  type: RecordType;
  /** The record's hotel; null for a record of the group (an account, a central list value, an employee). */
  unitId: string | null;
  /** E-8: the hotels whose part of the record the reader sees; history and comments keep to them. */
  historyUnits?: readonly string[];
  /** How the record is named ("POT-TSK-2026-00042 · Linen stock check"). */
  label: string;
  /** The record's page, or null. */
  href: string | null;
  /** The reader manages the record (may withdraw others' comments, ask for "read and understood"). */
  manage: boolean;
}

type Loader = (ctx: AuthContext, id: string) => Promise<Omit<RecordAccess, 'type'>>;

async function loaderFor(type: RecordType): Promise<Loader | null> {
  switch (type) {
    case 'Task': {
      const { getTask } = await import('../../modules/tasks/tasks.service');
      return async (ctx, id) => {
        const task = await getTask(ctx, id);
        return { unitId: task.unitId, label: `${task.number} · ${task.title}`, href: `/tasks/${id}`, manage: task.may.edit };
      };
    }
    case 'TaskSeries': {
      const { getSeries } = await import('../../modules/tasks/series.service');
      return async (ctx, id) => {
        const series = await getSeries(ctx, id);
        return { unitId: series.unitId, label: series.title, href: null, manage: series.may.change };
      };
    }
    case 'Employee': {
      const { getEmployee } = await import('../../modules/hr/employees.service');
      return async (ctx, id) => {
        const employee = await getEmployee(ctx, id);
        return {
          unitId: null,
          historyUnits: [...new Set(employee.assignments.map((row) => row.unitId))],
          label: `${employee.firstName} ${employee.lastName}`,
          href: `/admin/employees/${id}`,
          manage: employee.may.edit,
        };
      };
    }
    case 'MasterValue': {
      const { getMasterValue } = await import('../masterdata/masterdata.service');
      return async (ctx, id) => {
        const value = await getMasterValue(ctx, id);
        return { unitId: value.unit?.id ?? null, label: value.label, href: null, manage: value.may.edit };
      };
    }
    case 'Unit': {
      const { getUnit } = await import('../../modules/units/units.service');
      return async (ctx, id) => {
        const unit = await getUnit(ctx, id);
        return { unitId: unit.id, label: unit.name, href: `/settings/hotels/${id}`, manage: unit.may.edit };
      };
    }
    case 'User': {
      const { getAccount } = await import('../../modules/access/accounts.service');
      return async (ctx, id) => {
        const account = await getAccount(ctx, id);
        return { unitId: null, label: account.displayName, href: `/settings/users/${id}/rights`, manage: false };
      };
    }
    case 'File': {
      const { fileDetail } = await import('../files/files.service');
      return async (ctx, id) => {
        const file = await fileDetail(ctx, id);
        return { unitId: file.unitId, label: file.title, href: null, manage: file.may.edit };
      };
    }
    case 'Template': {
      const { getTemplate } = await import('../templates/templates.service');
      return async (ctx, id) => {
        const template = await getTemplate(ctx, id);
        return { unitId: template.unit?.id ?? null, label: template.name, href: null, manage: template.may.edit };
      };
    }
    default:
      return null;
  }
}

/** The record as the reader may see it; `NOT_FOUND` when they may not, or when its type has no answer. */
export async function recordAccess(ctx: AuthContext, type: string, id: string): Promise<RecordAccess> {
  const loader = isRecordType(type) && isUuid(id) ? await loaderFor(type) : null;
  if (!loader) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
  try {
    return { type: type as RecordType, ...(await loader(ctx, id)) };
  } catch (error) {
    // A record the reader may not open does not exist for them (R-19).
    if (error instanceof AppError && (error.code === 'PERMISSION_DENIED' || error.code === 'UNIT_OUT_OF_SCOPE')) {
      throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
    }
    throw error;
  }
}

/** Whether a type has a History panel (and the other record panels). */
export const HAS_PANELS: readonly RecordType[] = ['Task', 'Employee', 'MasterValue', 'Unit', 'User', 'File', 'Template'];
