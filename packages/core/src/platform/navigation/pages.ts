// The one list of pages (rule N-1, slice 2a): each page of the menu with the right and the module it
// needs. The menu, the "New" menu and the guard of each page all ask here, so the menu never offers a
// page that then refuses. A module adds its pages to this list; nothing else decides what the menu shows.
import type { Tx } from '../../db/scope';
import type { ModuleKey } from '../rights/catalogue/types';
import { moduleAvailability } from '../rights/engine/authorize';
import type { AuthContext, GrantInfo } from '../rights/engine/types';

export type PageSection = 'areas' | 'administration' | 'system' | 'group';

export interface PageDef {
  key: string;
  href: string;
  section: PageSection;
  /** The module the page belongs to; its stage in a hotel decides with the right. */
  module: ModuleKey;
  /** A right held in a hotel. Absent with `groupRight`; absent on both: everyone signed in. */
  right?: string;
  /** A group-level right (no hotel). */
  groupRight?: string;
  /**
   * The right must reach beyond the person's own records: all records, or a department they head.
   * An employee who may view only their own record gets no list of employees (decision D-4).
   */
  beyondOwn?: boolean;
  /**
   * Build step 5 (DH-01): the right counts only with the department scope, for a department the person heads. Who
   * holds it for the whole hotel has the hotel's own pages for it (the roster editor).
   */
  departmentOnly?: boolean;
  /**
   * Build step 6, part 2 (ADM-07, decision 2): the mirror of `departmentOnly`. The right counts only with the scope
   * "all records" of the hotel; a department head who holds it for their departments sees their people elsewhere (DH-01).
   */
  wholeUnit?: boolean;
  /** Further addresses that belong to this entry: it stays marked there, and they answer like it. */
  also?: readonly string[];
  /** The page opens with any one of these (the audit search: the central right, a hotel's, or "view as"). */
  anyOf?: readonly Pick<PageDef, 'module' | 'right' | 'groupRight' | 'wholeUnit'>[];
  /** Not an entry of the menu: a page reached from another one, guarded by its own right. */
  hidden?: boolean;
  /** The menu entry a hidden page belongs to (its name, the entry marked). */
  entry?: string;
}

export const PAGES: readonly PageDef[] = [
  { key: 'home', href: '/', section: 'areas', module: 'platform' },
  { key: 'tasks', href: '/tasks', section: 'areas', module: 'tasks', right: 'tasks.view' },
  // EMP-02, EMP-03 (step 5, part 2): the person's published roster and their shifts.
  { key: 'roster-time', href: '/roster', section: 'areas', module: 'roster', right: 'roster.view_published' },
  // EMP-08, EMP-04 (step 6, part 2): tabs of "Dienstplan & Zeit", each with its own right and the time module's stage.
  // The colleagues stand before "Zeit & Status": the first page whose address fits wins.
  {
    key: 'time-colleagues',
    href: '/time/colleagues',
    section: 'areas',
    module: 'time',
    right: 'time.live_status_view',
    hidden: true,
    entry: 'roster-time',
  },
  // EMP-05 (step 6, part 3): the person's month, a tab of "Dienstplan & Zeit".
  {
    key: 'time-records',
    href: '/time/records',
    section: 'areas',
    module: 'time',
    right: 'time.records_view',
    hidden: true,
    entry: 'roster-time',
  },
  // EMP-06, EMP-07: asking for a correction, and its page; the page also for who decides it (search, My Approvals and
  // the messages link here). The service answers "not found" to anyone else (R-19).
  {
    key: 'time-corrections',
    href: '/time/corrections',
    section: 'areas',
    module: 'time',
    anyOf: [
      { module: 'time', right: 'time.correction_request_own' },
      { module: 'time', right: 'time.correction_decide' },
    ],
    hidden: true,
    entry: 'roster-time',
  },
  { key: 'time-status', href: '/time', section: 'areas', module: 'time', right: 'time.clock_own', hidden: true, entry: 'roster-time' },
  // DH-04 (step 6, part 3, slice 3d-2): the corrections of a head's departments, tab "Korrekturen" of "Abteilung"; with
  // `time.correction_decide` for a department they head (given by hand, decision of 31 Oct 2026). It stands before the
  // overview: the first page whose address fits wins.
  {
    key: 'department-corrections',
    href: '/department/corrections',
    section: 'areas',
    module: 'time',
    right: 'time.correction_decide',
    departmentOnly: true,
    hidden: true,
    entry: 'department',
  },
  // DH-01, DH-02 (step 5, part 3): a department head's overview and the draft of their department.
  {
    key: 'department',
    href: '/department',
    section: 'areas',
    module: 'roster',
    right: 'roster.comment_draft',
    departmentOnly: true,
    also: ['/department/roster-draft'],
  },
  // COM-24 (slice 2f, AR-3): closed records, findable.
  { key: 'archive', href: '/archive', section: 'areas', module: 'platform', right: 'platform.archive_view' },
  // EMP-21 (step 3, part 2): the person's own documents; payroll documents join with step 9.
  { key: 'documents', href: '/documents', section: 'areas', module: 'hr', right: 'hr.personnel_file_view' },
  // COM-06 (slice 2f, SE-10): reached from the top bar, not a menu entry.
  { key: 'search', href: '/search', section: 'areas', module: 'platform', right: 'platform.search', hidden: true },
  // COM-13 (slice 2e, AP-2): for who may decide one of the sources; each later source adds its right here.
  {
    key: 'approvals',
    href: '/approvals',
    section: 'areas',
    module: 'platform',
    anyOf: [
      { module: 'admin', groupRight: 'admin.master_data_central' },
      // Step 6 part 3 (T-39): time corrections, for the management and the heads given the right.
      { module: 'time', right: 'time.correction_decide' },
    ],
  },
  { key: 'employees', href: '/admin/employees', section: 'administration', module: 'hr', right: 'hr.employee_view', beyondOwn: true },
  // ADM-59, ADM-60 (step 4): the hotel's apartments and areas.
  { key: 'apartments', href: '/admin/apartments', section: 'administration', module: 'admin', right: 'admin.locations_manage' },
  // ADM-06 (step 5, part 2): the confirmations of shift changes, a tab of the roster.
  {
    key: 'roster-acknowledgments',
    href: '/admin/roster/acknowledgments',
    section: 'administration',
    module: 'roster',
    right: 'roster.acknowledgments_view',
    hidden: true,
    entry: 'roster-admin',
  },
  // The noticeboard print (step 5, part 3; TIME-12): the published week, from the roster.
  {
    key: 'roster-print',
    href: '/admin/roster/print',
    section: 'administration',
    module: 'roster',
    right: 'roster.export_pdf',
    hidden: true,
    entry: 'roster-admin',
  },
  // ADM-05 (step 5): the shift models, a tab of the roster; who keeps them or plans the roster there.
  {
    key: 'shift-models',
    href: '/admin/roster/shift-models',
    section: 'administration',
    module: 'roster',
    anyOf: [
      { module: 'roster', right: 'roster.shift_models_manage' },
      { module: 'roster', right: 'roster.edit' },
    ],
    hidden: true,
    entry: 'roster-admin',
  },
  // ADM-02 (step 5): the roster of the active hotel; its tabs are the shift models and (part 2) the
  // confirmations. It stands after its tabs: the first page whose address fits wins.
  { key: 'roster-admin', href: '/admin/roster', section: 'administration', module: 'roster', right: 'roster.edit' },
  // ADM-07 (step 6, part 2): the live board, tab "Live-Status" of "Zeit & Abwesenheiten"; for who sees the status
  // details of the whole hotel (decision 2).
  {
    key: 'time-live',
    href: '/admin/time/live',
    section: 'administration',
    module: 'time',
    right: 'time.live_status_details_view',
    wholeUnit: true,
    hidden: true,
    entry: 'time-admin',
  },
  // ADM-08 (step 6, part 3, slice 3d-2): the hotel's month of time records, tab "Zeiterfassung"; for who sees all
  // records of the hotel (T-38).
  {
    key: 'time-records-admin',
    href: '/admin/time/records',
    section: 'administration',
    module: 'time',
    right: 'time.records_view',
    wholeUnit: true,
    hidden: true,
    entry: 'time-admin',
  },
  // ADM-09 (step 6, part 3, slice 3d-2): the hotel's corrections, tab "Korrekturen"; for who decides for the whole
  // hotel (T-40).
  {
    key: 'time-corrections-admin',
    href: '/admin/time/corrections',
    section: 'administration',
    module: 'time',
    right: 'time.correction_decide',
    wholeUnit: true,
    hidden: true,
    entry: 'time-admin',
  },
  // ADM-18 (step 6, part 1): the hotel's time settings, tab "Einstellungen"; in part 1 its reception phones and
  // clock-in PINs, from part 4 (slice 4c) the hotel's cards (holidays, models, deadline, home office).
  {
    key: 'time-settings',
    href: '/admin/time/settings',
    section: 'administration',
    module: 'time',
    anyOf: [
      { module: 'time', right: 'time.settings_unit' },
      { module: 'time', right: 'admin.kiosk_devices_manage' },
      { module: 'time', right: 'hr.kiosk_pin_assign' },
    ],
    hidden: true,
    entry: 'time-admin',
  },
  // "Zeit & Abwesenheiten" (step 6, part 2): opens the first of its tabs the reader may open. It stands after its tabs:
  // the first page whose address fits wins. The records and corrections of part 3 add their rights here.
  {
    key: 'time-admin',
    href: '/admin/time',
    section: 'administration',
    module: 'time',
    anyOf: [
      { module: 'time', right: 'time.live_status_details_view', wholeUnit: true },
      { module: 'time', right: 'time.records_view', wholeUnit: true },
      { module: 'time', right: 'time.correction_decide', wholeUnit: true },
      { module: 'time', right: 'time.settings_unit' },
      { module: 'time', right: 'admin.kiosk_devices_manage' },
      { module: 'time', right: 'hr.kiosk_pin_assign' },
    ],
  },
  // ADM-79: a hotel's own settings; in slice 2a its local master data.
  { key: 'hotel-settings', href: '/admin/master-data', section: 'administration', module: 'admin', right: 'admin.master_data_local' },
  {
    key: 'hotels',
    href: '/settings/hotels',
    section: 'system',
    module: 'admin',
    right: 'admin.settings_view',
    also: ['/settings/rollout'],
  },
  {
    key: 'users',
    href: '/settings/users',
    section: 'system',
    module: 'admin',
    right: 'admin.users_view',
    also: ['/settings/roles', '/settings/group', '/settings/support'],
  },
  // SA-08: the central lists.
  { key: 'master-data', href: '/settings/master-data', section: 'system', module: 'admin', groupRight: 'admin.master_data_central' },
  // SA-09 (slice 2e): central templates, a tab of "Master data"; a hotel's own, a tab of "Hotel settings".
  {
    key: 'templates',
    href: '/settings/templates',
    section: 'system',
    module: 'admin',
    groupRight: 'admin.templates_central',
    hidden: true,
    entry: 'master-data',
  },
  // SA-23 (slice 2g, LG-1 to LG-6): the languages, a tab of "Master data".
  {
    key: 'languages',
    href: '/settings/languages',
    section: 'system',
    module: 'admin',
    groupRight: 'admin.settings_central',
    hidden: true,
    entry: 'master-data',
  },
  // ADM-80 (slice 2g, IM-1): the data import, a tab of "Hotel settings"; central list values first.
  {
    key: 'import',
    href: '/admin/import',
    section: 'administration',
    module: 'admin',
    right: 'admin.data_import',
    hidden: true,
    entry: 'hotel-settings',
  },
  {
    key: 'hotel-templates',
    href: '/admin/templates',
    section: 'administration',
    module: 'admin',
    right: 'admin.templates_local',
    hidden: true,
    entry: 'hotel-settings',
  },
  // SA-11 (slice 2b): the central rules; its first tab is notifications and reminders.
  { key: 'rules', href: '/settings/notifications', section: 'system', module: 'admin', groupRight: 'admin.settings_central' },
  // SA-20 (step 6, part 4, slice 4c-2; T-48, D-10): the central time and roster standards, the first tab of "Rules".
  {
    key: 'time-standards',
    href: '/settings/time',
    section: 'system',
    module: 'admin',
    groupRight: 'time.standards_central',
    hidden: true,
    entry: 'rules',
  },
  // SA-15 (slice 2f, RT-1 to RT-6): a tab next to the notification rules.
  {
    key: 'retention',
    href: '/settings/retention',
    section: 'system',
    module: 'admin',
    groupRight: 'admin.retention_manage',
    hidden: true,
    entry: 'rules',
  },
  // SA-12 (slice 2h, IF-8, D-3): the interfaces. The Super Admin sees and changes them; a hotel director
  // sees the list.
  { key: 'interfaces', href: '/settings/interfaces', section: 'system', module: 'admin', right: 'admin.interfaces_view' },
  // SA-28 (slice 2h, PR-6): the processor register, a tab of "Interfaces".
  {
    key: 'processors',
    href: '/settings/processors',
    section: 'system',
    module: 'admin',
    groupRight: 'admin.processors_manage',
    hidden: true,
    entry: 'interfaces',
  },
  // SA-13 (slice 2d) and SA-14: "Audit & Support". The Super Admin holds all three rights; a hotel
  // director the hotel's audit right only, and sees the "Audit" tab alone (decision 8 of 25 Nov 2026).
  {
    key: 'audit',
    href: '/settings/audit',
    section: 'system',
    module: 'admin',
    anyOf: [
      { module: 'admin', groupRight: 'admin.audit_search_central' },
      { module: 'platform', right: 'platform.audit_view_unit' },
      { module: 'admin', groupRight: 'admin.view_as' },
      { module: 'admin', groupRight: 'admin.system_status_view' },
    ],
  },
  // SA-16 (slice 2h): System status, a tab of "Audit & Support".
  {
    key: 'system-status',
    href: '/settings/system',
    section: 'system',
    module: 'admin',
    groupRight: 'admin.system_status_view',
    hidden: true,
    entry: 'audit',
  },
  {
    key: 'view-as',
    href: '/settings/view-as',
    section: 'system',
    module: 'admin',
    groupRight: 'admin.view_as',
    hidden: true,
    entry: 'audit',
  },
];

/** What "New" can start. A module adds its type here; the same check as for a page decides. */
export const CREATE_TYPES: readonly PageDef[] = [
  { key: 'task', href: '/tasks/new', section: 'areas', module: 'tasks', right: 'tasks.create_assign' },
];

const effective = (info: GrantInfo | undefined): info is GrantInfo =>
  info !== undefined && info.missing.length === 0 && info.scopes.length > 0;

function holdsIn(ctx: AuthContext, page: PageDef, unitId: string): boolean {
  if (!page.right) return true;
  const info = ctx.grants.units.get(unitId)?.get(page.right);
  if (!effective(info)) return false;
  if (page.departmentOnly) return info.scopes.includes('DEPARTMENT') && (ctx.headedDepartments.get(unitId)?.length ?? 0) > 0;
  if (page.wholeUnit) return info.scopes.includes('ALL');
  if (!page.beyondOwn) return true;
  return info.scopes.includes('ALL') || (info.scopes.includes('DEPARTMENT') && (ctx.headedDepartments.get(unitId)?.length ?? 0) > 0);
}

/** `ok`, or why not: the module is off or not live for the person (`module`), or they hold no right for it (`no-access`). */
export type PageAccess = 'ok' | 'module' | 'no-access';

/**
 * May the person open this page, looking at one hotel (`unitId`) or at all their hotels (null)?
 * With one hotel chosen the answer is about that hotel: a person of two hotels gets "module not
 * enabled" for the one where it is still in Test, and the page for the other.
 */
export async function pageAccess(tx: Tx, ctx: AuthContext, page: PageDef, unitId: string | null): Promise<PageAccess> {
  if (page.anyOf) {
    const answers: PageAccess[] = [];
    for (const way of page.anyOf) answers.push(await pageAccess(tx, ctx, { ...page, ...way, anyOf: undefined }, unitId));
    return answers.includes('ok') ? 'ok' : answers.includes('module') ? 'module' : 'no-access';
  }
  if (page.groupRight) return effective(ctx.grants.group.get(page.groupRight)) ? 'ok' : 'no-access';
  if (!page.right) return 'ok';
  const units = unitId ? ctx.grants.unitIds.filter((id) => id === unitId) : ctx.grants.unitIds;
  const holding = units.filter((id) => holdsIn(ctx, page, id));
  if (holding.length === 0) return 'no-access';
  for (const id of holding) if ((await moduleAvailability(tx, ctx, page.module, id)) === 'usable') return 'ok';
  return 'module';
}

export interface Navigation {
  /** Keys of the pages the menu shows, in the order of `PAGES`. */
  menu: string[];
  /** Keys of what "New" offers. */
  create: string[];
  /** Per type of "New": the hotels where the person may create it and the module is usable for them. */
  createIn: Record<string, string[]>;
}

/** The hotels in which the person holds the page's right and its module is usable for them. */
async function unitsFor(tx: Tx, ctx: AuthContext, page: PageDef): Promise<string[]> {
  const units: string[] = [];
  for (const id of ctx.grants.unitIds) {
    if (holdsIn(ctx, page, id) && (await moduleAvailability(tx, ctx, page.module, id)) === 'usable') units.push(id);
  }
  return units;
}

/** The menu of a person: every page they may open in at least one of their hotels. */
export async function navigationFor(tx: Tx, ctx: AuthContext): Promise<Navigation> {
  const menu: string[] = [];
  for (const page of PAGES) if (!page.hidden && (await pageAccess(tx, ctx, page, null)) === 'ok') menu.push(page.key);
  const createIn: Record<string, string[]> = {};
  for (const type of CREATE_TYPES) {
    const units = await unitsFor(tx, ctx, type);
    if (units.length > 0) createIn[type.key] = units;
  }
  return { menu, create: Object.keys(createIn), createIn };
}

/** The page an address belongs to (its own address, a sub-page, or one of its `also` addresses). */
export function pageForPath(path: string): PageDef | null {
  const clean = path.split('?')[0] ?? '/';
  const under = (href: string) => clean === href || clean.startsWith(`${href}/`);
  if (clean === '/') return PAGES[0] ?? null;
  return [...CREATE_TYPES, ...PAGES].find((page) => page.href !== '/' && (under(page.href) || (page.also ?? []).some(under))) ?? null;
}
