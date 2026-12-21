// RA-1 (slice 2d): for each record type that has a History panel, comments or "read and understood",
// one answer to "may this reader open this record, and what is it": its hotel, its name and page, and
// whether the reader manages it. The answer is the record's own detail check, so a panel never shows
// more than the record's page would. A type without an answer has no panel (`NOT_FOUND`).
//
// The modules are imported when needed, like the reminder sources: they import the platform, the
// platform reads them only here.
import { AppError } from '../errors';
import { isUuid } from '../lists';
import { holdsGroupRight, unitsWhere } from '../rights/engine/authorize';
import type { AuthContext } from '../rights/engine/types';
import { isRecordType, type RecordType } from './record-types';

export interface RecordAccess {
  type: RecordType;
  /** The record's hotel; null for a record of the group (an account, a central list value, an employee). */
  unitId: string | null;
  /**
   * Rule X-18: the hotels whose entries of the record's history the reader gets, or `'all'`. Named for
   * every record type: a record of one hotel names that hotel; a record of the group (an account, a
   * central list value) names the hotels where the reader holds the right that lets them read it. The
   * database scope alone ("holds any role there") never decides (review 03, F-03; review 04, F-14).
   */
  historyUnits: readonly string[] | 'all';
  /** E-8: an employee's history keeps to the hotels above also for entries without a hotel. */
  historyStrict?: boolean;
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
        return {
          unitId: task.unitId,
          historyUnits: [task.unitId],
          label: `${task.number} · ${task.title}`,
          href: `/tasks/${id}`,
          // CM-9: who manages the task, in every state (comments are written on a finished task too).
          manage: task.may.manage,
        };
      };
    }
    case 'TaskSeries': {
      const { getSeries } = await import('../../modules/tasks/series.service');
      return async (ctx, id) => {
        const series = await getSeries(ctx, id);
        return { unitId: series.unitId, historyUnits: [series.unitId], label: series.title, href: null, manage: series.may.change };
      };
    }
    case 'Employee': {
      const { getEmployee } = await import('../../modules/hr/employees.service');
      return async (ctx, id) => {
        const employee = await getEmployee(ctx, id);
        return {
          unitId: null,
          historyUnits: [...new Set(employee.assignments.map((row) => row.unitId))],
          historyStrict: true,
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
        // A hotel's own value: that hotel. A central value: every hotel for who keeps the central lists,
        // otherwise the hotels where the reader keeps the hotel's lists.
        const historyUnits = value.unit
          ? [value.unit.id]
          : holdsGroupRight(ctx, 'admin.master_data_central')
            ? ('all' as const)
            : unitsWhere(ctx, 'admin.master_data_local').unitIds;
        return { unitId: value.unit?.id ?? null, historyUnits, label: value.label, href: null, manage: value.may.edit };
      };
    }
    case 'Unit': {
      const { getUnit } = await import('../../modules/units/units.service');
      return async (ctx, id) => {
        const unit = await getUnit(ctx, id);
        return { unitId: unit.id, historyUnits: [unit.id], label: unit.name, href: `/settings/hotels/${id}`, manage: unit.may.edit };
      };
    }
    case 'User': {
      const { getAccount } = await import('../../modules/access/accounts.service');
      return async (ctx, id) => {
        const account = await getAccount(ctx, id);
        // An account belongs to no hotel; its entries do. The reader gets those of the hotels where they
        // may view accounts, not of every hotel they hold some role in (review 04, F-14).
        const viewing = unitsWhere(ctx, 'admin.users_view');
        return {
          unitId: null,
          historyUnits: viewing.all ? 'all' : viewing.unitIds,
          label: account.displayName,
          href: `/settings/users/${id}/rights`,
          manage: false,
        };
      };
    }
    case 'File': {
      const { fileDetail } = await import('../files/files.service');
      return async (ctx, id) => {
        // Review 07, F-14: a check of who may see the file (history, comments, the audit search), not an
        // opening: nothing goes to the access log. The viewer logs its own opening.
        const file = await fileDetail(ctx, id, { quiet: true });
        return { unitId: file.unitId, historyUnits: [file.unitId], label: file.title, href: null, manage: file.may.edit };
      };
    }
    case 'PersonnelDocument': {
      // Step 3, part 2: by the document's own rule (PF-2, PF-3); opening it is logged when it is sensitive.
      const { personnelDocument } = await import('../../modules/hr/personnel.service');
      return async (ctx, id) => {
        const doc = await personnelDocument(ctx, id, { evenRemoved: true });
        return {
          unitId: doc.unitId,
          historyUnits: [doc.unitId],
          label: doc.type.label,
          href: `/admin/employees/${doc.employeeId}?tab=file`,
          manage: doc.mayManage,
        };
      };
    }
    case 'Location': {
      // Step 4 (ADM-60): who keeps the hotel's locations, or a technician there; notes are rooted here.
      const { getLocation } = await import('../../modules/locations/locations.service');
      return async (ctx, id) => {
        const location = await getLocation(ctx, id);
        return {
          unitId: location.unitId,
          historyUnits: [location.unitId],
          label: location.name,
          href: `/admin/apartments/${id}`,
          manage: location.may.manage,
        };
      };
    }
    case 'RosterWeek': {
      // Step 5: who reads the hotel's roster drafts (roster.view_draft); a week's history names its shifts.
      const { rosterWeekAccess } = await import('../../modules/roster/week.service');
      return async (ctx, id) => {
        const week = await rosterWeekAccess(ctx, id);
        return { unitId: week.unitId, historyUnits: [week.unitId], label: week.label, href: week.href, manage: week.manage };
      };
    }
    case 'ShiftChange': {
      // Step 5, part 2: the person it is about, or who follows confirmations in the hotel.
      const { shiftChangeAccess } = await import('../../modules/roster/confirmation.service');
      return async (ctx, id) => {
        const change = await shiftChangeAccess(ctx, id);
        return { unitId: change.unitId, historyUnits: [change.unitId], label: change.label, href: change.href, manage: false };
      };
    }
    case 'Template': {
      const { getTemplate } = await import('../templates/templates.service');
      return async (ctx, id) => {
        const template = await getTemplate(ctx, id);
        const historyUnits = template.unit
          ? [template.unit.id]
          : holdsGroupRight(ctx, 'admin.templates_central')
            ? ('all' as const)
            : unitsWhere(ctx, 'admin.templates_local').unitIds;
        return { unitId: template.unit?.id ?? null, historyUnits, label: template.name, href: null, manage: template.may.edit };
      };
    }
    // Step 6 part 3 (slice 3b-2; review 10 section 12, condition 6): the time module's records.
    case 'CorrectionRequest':
    case 'TimeRecord':
    case 'PresenceStatusEntry':
    case 'Shift':
    case 'PublicHoliday': {
      const access = await import('../../modules/time/access');
      const answer =
        type === 'CorrectionRequest'
          ? access.correctionAccess
          : type === 'TimeRecord'
            ? access.timeRecordAccess
            : type === 'PresenceStatusEntry'
              ? access.statusEntryAccess
              : type === 'PublicHoliday'
                ? access.holidayAccess
                : access.shiftAccess;
      return async (ctx, id) => {
        const found = await answer(ctx, id);
        return { unitId: found.unitId, historyUnits: [found.unitId], label: found.label, href: found.href, manage: found.manage };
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
export const HAS_PANELS: readonly RecordType[] = [
  'Task',
  'Employee',
  'MasterValue',
  'Unit',
  'User',
  'File',
  'Template',
  // Step 6 part 3: a correction (its history and files) and a time record (its history, by its key).
  'CorrectionRequest',
  'TimeRecord',
];
