// The level of each permission: read, edit or approve (decision D-7, 19 Nov 2026). The rights editor
// (SA-05) shows these as three columns per module, the profile view (SA-06) as "read, edit, approve",
// and support access (SA-25) grants the read level of an area.
//
// Every key not named here is EDIT. A key is READ when holding it only shows data, and APPROVE when
// it decides, releases or closes something another person prepared. The catalogue test fails when a
// key listed here has left the catalogue.
import type { ModuleKey } from './types';

export const PERMISSION_LEVELS = ['READ', 'EDIT', 'APPROVE'] as const;
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number];

type Keys = Partial<Record<ModuleKey, readonly string[]>>;

const READ: Keys = {
  platform: ['search', 'archive_view', 'calendar_view', 'people_directory', 'comments_view_internal', 'files_download', 'audit_view_unit'],
  admin: ['settings_view', 'users_view', 'interfaces_view', 'system_status_view', 'audit_search_central'],
  hr: ['employee_view', 'salary_view', 'bank_view', 'personnel_file_view', 'personnel_file_internal_view', 'disciplinary_view'],
  tasks: ['view'],
  roster: ['view_published', 'view_draft', 'acknowledgments_view', 'export_pdf'],
  time: ['live_status_view', 'live_status_details_view', 'records_view'],
  absence: ['view'],
  max: ['view'],
  payroll: ['month_view', 'export_download', 'archive_view', 'documents_view_own'],
  accounting: ['view', 'taxoffice_packages_view'],
  budget: ['view'],
  purchasing: ['request_view', 'suppliers_view'],
  stock: ['view'],
  technology: ['ticket_view'],
  contracts: ['view'],
  notices: ['read', 'readers_view'],
  knowledge: ['read'],
  meetings: ['view', 'transcript_view'],
  training: ['view', 'matrix_view'],
  conversations: ['view', 'confidential_view'],
  // The leadership note is read and written with one right; it counts as reading.
  complaints: ['view', 'leadership_note_view'],
  media: ['view'],
  reports: ['standard_view', 'cockpit_view', 'group_compare', 'group_open_items', 'export'],
  emergency: ['view'],
};

const APPROVE: Keys = {
  admin: ['go_live_approve'],
  roster: ['publish'],
  time: ['correction_decide', 'month_close'],
  absence: ['vacation_decide', 'dayoff_manage', 'illness_confirm', 'comp_decide', 'comp_proposals_review'],
  max: ['month_close'],
  payroll: ['export_approve', 'export_reopen', 'documents_release', 'questions_close'],
  accounting: ['package_send'],
  purchasing: ['approve'],
  technology: ['ticket_review'],
  notices: ['publish', 'mandatory_approve', 'publish_group'],
  knowledge: ['group_publish'],
  training: ['external_review'],
};

const flatten = (keys: Keys): string[] =>
  Object.entries(keys).flatMap(([module, actions]) => actions.map((action) => `${module}.${action}`));

export const READ_LEVEL_KEYS: ReadonlySet<string> = new Set(flatten(READ));
export const APPROVE_LEVEL_KEYS: ReadonlySet<string> = new Set(flatten(APPROVE));

export function levelOf(key: string): PermissionLevel {
  if (READ_LEVEL_KEYS.has(key)) return 'READ';
  if (APPROVE_LEVEL_KEYS.has(key)) return 'APPROVE';
  return 'EDIT';
}
