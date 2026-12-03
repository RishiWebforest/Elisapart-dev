// Employees (ADM-19, ADM-20; first slice of build step 3, docs/plans/demo-employees-tasks.md).
// An employee is a group-level record without a hotel of its own: who may see it comes from the
// person's assignments to hotels (employee_units, unit-owned and under row-level security). Every
// read of `employees` therefore goes through `visibleAssignments`; there is no other way in (E-1).
// Working conditions, salary, bank details, own changes and headships (step 3, part 1) are read in `record.ts`.
import { isSameId, isUniqueViolation, raisedByDatabase } from '../../db/conflicts';
import { inOrder, withScope, type Tx } from '../../db/scope';
import { diffChanges, writeAudit } from '../../platform/audit/audit.service';
import { berlinDate, dateOnly, dayOf } from '../../platform/dates';
import { endHeads } from './heads';
import { workingTimeModelsFor } from './working-time.service';
import { AppError } from '../../platform/errors';
import { lockMasterList, lockPerson } from '../../platform/locks';
import { newId } from '../../platform/ids';
import { assertValueUsable } from '../../platform/masterdata/masterdata.service';
import {
  afterName,
  decodeNameCursor,
  encodeNameCursor,
  isUuid,
  likeText,
  pageRequest,
  pageWithin,
  pickLimit,
  sortOf,
  sortText,
  type PickPage,
  type PickQuery,
  type Sort,
} from '../../platform/lists';
import { authorize, can, scopeFilter, type EntityRule } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { assertUserVisible, holdsBeyond, visibleUsersWhere } from '../../platform/rights/visibility';
import { HR_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { releaseShiftsOf } from '../roster/leavers';
import { conditionsOf, type EmployeeConditions } from './record';
import { assignmentSpan, hotelsNowOf, invalidState, lockEmployee, lockUnit, notFound, validation, versionConflict } from './shared';

/** E-10: the list an employee's function is a value of. */
const FUNCTION_LIST = 'employee-function';
const VIEW = 'hr.employee_view';
const CREATE = 'hr.employee_create';
const EDIT = 'hr.employee_edit';
const OFFBOARD = 'hr.offboarding_manage';
const TRANSFER = 'hr.unit_transfer';
const SALARY_EDIT = 'hr.salary_edit';
const USERS_VIEW = 'admin.users_view';
const USERS_MANAGE = 'admin.users_manage';

/** How assignments are filtered for lists: by hotel, "own" through the linked account, department for step 3. */
const ASSIGNMENT_RULE: EntityRule = {
  unitField: 'unitId',
  ownWhere: (ctx) => ({ employee: { user: { is: { id: ctx.principal.userId } } } }),
  departmentField: 'unitDepartmentId',
  // F-12: a department head reaches the people who are in the department today or later, not those who left it.
  departmentWhere: (ids, ctx) => {
    const today = dateOnly(berlinDate(ctx.now));
    return { unitDepartmentId: { in: ids }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: today } }] };
  },
  subjectField: 'employeeId',
};

const numberTaken = () =>
  new AppError('EMPLOYEE_NUMBER_TAKEN', 409, 'This employee number is already in use.', [
    { field: 'employeeNumber', code: 'taken', message: 'Already in use' },
  ]);
const overlap = () => new AppError('PERIOD_OVERLAP', 409, 'The person already belongs to this hotel in that period.');
const departmentNotInHotel = () =>
  new AppError('DEPARTMENT_NOT_IN_HOTEL', 422, 'This department is not switched on for the hotel.', [
    { field: 'unitDepartmentId', code: 'not_in_hotel', message: 'Not a department of this hotel' },
  ]);
const outOfArea = () => new AppError('RECORD_OUT_OF_SCOPE', 403, 'This record is outside your area.');

export type EmployeeStatus = 'ONBOARDING' | 'ACTIVE' | 'EXIT_SCHEDULED' | 'DEACTIVATED';
export const EMPLOYEE_STATUSES: readonly EmployeeStatus[] = ['ONBOARDING', 'ACTIVE', 'EXIT_SCHEDULED', 'DEACTIVATED'];

export interface EmployeeAssignment {
  id: string;
  unitId: string;
  unitName: string;
  unitShortName: string;
  unitDepartmentId: string;
  departmentId: string;
  departmentName: string;
  /** The function: a value of the list `employee-function` (E-10), and its name. */
  functionValueId: string;
  functionTitle: string;
  isHome: boolean;
  effectiveFrom: string;
  /** The first day the assignment no longer counts, or null when it has no end. */
  effectiveTo: string | null;
  period: 'CURRENT' | 'FUTURE' | 'ENDED';
  version: number;
  /** The reader may change or end this assignment: the right to edit employees in this row's hotel. */
  mayEdit: boolean;
}

export interface EmployeeRow {
  id: string;
  employeeNumber: string;
  firstName: string;
  lastName: string;
  status: EmployeeStatus;
  exitDate: string | null;
  departmentName: string | null;
  functionTitle: string | null;
  /** The hotels the person belongs to today, as far as the reader may see them. */
  hotels: { unitId: string; shortName: string }[];
  /** Decision 17 (E-19): how many hotels the person works in today, also those the reader does not see (a count only). */
  hotelCount: number;
  /** The working-time model of today (E-12), German and English. */
  workingTimeModel: string | null;
  workingTimeModelEn: string | null;
  hasAccount: boolean;
}

export interface EmployeeList {
  items: EmployeeRow[];
  pagination: { page: number; limit: number; total: number };
  /** The order the rows are in, as it stands in an address (LS-1). */
  sort: string;
  counts: { active: number; exitScheduled: number; deactivated: number };
  departments: { id: string; name: string }[];
  /** F-33: the models the filter offers (central and the hotel's own). */
  models: { id: string; label: string; labelEn: string | null }[];
  may: { create: boolean };
  /** The next free number, for the "new employee" form. */
  suggestedNumber: string | null;
}

export interface EmployeeDetail extends EmployeeConditions {
  id: string;
  employeeNumber: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  addressStreet: string | null;
  addressPostalCode: string | null;
  addressCity: string | null;
  addressCountry: string | null;
  entryDate: string;
  exitDate: string | null;
  status: EmployeeStatus;
  version: number;
  assignments: EmployeeAssignment[];
  /** The linked account; `canOpen` when the reader may open it in the rights editor. */
  account: { userId: string; displayName: string; status: string; canOpen: boolean } | null;
  may: {
    edit: boolean;
    exit: boolean;
    addHotel: boolean;
    linkAccount: boolean;
    /** E-14, E-15: enter a salary, bank details; see the full bank details. */
    editSalary: boolean;
    editBank: boolean;
    revealBank: boolean;
    /** F-36: the Representation tab is for who keeps substitutes (`admin.substitutes_manage`). */
    representation: boolean;
    /** F-34: the personnel file tab, for who views personnel files in the person's home hotel. */
    personnelFile: boolean;
  };
  /**
   * Only on the answer to a change: the reader no longer sees this person afterwards (E-1), because the
   * change ended their hotel's assignment as of today or earlier. The answer shows the result once more.
   */
  gone?: true;
}

const include = {
  user: { select: { id: true, displayName: true, status: true } },
  terms: {
    orderBy: [{ effectiveFrom: 'desc' as const }, { id: 'desc' as const }],
    select: { effectiveFrom: true, effectiveTo: true, workingTimeModel: { select: { label: true, labels: true } } },
  },
  assignments: {
    orderBy: [{ effectiveFrom: 'asc' as const }, { id: 'asc' as const }],
    include: {
      unit: { select: { id: true, name: true, shortName: true } },
      unitDepartment: { select: { id: true, departmentId: true, department: { select: { name: true } } } },
      functionValue: { select: { id: true, label: true } },
    },
  },
};

/**
 * Employees with the part of each record the reader may see. `shown` (E-8) is the condition for the
 * assignments handed out: those of the hotels where the reader may view employees.
 */
async function loadEmployees(
  tx: Tx,
  where: Record<string, unknown>,
  shown: Record<string, unknown>,
  paging?: { skip: number; take: number },
  sort: Sort<EmployeeSort> = { key: 'name', desc: false },
) {
  const way = sort.desc ? ('desc' as const) : ('asc' as const);
  const byName = [{ lastName: way }, { firstName: way }];
  return tx.employee.findMany({
    where,
    include: { ...include, assignments: { ...include.assignments, where: shown } },
    orderBy: [
      ...(sort.key === 'number' ? [{ employeeNumber: way }] : sort.key === 'status' ? [{ lifecycleStatus: way }, ...byName] : byName),
      { id: way },
    ],
    ...paging,
  });
}

/** LS-1: what the list can be sorted by. */
export const EMPLOYEE_SORTS = ['name', 'number', 'status'] as const;
export type EmployeeSort = (typeof EMPLOYEE_SORTS)[number];

/**
 * E-1: what makes a person visible to the reader. `shown`: the assignments of the hotels where the
 * reader may view employees (scope "own": their own). `visible`: of those, the ones that count for
 * seeing the person at all: an assignment that runs or is planned (it has not ended before today),
 * or the home assignment. A hotel the person has left no longer opens the record (decided 26 Nov 2026).
 */
export async function visibleAssignments(
  tx: Tx,
  ctx: AuthContext,
  unitIds?: readonly string[],
): Promise<{ shown: Record<string, unknown>; visible: Record<string, unknown> }> {
  const shown = await scopeFilter(tx, ctx, VIEW, ASSIGNMENT_RULE, unitIds);
  const today = dateOnly(berlinDate(ctx.now));
  return { shown, visible: { AND: [shown, { OR: [{ isHome: true }, { effectiveTo: null }, { effectiveTo: { gt: today } }] }] } };
}
type Loaded = Awaited<ReturnType<typeof loadEmployees>>[number];
type LoadedAssignment = Loaded['assignments'][number];

function periodOf(row: { effectiveFrom: Date; effectiveTo: Date | null }, today: string): EmployeeAssignment['period'] {
  if (dayOf(row.effectiveFrom) > today) return 'FUTURE';
  if (row.effectiveTo && dayOf(row.effectiveTo) <= today) return 'ENDED';
  return 'CURRENT';
}

function assignmentView(row: LoadedAssignment, today: string, mayEdit = false): EmployeeAssignment {
  return {
    id: row.id,
    unitId: row.unitId,
    unitName: row.unit.name,
    unitShortName: row.unit.shortName,
    unitDepartmentId: row.unitDepartmentId,
    departmentId: row.unitDepartment.departmentId,
    departmentName: row.unitDepartment.department.name,
    functionValueId: row.functionValueId,
    functionTitle: row.functionValue.label,
    isHome: row.isHome,
    effectiveFrom: dayOf(row.effectiveFrom),
    effectiveTo: row.effectiveTo ? dayOf(row.effectiveTo) : null,
    period: periodOf(row, today),
    version: row.version,
    mayEdit,
  };
}

/** The assignment a list row shows: today's home hotel, else another of today, else the newest. */
function mainAssignment(rows: readonly LoadedAssignment[], today: string): LoadedAssignment | null {
  const current = rows.filter((row) => periodOf(row, today) === 'CURRENT');
  return current.find((row) => row.isHome) ?? current[0] ?? rows[rows.length - 1] ?? null;
}

/** The home hotel a change to the person's master data is checked against; null when the reader cannot see it. */
function homeAssignment(rows: readonly LoadedAssignment[], today: string): LoadedAssignment | null {
  const home = rows.filter((row) => row.isHome);
  return home.find((row) => periodOf(row, today) === 'CURRENT') ?? home[home.length - 1] ?? null;
}

function rowOf(employee: Loaded, today: string): EmployeeRow {
  const main = mainAssignment(employee.assignments, today);
  const model = employee.terms.find((row) => dayOf(row.effectiveFrom) <= today && (!row.effectiveTo || dayOf(row.effectiveTo) > today));
  const hotels = new Map<string, string>();
  for (const row of employee.assignments) if (periodOf(row, today) === 'CURRENT') hotels.set(row.unitId, row.unit.shortName);
  return {
    id: employee.id,
    employeeNumber: employee.employeeNumber,
    firstName: employee.firstName,
    lastName: employee.lastName,
    status: employee.lifecycleStatus,
    exitDate: employee.exitDate ? dayOf(employee.exitDate) : null,
    departmentName: main?.unitDepartment.department.name ?? null,
    functionTitle: main?.functionValue.label ?? null,
    hotels: [...hotels].map(([unitId, shortName]) => ({ unitId, shortName })),
    hotelCount: hotels.size,
    workingTimeModel: model?.workingTimeModel.label ?? null,
    workingTimeModelEn: (model?.workingTimeModel.labels as { en?: string } | null)?.en ?? null,
    hasAccount: employee.user !== null,
  };
}

// ── Reading ──────────────────────────────────────────────────────────────────

export interface EmployeeQuery {
  unitId?: string | null;
  /** A department of the central list. */
  departmentId?: string | null;
  /** F-33: the working-time model the person has today. */
  workingTimeModelId?: string | null;
  status?: EmployeeStatus | null;
  showDeactivated?: boolean;
  q?: string | null;
  /** LS-1: one of `EMPLOYEE_SORTS`, `-` in front for descending. */
  sort?: string | null;
  page?: number;
  limit?: number;
}

/** ADM-19: the employees of the reader's hotels, or of one of them. */
export async function listEmployees(ctx: AuthContext, query: EmployeeQuery = {}): Promise<EmployeeList> {
  const asked = pageRequest(query);
  const { limit } = asked;
  const sort = sortOf(query.sort, EMPLOYEE_SORTS, { key: 'name', desc: false });
  const unitId = query.unitId ?? null;
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW, { unitId: unitId ?? 'ANY', access: 'read' });
    const today = berlinDate(ctx.now);
    const { shown, visible } = await visibleAssignments(tx, ctx, unitId ? [unitId] : undefined);
    const inArea = { assignments: { some: visible } };
    const conditions: Record<string, unknown>[] = [inArea];
    if (query.departmentId) {
      // An id that is not one names no department (LS-2). The department a person is in today, or will
      // be in: someone who left it is not found under it any more (review 03, F-11).
      const inDepartment = isUuid(query.departmentId)
        ? { unitDepartment: { departmentId: query.departmentId }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: dateOnly(today) } }] }
        : { id: { in: [] } };
      conditions.push({ assignments: { some: { AND: [visible, inDepartment] } } });
    }
    if (query.workingTimeModelId) {
      // F-33: the model of today's working conditions; an id that is not one finds nobody (LS-2).
      const day = dateOnly(today);
      conditions.push(
        isUuid(query.workingTimeModelId)
          ? {
              terms: {
                some: {
                  workingTimeModelId: query.workingTimeModelId,
                  effectiveFrom: { lte: day },
                  OR: [{ effectiveTo: null }, { effectiveTo: { gt: day } }],
                },
              },
            }
          : { id: { in: [] } },
      );
    }
    if (query.status) conditions.push({ lifecycleStatus: query.status });
    else if (!query.showDeactivated) conditions.push({ lifecycleStatus: { not: 'DEACTIVATED' } });
    // F-12: the signs % and _ are searched for as they stand.
    for (const word of (query.q ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 5).map(likeText)) {
      conditions.push({
        OR: [
          { firstName: { contains: word, mode: 'insensitive' } },
          { lastName: { contains: word, mode: 'insensitive' } },
          { employeeNumber: { startsWith: word, mode: 'insensitive' } },
        ],
      });
    }
    const where = { AND: conditions };
    const total = await tx.employee.count({ where });
    const page = pageWithin(asked.page, limit, total);
    const [employees, grouped, departments, mayCreate] = await inOrder([
      () => loadEmployees(tx, where, shown, { skip: (page - 1) * limit, take: limit }, sort),
      () => tx.employee.groupBy({ by: ['lifecycleStatus'], where: inArea, _count: { _all: true } }),
      () =>
        tx.unitDepartment.findMany({
          where: { ...(unitId ? { unitId } : {}), active: true },
          select: { department: { select: { id: true, name: true, sortOrder: true } } },
        }),
      () => can(tx, ctx, CREATE, { unitId: unitId ?? 'ANY', access: 'write' }),
    ]);
    const countOf = (status: EmployeeStatus) => grouped.find((g) => g.lifecycleStatus === status)?._count._all ?? 0;
    const distinct = new Map(departments.map(({ department }) => [department.id, department]));
    let suggestedNumber: string | null = null;
    if (mayCreate) {
      // Only the highest number leaves the table: it says nothing about any one person.
      const highest = await tx.$queryRaw<{ max: number | null }[]>`
        SELECT max(employee_number::int) AS max FROM employees WHERE employee_number ~ '^[0-9]{1,8}$'`;
      suggestedNumber = String((highest[0]?.max ?? 1000) + 1);
    }
    return {
      // Decision 17: the count of hotels through the one approved read across hotels (a number, never a row).
      items: await (async () => {
        const rows = employees.map((employee) => rowOf(employee, today));
        // Review 06, F-20: one query for the page, not one per row.
        const now = await hotelsNowOf(
          tx,
          rows.map((row) => row.id),
        );
        for (const row of rows) row.hotelCount = Math.max(row.hotels.length, now.get(row.id) ?? 0);
        return rows;
      })(),
      pagination: { page, limit, total },
      sort: sortText(sort),
      counts: {
        active: countOf('ACTIVE') + countOf('ONBOARDING'),
        exitScheduled: countOf('EXIT_SCHEDULED'),
        deactivated: countOf('DEACTIVATED'),
      },
      departments: [...distinct.values()]
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'de'))
        .map(({ id, name }) => ({ id, name })),
      models: (await workingTimeModelsFor(tx, unitId ?? null)).map(({ id, label, labelEn }) => ({ id, label, labelEn })),
      may: { create: mayCreate },
      suggestedNumber,
    };
  });
}

/** E-1: the employee if the reader may see one of the person's assignments; "not found" otherwise. */
export async function loadVisible(tx: Tx, ctx: AuthContext, id: string): Promise<Loaded> {
  if (!isUuid(id)) throw notFound();
  const { shown, visible } = await visibleAssignments(tx, ctx);
  const [employee] = await loadEmployees(tx, { id, assignments: { some: visible } }, shown);
  if (!employee) throw notFound();
  return employee;
}

export async function detailOf(
  tx: Tx,
  ctx: AuthContext,
  employee: Loaded,
  options: { revealSalary?: boolean; view?: boolean } = {},
): Promise<EmployeeDetail> {
  const today = berlinDate(ctx.now);
  const home = homeAssignment(employee.assignments, today);
  const mayAt = (key: string) => (home ? can(tx, ctx, key, { unitId: home.unitId, access: 'write' }) : Promise.resolve(false));
  const units = [...new Set(employee.assignments.map((row) => row.unitId))];
  const [edit, exit, editSalary, editBank, revealBank, addHotel, manageUsers, openAccount, representation, personnelFile] = await inOrder([
    () => mayAt(EDIT),
    () => mayAt(OFFBOARD),
    () => mayAt('hr.salary_edit'),
    () => mayAt('hr.bank_edit'),
    () =>
      home
        ? can(tx, ctx, 'hr.bank_view', { unitId: home.unitId, access: 'read', record: { subjectEmployeeId: employee.id } })
        : Promise.resolve(false),
    () => can(tx, ctx, TRANSFER, { unitId: 'ANY', access: 'write' }),
    () => can(tx, ctx, USERS_MANAGE, { unitId: 'ANY', access: 'write' }),
    () =>
      employee.user
        ? tx.user.findFirst({ where: { id: employee.user.id, ...visibleUsersWhere(ctx, USERS_VIEW, ctx.now) }, select: { id: true } })
        : Promise.resolve(null),
    () => can(tx, ctx, 'admin.substitutes_manage', { unitId: 'ANY', access: 'read' }),
    () =>
      home
        ? can(tx, ctx, 'hr.personnel_file_view', { unitId: home.unitId, access: 'read', record: { subjectEmployeeId: employee.id } })
        : Promise.resolve(false),
  ]);
  // The buttons on an assignment follow the right in that assignment's hotel (the server asks there too).
  const editIn = new Map<string, boolean>();
  for (const unitId of units) editIn.set(unitId, await can(tx, ctx, EDIT, { unitId, access: 'write' }));
  // F-33 (review 05): the salary is revealed, and logged, only when the record is viewed; the answer to a change holds it back.
  const conditions = await conditionsOf(tx, ctx, employee.id, home?.unitId ?? null, {
    mayNotice: edit,
    shownUnitIds: units,
    revealSalary: options.revealSalary ?? (options.view ? undefined : false),
  });
  return {
    ...conditions,
    id: employee.id,
    employeeNumber: employee.employeeNumber,
    firstName: employee.firstName,
    lastName: employee.lastName,
    email: employee.email,
    phone: employee.phone,
    addressStreet: employee.addressStreet,
    addressPostalCode: employee.addressPostalCode,
    addressCity: employee.addressCity,
    addressCountry: employee.addressCountry,
    entryDate: dayOf(employee.entryDate),
    exitDate: employee.exitDate ? dayOf(employee.exitDate) : null,
    status: employee.lifecycleStatus,
    version: employee.version,
    assignments: employee.assignments.map((row) => assignmentView(row, today, editIn.get(row.unitId) ?? false)),
    account: employee.user
      ? { userId: employee.user.id, displayName: employee.user.displayName, status: employee.user.status, canOpen: openAccount !== null }
      : null,
    may: {
      edit,
      exit,
      addHotel: addHotel && edit,
      linkAccount: edit && manageUsers,
      editSalary,
      editBank,
      revealBank: revealBank || employee.user?.id === ctx.principal.userId,
      representation: Boolean(representation),
      personnelFile: Boolean(personnelFile),
    },
  };
}

/**
 * F-16 (review 05): a corrected entry date takes the first row of the working conditions and of the
 * salary along, when it starts on the old entry date; a row that starts later is left (the days between
 * stay without one, as before), and a first row that would start before the new entry, or end before it, is
 * refused: it was changed since and is corrected by hand first.
 */
async function moveFirstRows(
  tx: Tx,
  ctx: AuthContext,
  homeUnitId: string,
  employeeId: string,
  from: Date,
  to: Date,
): Promise<Array<{ field: string; old: string; new: string; sensitivity?: string }>> {
  const tables = [
    { name: 'terms', first: await tx.employeeTerms.findFirst({ where: { employeeId }, orderBy: { effectiveFrom: 'asc' } }) },
    { name: 'salary', first: await tx.employeeSalary.findFirst({ where: { employeeId }, orderBy: { effectiveFrom: 'asc' } }) },
  ] as const;
  const moved: Array<{ field: string; old: string; new: string; sensitivity?: string }> = [];
  for (const { name, first } of tables) {
    if (!first) continue;
    const startsOnEntry = first.effectiveFrom.getTime() === from.getTime();
    if (!startsOnEntry) {
      if (first.effectiveFrom < to) throw validation('entryDate', `before_${name}`, 'Dated rows start before this entry date.');
      continue;
    }
    if (first.effectiveTo && first.effectiveTo <= to)
      throw validation('entryDate', `after_${name}`, 'A dated row ends before this entry date.');
    if (name === 'terms') {
      await tx.employeeTerms.update({ where: { id: first.id }, data: { effectiveFrom: to } });
      moved.push({ field: 'termsFrom', old: dayOf(from), new: dayOf(to) });
    } else {
      // Review 06, F-18: the salary moves only with the right that enters salaries, and its line in the
      // history is shown only to who may see salaries.
      await authorize(tx, ctx, SALARY_EDIT, { unitId: homeUnitId, access: 'write', record: { subjectEmployeeId: employeeId } });
      await tx.employeeSalary.update({ where: { id: first.id }, data: { effectiveFrom: to } });
      moved.push({ field: 'salaryFrom', old: dayOf(from), new: dayOf(to), sensitivity: 'hr.employee.salary' });
    }
  }
  return moved;
}

/** ADM-20: one employee with assignments, linked account and history. */
export async function getEmployee(ctx: AuthContext, id: string): Promise<EmployeeDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW, { unitId: 'ANY', access: 'read' });
    return detailOf(tx, ctx, await loadVisible(tx, ctx, id), { view: true });
  });
}

// ── Creating and changing ────────────────────────────────────────────────────

/** E-4: the department must be switched on in the hotel. Call with the hotel locked. */
async function activeDepartment(tx: Tx, unitId: string, unitDepartmentId: string): Promise<void> {
  const row = await tx.unitDepartment.findFirst({
    where: { id: unitDepartmentId, unitId, active: true, department: { active: true } },
    select: { id: true },
  });
  if (!row) throw departmentNotInHotel();
}

export interface EmployeeMasterData {
  employeeNumber: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  addressStreet?: string | null;
  addressPostalCode?: string | null;
  addressCity?: string | null;
  addressCountry?: string | null;
  entryDate: string;
}

export interface CreateEmployeeInput extends EmployeeMasterData {
  /** The home hotel, with department and function from the entry date. */
  unitId: string;
  unitDepartmentId: string;
  /** E-10: an active value of the list `employee-function` the hotel may use. */
  functionValueId: string;
}

const clean = (value: string | null | undefined) => value?.trim() || null;

function masterData(input: EmployeeMasterData) {
  return {
    employeeNumber: input.employeeNumber.trim(),
    firstName: input.firstName.trim(),
    lastName: input.lastName.trim(),
    email: input.email.trim().toLowerCase(),
    phone: input.phone.trim(),
    addressStreet: clean(input.addressStreet),
    addressPostalCode: clean(input.addressPostalCode),
    addressCity: clean(input.addressCity),
    addressCountry: clean(input.addressCountry),
    entryDate: dateOnly(input.entryDate),
  };
}

/** "New employee": the record and its home hotel from the entry date. The same request sent twice returns the record. */
export async function createEmployee(ctx: AuthContext, id: string, input: CreateEmployeeInput): Promise<EmployeeDetail> {
  const again = () =>
    withScope(scopeOf(ctx), async (tx) => {
      const { shown, visible } = await visibleAssignments(tx, ctx);
      const [existing] = await loadEmployees(tx, { id, assignments: { some: visible } }, shown);
      return existing ? detailOf(tx, ctx, existing) : null;
    });
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, CREATE, { unitId: input.unitId, access: 'write' });
    if (await tx.employee.findUnique({ where: { id }, select: { id: true } })) {
      // An id that exists is this request sent again, or someone else's record: never a second write.
      return detailOf(tx, ctx, await loadVisible(tx, ctx, id));
    }
    await lockUnit(tx, input.unitId);
    // X-19: the same request sent twice at once waited for the lock above; the first one has made the record.
    if (await tx.employee.findUnique({ where: { id }, select: { id: true } })) return detailOf(tx, ctx, await loadVisible(tx, ctx, id));
    await activeDepartment(tx, input.unitId, input.unitDepartmentId);
    const functionName = await assertValueUsable(tx, FUNCTION_LIST, input.unitId, input.functionValueId, 'functionValueId');
    const data = masterData(input);
    if (await tx.employee.findUnique({ where: { employeeNumber: data.employeeNumber }, select: { id: true } })) throw numberTaken();
    const by = ctx.principal.userId;
    // Step 3, part 3 (ON-1, decision 9): a new employee starts in onboarding.
    await tx.employee.create({ data: { id, ...data, lifecycleStatus: 'ONBOARDING', createdById: by, updatedById: by } });
    await tx.employeeUnit.create({
      data: {
        id: newId(),
        unitId: input.unitId,
        employeeId: id,
        effectiveFrom: data.entryDate,
        isHome: true,
        unitDepartmentId: input.unitDepartmentId,
        functionValueId: input.functionValueId,
        createdById: by,
        updatedById: by,
      },
    });
    await writeAudit(tx, actorOf(ctx, input.unitId), {
      unitId: input.unitId,
      module: 'hr',
      entityType: 'Employee',
      entityId: id,
      action: 'CREATE',
      changes: [
        { field: 'employeeNumber', old: null, new: data.employeeNumber },
        { field: 'name', old: null, new: `${data.firstName} ${data.lastName}` },
        { field: 'entryDate', old: null, new: input.entryDate },
        { field: 'function', old: null, new: functionName },
      ],
    });
    return detailOf(tx, ctx, await loadVisible(tx, ctx, id));
  }).catch(async (error: unknown) => {
    if (!isUniqueViolation(error)) throw error;
    const existing = await again();
    if (existing) return existing;
    // The id of a record this reader cannot see does not exist for them; any other unique rule is the number.
    if (isSameId(error)) throw notFound();
    throw numberTaken();
  });
}

/**
 * The start of every change to one employee: lock the record, read it as the actor may see it, and
 * check the right in the person's home hotel. Master data belongs to the home hotel; someone who
 * sees the person only through another hotel may not change it.
 */
export async function forChange(
  tx: Tx,
  ctx: AuthContext,
  id: string,
  key: string,
  version?: number,
): Promise<{ employee: Loaded; home: LoadedAssignment }> {
  await lockEmployee(tx, id);
  const employee = await loadVisible(tx, ctx, id);
  const home = homeAssignment(employee.assignments, berlinDate(ctx.now));
  if (!home) {
    // A view never changes anything, whatever the person could do.
    await authorize(tx, ctx, key, { unitId: 'ANY', access: 'write' });
    throw outOfArea();
  }
  await authorize(tx, ctx, key, { unitId: home.unitId, access: 'write', record: { subjectEmployeeId: id } });
  if (version !== undefined && employee.version !== version) throw versionConflict();
  return { employee, home };
}

/** "Edit master data" (ADM-20). */
export async function updateEmployee(
  ctx: AuthContext,
  id: string,
  input: EmployeeMasterData & { version: number },
): Promise<EmployeeDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    const { employee, home } = await forChange(tx, ctx, id, EDIT, input.version);
    const data = masterData(input);
    if (employee.exitDate && data.entryDate > employee.exitDate)
      throw validation('entryDate', 'after_exit', 'The entry date is after the exit date.');
    // E-9: no assignment, in any hotel, may start before the person entered. A single assignment that
    // still starts on the old entry date moves along (below); every other case is refused.
    let movesAlong = false;
    if (data.entryDate.getTime() !== employee.entryDate.getTime()) {
      const all = await assignmentSpan(tx, id);
      const [only] = employee.assignments;
      movesAlong = all.count === 1 && employee.assignments.length === 1 && only?.effectiveFrom.getTime() === employee.entryDate.getTime();
      if (!movesAlong && all.earliest && data.entryDate > all.earliest) {
        throw validation('entryDate', 'after_assignment', 'The entry date is after the start of an assignment.');
      }
    }
    if (data.employeeNumber !== employee.employeeNumber) {
      if (await tx.employee.findUnique({ where: { employeeNumber: data.employeeNumber }, select: { id: true } })) throw numberTaken();
    }
    const before = {
      employeeNumber: employee.employeeNumber,
      firstName: employee.firstName,
      lastName: employee.lastName,
      email: employee.email,
      phone: employee.phone,
      addressStreet: employee.addressStreet,
      addressPostalCode: employee.addressPostalCode,
      addressCity: employee.addressCity,
      addressCountry: employee.addressCountry,
      entryDate: dayOf(employee.entryDate),
    };
    const changes = diffChanges(before, { ...data, entryDate: input.entryDate });
    if (changes.length > 0) {
      await tx.employee.update({ where: { id }, data: { ...data, version: { increment: 1 }, updatedById: ctx.principal.userId } });
      // A corrected entry date moves the first assignment along, while it is still the only one.
      const [only] = employee.assignments;
      if (movesAlong && only) {
        await tx.employeeUnit.update({ where: { id: only.id }, data: { effectiveFrom: data.entryDate, version: { increment: 1 } } });
      }
      // F-16: the first working conditions and the first salary move with the entry date.
      const moved =
        data.entryDate.getTime() !== employee.entryDate.getTime()
          ? await moveFirstRows(tx, ctx, home.unitId, id, employee.entryDate, data.entryDate)
          : [];
      await writeAudit(tx, actorOf(ctx, home.unitId), {
        unitId: home.unitId,
        module: 'hr',
        entityType: 'Employee',
        entityId: id,
        action: 'UPDATE',
        changes: [...changes, ...moved],
      });
    }
    return detailOf(tx, ctx, await loadVisible(tx, ctx, id));
  }).catch((error: unknown) => {
    if (isUniqueViolation(error)) throw numberTaken();
    throw error;
  });
}

/** E-5: "Set exit date". The person stays active until the day; deactivation is part of offboarding (step 3). */
export async function setExitDate(
  ctx: AuthContext,
  id: string,
  input: { version: number; exitDate: string; reason?: string | null },
): Promise<EmployeeDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    const { employee, home } = await forChange(tx, ctx, id, OFFBOARD, input.version);
    if (employee.lifecycleStatus === 'DEACTIVATED') {
      throw invalidState('An exit date can be set only for an employee who is not deactivated.');
    }
    const exitDate = dateOnly(input.exitDate);
    if (exitDate < employee.entryDate) throw validation('exitDate', 'before_entry', 'The exit date is before the entry date.');
    // E-18: not before today without a reason; not before the start of an assignment that runs or is planned.
    const reason = input.reason?.trim() || null;
    if (input.exitDate < berlinDate(ctx.now) && !reason) throw validation('reason', 'required', 'An exit date in the past needs a reason.');
    // F-16: the assignments of every hotel count, through the one approved read across hotels (a date only).
    const span = await assignmentSpan(tx, id);
    if (span.latest && span.latest > exitDate)
      throw validation('exitDate', 'before_assignment', 'An assignment starts after this exit date.');
    // Review 05, F-07 (decision 7), review 06, F-02 (decision 3) and review 07, F-01 (decision 3): a person
    // whose account holds a role or a right given by hand, running or planned, beyond where the actor manages
    // offboarding (another hotel, a group of hotels, the group, Super Admin) is let go only by who manages
    // that account on the Users page. Both checks are the Users page's own rule (`visibility.ts`).
    const linked = await tx.user.findFirst({ where: { employeeId: id }, select: { id: true } });
    if (linked && (await holdsBeyond(tx, ctx, OFFBOARD, linked.id))) await assertUserVisible(tx, ctx, USERS_MANAGE, linked.id, 'write');
    // Review 07, F-15: a department head planned to start after this exit would run past it; the twin, a head
    // set after the exit, is refused by `setDepartmentHead`.
    // A withdrawn head (an empty period) does not count.
    const laterHeads = await tx.departmentHead.findMany({
      where: { employeeId: id, effectiveFrom: { gt: exitDate } },
      select: { effectiveFrom: true, effectiveTo: true },
    });
    if (laterHeads.some((head) => head.effectiveTo === null || head.effectiveTo > head.effectiveFrom))
      throw invalidState('This person is department head from a day after this exit date.');
    // Review 06, F-02 (decision 3): any exit date before today is "deactivate now" within the delay, and
    // needs its right (offboarding and accounts in the home hotel), not only one whose deactivation day
    // has passed. Review 07, F-15: so is an exit whose deactivation day is today (a delay of 0 days), and
    // nobody sets such an exit for themselves, as nobody deactivates themselves.
    const delay = await getSetting(tx, HR_SETTINGS.deactivationDelayDays);
    const today = new Date(`${berlinDate(ctx.now)}T00:00:00Z`);
    const immediate = exitDate < today || exitDate.getTime() + delay * 86_400_000 <= today.getTime();
    if (immediate && linked?.id === ctx.principal.userId) throw invalidState('You cannot set your own exit date for now or the past.');
    if (immediate) await authorize(tx, ctx, USERS_MANAGE, { unitId: home.unitId, access: 'write' });
    await tx.employee.update({
      where: { id },
      data: { exitDate, lifecycleStatus: 'EXIT_SCHEDULED', version: { increment: 1 }, updatedById: ctx.principal.userId },
    });
    await writeAudit(tx, actorOf(ctx, home.unitId), {
      unitId: home.unitId,
      module: 'hr',
      entityType: 'Employee',
      entityId: id,
      action: 'STATUS_CHANGE',
      changes: [
        { field: 'status', old: employee.lifecycleStatus, new: 'EXIT_SCHEDULED' },
        { field: 'exitDate', old: employee.exitDate ? dayOf(employee.exitDate) : null, new: input.exitDate },
      ],
      reason: reason ?? undefined,
    });
    // Review 08, F-01 (decision 2): the draft shifts after the exit day go, in every hotel (plan decision 3).
    await releaseShiftsOf(tx, id, { from: dayAfter(input.exitDate), reason: 'exit', actor: actorOf(ctx, home.unitId), now: ctx.now });
    return detailOf(tx, ctx, await loadVisible(tx, ctx, id));
  });
}

const dayAfter = (day: string) => dayOf(new Date(dateOnly(day).getTime() + 86_400_000));

/** "Cancel exit" (OF-5): back to active (or to onboarding, when it was never finished); the exit date is removed. */
export async function cancelExit(ctx: AuthContext, id: string, input: { version: number }): Promise<EmployeeDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    const { employee, home } = await forChange(tx, ctx, id, OFFBOARD, input.version);
    if (employee.lifecycleStatus !== 'EXIT_SCHEDULED') throw invalidState('No exit is scheduled for this employee.');
    const back = employee.onboardedAt ? ('ACTIVE' as const) : ('ONBOARDING' as const);
    await tx.employee.update({
      where: { id },
      data: { exitDate: null, lifecycleStatus: back, version: { increment: 1 }, updatedById: ctx.principal.userId },
    });
    await writeAudit(tx, actorOf(ctx, home.unitId), {
      unitId: home.unitId,
      module: 'hr',
      entityType: 'Employee',
      entityId: id,
      action: 'STATUS_CHANGE',
      changes: [
        { field: 'status', old: 'EXIT_SCHEDULED', new: back },
        { field: 'exitDate', old: employee.exitDate ? dayOf(employee.exitDate) : null, new: null },
      ],
    });
    return detailOf(tx, ctx, await loadVisible(tx, ctx, id));
  });
}

// ── Assignments to hotels ────────────────────────────────────────────────────

const databaseOverlap = (error: unknown) =>
  raisedByDatabase(error, 'employee_units_no_overlap') || raisedByDatabase(error, 'employee_units_one_home');

async function auditAssignment(
  tx: Tx,
  ctx: AuthContext,
  employeeId: string,
  unitId: string,
  assignmentId: string,
  action: 'CREATE' | 'UPDATE',
  changes: { field: string; old: unknown; new: unknown }[],
): Promise<void> {
  await writeAudit(tx, actorOf(ctx, unitId), {
    unitId,
    module: 'hr',
    entityType: 'EmployeeUnit',
    entityId: assignmentId,
    root: { entityType: 'Employee', entityId: employeeId },
    action,
    changes,
  });
}

export interface ChangeAssignmentInput {
  version: number;
  /** The day the new department or function counts from; the assignment's own first day corrects it in place. */
  effectiveFrom: string;
  unitDepartmentId: string;
  functionValueId: string;
}

/** "Change department or function from a date": the running row ends on that day and a new one starts. */
export async function changeAssignment(
  ctx: AuthContext,
  employeeId: string,
  assignmentId: string,
  input: ChangeAssignmentInput,
): Promise<EmployeeDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    await lockEmployee(tx, employeeId);
    const employee = await loadVisible(tx, ctx, employeeId);
    const row = employee.assignments.find((a) => a.id === assignmentId);
    if (!row) throw notFound();
    await authorize(tx, ctx, EDIT, { unitId: row.unitId, access: 'write', record: { subjectEmployeeId: employeeId } });
    if (row.version !== input.version) throw versionConflict();
    if (row.effectiveTo) throw invalidState('This assignment has an end already; change the one that follows it.');
    const from = dateOnly(input.effectiveFrom);
    if (from < row.effectiveFrom) throw validation('effectiveFrom', 'before_start', 'The date is before the start of this assignment.');
    await lockUnit(tx, row.unitId);
    await activeDepartment(tx, row.unitId, input.unitDepartmentId);
    // MD-10 (review 04, F-23): a merge of a list value moves the assignments that carry it to the central
    // value, under the list's lock and without this person's lock. So the function is looked at again under
    // the list's lock (taken last, as the lock order has it): if a merge moved this row meanwhile, the change
    // is answered "changed meanwhile" and never writes the merged value back.
    await lockMasterList(tx, FUNCTION_LIST, 'shared');
    const current = await tx.employeeUnit.findUnique({ where: { id: row.id }, select: { functionValueId: true } });
    if (current?.functionValueId !== row.functionValueId) throw versionConflict();
    // E-10: a new function is an active value the hotel may use. The one the row has stays, also when
    // it was deactivated since: a deactivated value stays on old records.
    const functionName =
      input.functionValueId === row.functionValueId
        ? row.functionValue.label
        : await assertValueUsable(tx, FUNCTION_LIST, row.unitId, input.functionValueId, 'functionValueId');
    const by = ctx.principal.userId;
    const changes: { field: string; old: unknown; new: unknown }[] = [
      ...(input.unitDepartmentId !== row.unitDepartmentId
        ? [{ field: 'department', old: row.unitDepartment.department.name, new: await departmentName(tx, input.unitDepartmentId) }]
        : []),
      ...(input.functionValueId !== row.functionValueId ? [{ field: 'function', old: row.functionValue.label, new: functionName }] : []),
    ];
    if (changes.length === 0) return detailOf(tx, ctx, employee);
    changes.push({ field: 'effectiveFrom', old: null, new: input.effectiveFrom });
    if (from.getTime() === row.effectiveFrom.getTime()) {
      await tx.employeeUnit.update({
        where: { id: row.id },
        data: {
          unitDepartmentId: input.unitDepartmentId,
          functionValueId: input.functionValueId,
          version: { increment: 1 },
          updatedById: by,
        },
      });
      await auditAssignment(tx, ctx, employeeId, row.unitId, row.id, 'UPDATE', changes);
    } else {
      await tx.employeeUnit.update({ where: { id: row.id }, data: { effectiveTo: from, version: { increment: 1 }, updatedById: by } });
      const id = newId();
      await tx.employeeUnit.create({
        data: {
          id,
          unitId: row.unitId,
          employeeId,
          effectiveFrom: from,
          isHome: row.isHome,
          unitDepartmentId: input.unitDepartmentId,
          functionValueId: input.functionValueId,
          homeOfficeAllowed: row.homeOfficeAllowed,
          createdById: by,
          updatedById: by,
        },
      });
      await auditAssignment(tx, ctx, employeeId, row.unitId, id, 'UPDATE', changes);
    }
    return detailOf(tx, ctx, await loadVisible(tx, ctx, employeeId));
  }).catch((error: unknown) => {
    if (databaseOverlap(error)) throw overlap();
    throw error;
  });
}

async function departmentName(tx: Tx, unitDepartmentId: string): Promise<string | null> {
  const row = await tx.unitDepartment.findUnique({ where: { id: unitDepartmentId }, select: { department: { select: { name: true } } } });
  return row?.department.name ?? null;
}

export interface AddAssignmentInput {
  unitId: string;
  unitDepartmentId: string;
  functionValueId: string;
  effectiveFrom: string;
}

/** "Add hotel": a further hotel next to the home hotel, from a date (E-3). */
export async function addAssignment(
  ctx: AuthContext,
  employeeId: string,
  assignmentId: string,
  input: AddAssignmentInput,
): Promise<EmployeeDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    await lockEmployee(tx, employeeId);
    const employee = await loadVisible(tx, ctx, employeeId);
    await authorize(tx, ctx, TRANSFER, { unitId: input.unitId, access: 'write', record: { subjectEmployeeId: employeeId } });
    // Review 03, F-21: what the screen asks for ("Add hotel" shows with both): the edit right in the home hotel too.
    const home = homeAssignment(employee.assignments, berlinDate(ctx.now));
    if (home) await authorize(tx, ctx, EDIT, { unitId: home.unitId, access: 'write', record: { subjectEmployeeId: employeeId } });
    if (employee.assignments.some((a) => a.id === assignmentId)) return detailOf(tx, ctx, employee);
    if (employee.lifecycleStatus === 'DEACTIVATED') throw invalidState('This employee is deactivated.');
    const from = dateOnly(input.effectiveFrom);
    if (from < employee.entryDate) throw validation('effectiveFrom', 'before_entry', 'The date is before the entry date.');
    // E-18: a further hotel cannot start on or after the exit date.
    if (employee.exitDate && from >= employee.exitDate)
      throw validation('effectiveFrom', 'after_exit', 'The date is on or after the exit date.');
    await lockUnit(tx, input.unitId);
    await activeDepartment(tx, input.unitId, input.unitDepartmentId);
    const functionName = await assertValueUsable(tx, FUNCTION_LIST, input.unitId, input.functionValueId, 'functionValueId');
    const taken = await tx.employeeUnit.findFirst({
      where: { employeeId, unitId: input.unitId, OR: [{ effectiveTo: null }, { effectiveTo: { gt: from } }] },
      select: { id: true },
    });
    if (taken) throw overlap();
    const by = ctx.principal.userId;
    await tx.employeeUnit.create({
      data: {
        id: assignmentId,
        unitId: input.unitId,
        employeeId,
        effectiveFrom: from,
        isHome: false,
        unitDepartmentId: input.unitDepartmentId,
        functionValueId: input.functionValueId,
        createdById: by,
        updatedById: by,
      },
    });
    await auditAssignment(tx, ctx, employeeId, input.unitId, assignmentId, 'CREATE', [
      { field: 'hotel', old: null, new: input.unitId },
      { field: 'department', old: null, new: await departmentName(tx, input.unitDepartmentId) },
      { field: 'function', old: null, new: functionName },
      { field: 'effectiveFrom', old: null, new: input.effectiveFrom },
    ]);
    return detailOf(tx, ctx, await loadVisible(tx, ctx, employeeId));
  }).catch(async (error: unknown) => {
    // X-19 (review 03, F-21): the id exists already. This person's own (the same request twice at the same
    // moment): the assignment the first one made. Someone else's: "not found", never "period overlap".
    if (isSameId(error)) {
      return withScope(scopeOf(ctx), async (tx) => {
        const employee = await loadVisible(tx, ctx, employeeId);
        if (!employee.assignments.some((a) => a.id === assignmentId)) throw notFound();
        return detailOf(tx, ctx, employee);
      });
    }
    if (databaseOverlap(error) || isUniqueViolation(error)) throw overlap();
    throw error;
  });
}

/** "End hotel assignment": a further hotel ends on a day. The home hotel ends with the exit or a hotel change (step 3). */
export async function endAssignment(
  ctx: AuthContext,
  employeeId: string,
  assignmentId: string,
  input: { version: number; effectiveTo: string },
): Promise<EmployeeDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    await lockEmployee(tx, employeeId);
    const employee = await loadVisible(tx, ctx, employeeId);
    const row = employee.assignments.find((a) => a.id === assignmentId);
    if (!row) throw notFound();
    await authorize(tx, ctx, EDIT, { unitId: row.unitId, access: 'write', record: { subjectEmployeeId: employeeId } });
    if (row.version !== input.version) throw versionConflict();
    if (row.isHome) throw invalidState('The home hotel cannot be ended here.');
    if (row.effectiveTo) throw invalidState('This assignment has an end already.');
    const to = dateOnly(input.effectiveTo);
    if (to <= row.effectiveFrom) throw validation('effectiveTo', 'before_start', 'The end is not after the start of this assignment.');
    await tx.employeeUnit.update({
      where: { id: row.id },
      data: { effectiveTo: to, version: { increment: 1 }, updatedById: ctx.principal.userId },
    });
    await auditAssignment(tx, ctx, employeeId, row.unitId, row.id, 'UPDATE', [{ field: 'effectiveTo', old: null, new: input.effectiveTo }]);
    // F-12: being head in that hotel ends with the assignment there.
    await endHeads(tx, { employeeId, unitId: row.unitId }, input.effectiveTo, actorOf(ctx, row.unitId), 'assignment ended', ctx.now);
    // Review 08, F-01 (decision 2): the draft shifts there from its end day (the first day without it) go.
    await releaseShiftsOf(tx, employeeId, {
      from: input.effectiveTo,
      unitId: row.unitId,
      reason: 'assignment ended',
      actor: actorOf(ctx, row.unitId),
      now: ctx.now,
    });
    // E-1: an end that is today or earlier takes the person out of this hotel's sight. The change is
    // kept, and its answer shows the result one last time, marked `gone`.
    const { shown, visible } = await visibleAssignments(tx, ctx);
    const [still] = await loadEmployees(tx, { id: employeeId, assignments: { some: visible } }, shown);
    if (still) return detailOf(tx, ctx, still);
    const [last] = await loadEmployees(tx, { id: employeeId, assignments: { some: shown } }, shown);
    if (!last) throw notFound();
    return { ...(await detailOf(tx, ctx, last)), gone: true };
  });
}

// ── The linked account ───────────────────────────────────────────────────────

const alreadyLinked = () => new AppError('ACCOUNT_ALREADY_LINKED', 409, 'This account or this employee is linked already.');

export interface LinkableAccount {
  userId: string;
  displayName: string;
  email: string;
}

/**
 * Internal accounts the actor may see that belong to no employee yet (picker COM-30): searched by name
 * or address and handed out in parts (rule PK-1).
 */
export async function listLinkableAccounts(
  ctx: AuthContext,
  employeeId: string,
  query: PickQuery = {},
): Promise<PickPage<LinkableAccount>> {
  const limit = pickLimit(query.limit);
  const q = likeText((query.q ?? '').trim());
  const after = query.cursor ? decodeNameCursor(query.cursor) : null;
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW, { unitId: 'ANY', access: 'read' });
    await loadVisible(tx, ctx, employeeId);
    await authorize(tx, ctx, USERS_MANAGE, { unitId: 'ANY', access: 'read' });
    const users = await tx.user.findMany({
      where: {
        AND: [
          { kind: 'INTERNAL', employeeId: null, status: { not: 'DEACTIVATED' }, ...visibleUsersWhere(ctx, USERS_MANAGE, ctx.now) },
          ...(q
            ? [
                {
                  OR: [
                    { displayName: { contains: q, mode: 'insensitive' as const } },
                    { email: { contains: q, mode: 'insensitive' as const } },
                  ],
                },
              ]
            : []),
          ...(after ? [afterName('displayName', after)] : []),
        ],
      },
      orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      select: { id: true, displayName: true, email: true },
    });
    const page = users.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((user) => ({ userId: user.id, displayName: user.displayName, email: user.email })),
      nextCursor: users.length > limit && last ? encodeNameCursor(last.displayName, last.id) : null,
    };
  });
}

/**
 * E-6: links the employee to an account, or removes the link (`userId` null). From then on the
 * rights engine knows whose "own" records these are. Only an internal account, and each side once.
 */
export async function linkAccount(
  ctx: AuthContext,
  employeeId: string,
  input: { version: number; userId: string | null },
): Promise<EmployeeDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    const { employee, home } = await forChange(tx, ctx, employeeId, EDIT, input.version);
    await authorize(tx, ctx, USERS_MANAGE, { unitId: 'ANY', access: 'write' });
    const current = employee.user?.id ?? null;
    if (current === input.userId) return detailOf(tx, ctx, employee);
    if (input.userId) {
      if (current) throw alreadyLinked();
      await lockPerson(tx, input.userId);
      const user = await tx.user.findFirst({
        where: { id: input.userId, ...visibleUsersWhere(ctx, USERS_MANAGE, ctx.now) },
        select: { id: true, kind: true, employeeId: true, status: true },
      });
      if (!user) throw notFound();
      if (user.status === 'DEACTIVATED') throw new AppError('ACCOUNT_NOT_ACTIVE', 422, 'A deactivated account cannot be linked.');
      if (user.kind !== 'INTERNAL') {
        throw new AppError('ACCOUNT_NOT_INTERNAL', 422, 'Only an internal account can belong to an employee.');
      }
      if (user.employeeId) throw alreadyLinked();
      // F-35: the engine reads being head through this link; the account's rights are renewed.
      await tx.user.update({ where: { id: user.id }, data: { employeeId, rightsVersion: { increment: 1 } } });
    } else if (current) {
      // E-6: removing the link asks what linking asks: the account is in the actor's area.
      const mine = await tx.user.findFirst({
        where: { id: current, ...visibleUsersWhere(ctx, USERS_MANAGE, ctx.now) },
        select: { id: true },
      });
      if (!mine) throw notFound();
      await tx.user.update({ where: { id: current }, data: { employeeId: null, rightsVersion: { increment: 1 } } });
    }
    await tx.employee.update({ where: { id: employeeId }, data: { version: { increment: 1 }, updatedById: ctx.principal.userId } });
    await writeAudit(tx, actorOf(ctx, home.unitId), {
      unitId: home.unitId,
      module: 'hr',
      entityType: 'Employee',
      entityId: employeeId,
      action: input.userId ? 'LINK' : 'UNLINK',
      changes: [{ field: 'account', old: current, new: input.userId }],
    });
    return detailOf(tx, ctx, await loadVisible(tx, ctx, employeeId));
  }).catch((error: unknown) => {
    if (isUniqueViolation(error)) throw alreadyLinked();
    throw error;
  });
}
