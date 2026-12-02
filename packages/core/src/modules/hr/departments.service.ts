// Departments (first slice of build step 3; docs/plans/demo-employees-tasks.md). The list is central:
// only holders of the central master-data right add or rename a department. Each hotel switches on
// the departments it has (unit_departments). Local additions of a hotel come with master data (SA-08).
import { isUniqueViolation } from '../../db/conflicts';
import { inOrder, withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { sameIdAgain } from '../../platform/same-id';
import { AppError } from '../../platform/errors';
import { berlinDate, dateOnly, dayOf, isCalendarDay } from '../../platform/dates';
import { newId } from '../../platform/ids';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import { managedUnits } from '../../platform/rights/visibility';
import type { AuthContext } from '../../platform/rights/engine/types';
import { invalidState, lockEmployee, lockUnit, notFound, validation, versionConflict } from './shared';
import { endHeads, giveHeadProfiles, headProfilesWaiting, takeHeadProfilesBack } from './heads';
import { raisedByDatabase } from '../../db/conflicts';
import { isUuid } from '../../platform/lists';

const CENTRAL = 'admin.master_data_central';
const LOCAL = 'admin.master_data_local';
const VIEW = 'hr.employee_view';

const codeTaken = () =>
  new AppError('DEPARTMENT_CODE_TAKEN', 409, 'A department with this code already exists.', [
    { field: 'code', code: 'taken', message: 'Already in use' },
  ]);
const inUse = () => new AppError('DEPARTMENT_IN_USE', 409, 'Employees belong to this department. Move them first.');

export interface DepartmentRow {
  id: string;
  code: string;
  name: string;
  active: boolean;
  version: number;
  /** For the hotel asked for: is the department switched on there, and how many people belong to it today. */
  inUnit: {
    unitDepartmentId: string;
    active: boolean;
    employees: number;
    /** E-17: who heads it there today, or from a later day. */
    head: { id: string; employeeId: string; name: string; effectiveFrom: string; effectiveTo: string | null; version: number } | null;
  } | null;
}

export interface DepartmentList {
  unitId: string | null;
  items: DepartmentRow[];
  /** `takeOut`: who may take a department out of the central list (E-11): who keeps it and sees the employees of every hotel. */
  may: { manageCentral: boolean; manageLocal: boolean; takeOut: boolean };
  /**
   * Review 06, F-01: only in the answer to setting a head. True when the setter may not give the head's
   * profiles on the rights page: the head is set, the profiles wait, and the hotel's rights admins are asked.
   */
  profilesPending?: boolean;
}

/** Rows of employee_units that count today or later. */
export const currentOrFuture = (today: string) => ({ OR: [{ effectiveTo: null }, { effectiveTo: { gt: dateOnly(today) } }] });

async function departmentRows(tx: Tx, ctx: AuthContext, unitId: string | null, id?: string): Promise<DepartmentRow[]> {
  const today = berlinDate(ctx.now);
  const departments = await tx.department.findMany({
    where: id ? { id } : {},
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: {
      units: {
        // Row-level security leaves only the reader's hotels; the filter picks the one asked for.
        where: unitId ? { unitId } : { id: { in: [] } },
        select: {
          id: true,
          active: true,
          _count: { select: { employees: { where: { effectiveFrom: { lte: dateOnly(today) }, ...currentOrFuture(today) } } } },
          // Review 06, F-03 (H2): a withdrawn head (an empty period) is not shown; the first real one is.
          heads: {
            where: currentOrFuture(today),
            orderBy: { effectiveFrom: 'asc' },
            include: { employee: { select: { firstName: true, lastName: true } } },
          },
        },
      },
    },
  });
  return departments.map((department) => {
    const [row] = department.units;
    const head = row?.heads.find((h) => !h.effectiveTo || h.effectiveTo > h.effectiveFrom);
    return {
      id: department.id,
      code: department.code,
      name: department.name,
      active: department.active,
      version: department.version,
      inUnit: row
        ? {
            unitDepartmentId: row.id,
            active: row.active,
            employees: row._count.employees,
            head: head
              ? {
                  id: head.id,
                  employeeId: head.employeeId,
                  name: `${head.employee.firstName} ${head.employee.lastName}`,
                  effectiveFrom: dayOf(head.effectiveFrom),
                  effectiveTo: head.effectiveTo ? dayOf(head.effectiveTo) : null,
                  version: head.version,
                }
              : null,
          }
        : null,
    };
  });
}

/** The central list, and for one hotel which departments it has. */
export async function listDepartments(ctx: AuthContext, unitId: string | null): Promise<DepartmentList> {
  return withScope(scopeOf(ctx), async (tx) => {
    // Names of departments are not secret, but the list is for people who work with employees or master data.
    const reads = await inOrder([
      () => can(tx, ctx, VIEW, { unitId: unitId ?? 'ANY', access: 'read' }),
      () => can(tx, ctx, LOCAL, { unitId: unitId ?? 'ANY', access: 'read' }),
    ]);
    if (!reads.some(Boolean)) await authorize(tx, ctx, VIEW, { unitId: unitId ?? 'ANY', access: 'read' });
    const manageCentral = await can(tx, ctx, CENTRAL, { unitId: null, access: 'write' });
    return {
      unitId,
      items: await departmentRows(tx, ctx, unitId),
      may: {
        manageCentral,
        manageLocal: unitId ? await can(tx, ctx, LOCAL, { unitId, access: 'write' }) : false,
        // The rule `setDepartmentActive` applies (review 04, F-23): the screen offers what the server accepts.
        takeOut: manageCentral && managedUnits(ctx, VIEW).all,
      },
    };
  });
}

export interface CreateDepartmentInput {
  code: string;
  name: string;
  /** Switch it on for this hotel in the same step. */
  unitId?: string | null;
}

/** "Add department" to the central list. The same request sent twice returns the department. */
export async function createDepartment(ctx: AuthContext, id: string, input: CreateDepartmentInput): Promise<DepartmentRow> {
  const unitId = input.unitId ?? null;
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, CENTRAL, { unitId: null, access: 'write' });
    if (unitId) await authorize(tx, ctx, LOCAL, { unitId, access: 'write' });
    const [existing] = await departmentRows(tx, ctx, unitId, id);
    if (existing) return existing;
    const code = input.code.trim().toUpperCase();
    const name = input.name.trim();
    if (await tx.department.findUnique({ where: { code }, select: { id: true } })) throw codeTaken();
    const last = await tx.department.aggregate({ _max: { sortOrder: true } });
    await tx.department.create({
      data: {
        id,
        code,
        name,
        sortOrder: (last._max.sortOrder ?? 0) + 10,
        createdById: ctx.principal.userId,
        updatedById: ctx.principal.userId,
      },
    });
    await writeAudit(tx, actorOf(ctx), {
      unitId: null,
      module: 'hr',
      entityType: 'Department',
      entityId: id,
      action: 'CREATE',
      changes: [
        { field: 'code', old: null, new: code },
        { field: 'name', old: null, new: name },
      ],
    });
    if (unitId) await switchInUnit(tx, ctx, unitId, id, true);
    const [created] = await departmentRows(tx, ctx, unitId, id);
    if (!created) throw notFound();
    return created;
  }).catch(async (error: unknown) => {
    if (!isUniqueViolation(error)) throw error;
    const [existing] = await withScope(scopeOf(ctx), (tx) => departmentRows(tx, ctx, unitId, id));
    if (existing) return existing;
    throw codeTaken();
  });
}

/** Renames a department. */
export async function renameDepartment(ctx: AuthContext, id: string, input: { version: number; name: string }): Promise<DepartmentRow> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, CENTRAL, { unitId: null, access: 'write' });
    await tx.$queryRaw`SELECT 1 AS locked FROM departments WHERE id = ${id}::uuid FOR UPDATE`;
    const department = await tx.department.findUnique({ where: { id } });
    if (!department) throw notFound();
    if (department.version !== input.version) throw versionConflict();
    const name = input.name.trim();
    if (name !== department.name) {
      await tx.department.update({ where: { id }, data: { name, version: { increment: 1 }, updatedById: ctx.principal.userId } });
      await writeAudit(tx, actorOf(ctx), {
        unitId: null,
        module: 'hr',
        entityType: 'Department',
        entityId: id,
        action: 'UPDATE',
        changes: [{ field: 'name', old: department.name, new: name }],
      });
    }
    const [updated] = await departmentRows(tx, ctx, null, id);
    if (!updated) throw notFound();
    return updated;
  });
}

const inUseSomewhere = (hotels: number) =>
  new AppError('DEPARTMENT_IN_USE', 409, 'Employees of at least one hotel belong to this department. Move them first.', [
    { field: 'hotels', code: String(hotels), message: 'Hotels with employees in this department' },
  ]);

/**
 * E-11 (slice 2a, decision D-8): takes a department out of the central list, or back into it. Out is
 * refused while a hotel has it switched on with current or future employees; the hotels that had it
 * switched on without anyone in it lose it in the same step. A department that is out can no longer be
 * switched on. It needs the central right and a view of the employees of every hotel: the rule counts
 * all hotels, and the person must not be told "nobody" about hotels they cannot see.
 *
 * Locks, in the order of `AGENT.md` §4: the hotels that have it switched on (lowest id first), then the
 * department. `switchInUnit` takes the department's lock shared, so a hotel that switches it on at the
 * same moment either comes first and is counted, or waits and is refused.
 */
export async function setDepartmentActive(
  ctx: AuthContext,
  id: string,
  input: { version: number; active: boolean },
): Promise<DepartmentRow> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, CENTRAL, { unitId: null, access: 'write' });
    if (!input.active && !managedUnits(ctx, VIEW).all)
      throw new AppError('PERMISSION_DENIED', 403, 'Taking a department out of the list needs a view of the employees of every hotel.');
    const usedIn = input.active
      ? []
      : await tx.unitDepartment.findMany({
          where: { departmentId: id, active: true },
          select: { id: true, unitId: true },
          orderBy: { unitId: 'asc' },
        });
    for (const row of usedIn) await lockUnit(tx, row.unitId);
    await tx.$queryRaw`SELECT 1 AS locked FROM departments WHERE id = ${id}::uuid FOR UPDATE`;
    const department = await tx.department.findUnique({ where: { id } });
    if (!department) throw notFound();
    if (department.version !== input.version) throw versionConflict();
    if (department.active === input.active)
      throw invalidState(
        input.active ? 'This department is in the central list already.' : 'This department is out of the central list already.',
      );
    const by = ctx.principal.userId;
    let switchedOff = 0;
    if (!input.active) {
      // Read again under the locks: a hotel may have switched it on, or filled it, meanwhile.
      const rows = await tx.unitDepartment.findMany({ where: { departmentId: id, active: true }, select: { id: true, unitId: true } });
      if (rows.some((row) => !usedIn.some((locked) => locked.unitId === row.unitId))) throw versionConflict();
      const today = berlinDate(ctx.now);
      const filled = await tx.employeeUnit.groupBy({
        by: ['unitId'],
        where: { unitDepartmentId: { in: rows.map((row) => row.id) }, ...currentOrFuture(today) },
      });
      if (filled.length > 0) throw inUseSomewhere(filled.length);
      const off = await tx.unitDepartment.updateMany({
        where: { id: { in: rows.map((row) => row.id) } },
        data: { active: false, version: { increment: 1 }, updatedById: by },
      });
      switchedOff = off.count;
      // Review 06, F-03 (H3): out of the central list, the department loses its heads in every hotel, as
      // when a hotel switches it off; put back and switched on again, it starts without one.
      for (const row of rows) {
        await endHeads(tx, { unitDepartmentId: row.id }, today, actorOf(ctx, row.unitId), 'department taken out of the list', ctx.now);
      }
    }
    await tx.department.update({ where: { id }, data: { active: input.active, version: { increment: 1 }, updatedById: by } });
    await writeAudit(tx, actorOf(ctx), {
      unitId: null,
      module: 'hr',
      entityType: 'Department',
      entityId: id,
      action: 'STATUS_CHANGE',
      changes: [
        { field: 'active', old: department.active, new: input.active },
        ...(switchedOff > 0 ? [{ field: 'hotelsSwitchedOff', old: null, new: switchedOff }] : []),
      ],
    });
    const [updated] = await departmentRows(tx, ctx, null, id);
    if (!updated) throw notFound();
    return updated;
  });
}

async function switchInUnit(tx: Tx, ctx: AuthContext, unitId: string, departmentId: string, active: boolean): Promise<void> {
  await lockUnit(tx, unitId);
  // Shared with E-11: a department is not taken out of the list while a hotel switches it on.
  if (active) await tx.$queryRaw`SELECT 1 AS locked FROM departments WHERE id = ${departmentId}::uuid FOR SHARE`;
  const department = await tx.department.findUnique({ where: { id: departmentId }, select: { id: true, active: true, name: true } });
  if (!department) throw notFound();
  const row = await tx.unitDepartment.findUnique({ where: { unitId_departmentId: { unitId, departmentId } } });
  if ((row?.active ?? false) === active) return;
  if (active && !department.active) throw invalidState('This department is no longer in the central list.');
  if (!active && row) {
    const today = berlinDate(ctx.now);
    const members = await tx.employeeUnit.count({ where: { unitId, unitDepartmentId: row.id, ...currentOrFuture(today) } });
    if (members > 0) throw inUse();
  }
  const by = ctx.principal.userId;
  // The hotel's own row of the department: the one that exists, or the one the first "switch on" makes.
  const rowId = row?.id ?? newId();
  if (row) {
    await tx.unitDepartment.update({ where: { id: row.id }, data: { active, version: { increment: 1 }, updatedById: by } });
    // F-12: switched off, the department loses its head; switched on again it starts without one.
    if (!active)
      await endHeads(tx, { unitDepartmentId: row.id }, berlinDate(ctx.now), actorOf(ctx, unitId), 'department switched off', ctx.now);
  } else {
    const last = await tx.unitDepartment.aggregate({ where: { unitId }, _max: { sortOrder: true } });
    await tx.unitDepartment.create({
      data: { id: rowId, unitId, departmentId, active, sortOrder: (last._max.sortOrder ?? 0) + 10, createdById: by, updatedById: by },
    });
  }
  await writeAudit(tx, actorOf(ctx, unitId), {
    unitId,
    module: 'hr',
    entityType: 'UnitDepartment',
    // Review 03, F-21: the history entry belongs to the hotel's row, also the first time (it used to carry the department's id).
    entityId: rowId,
    root: { entityType: 'Department', entityId: departmentId },
    action: 'CONFIG_CHANGE',
    changes: [{ field: 'active', old: row?.active ?? false, new: active }],
  });
}

/** Switches a department on or off for one hotel. Off is refused while employees belong to it (E-7). */
export async function setUnitDepartment(ctx: AuthContext, unitId: string, departmentId: string, active: boolean): Promise<DepartmentRow> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, LOCAL, { unitId, access: 'write' });
    await switchInUnit(tx, ctx, unitId, departmentId, active);
    const [row] = await departmentRows(tx, ctx, unitId, departmentId);
    if (!row) throw notFound();
    return row;
  }).catch(async (error: unknown) => {
    // Two "switch on" at the same moment: the second finds the row made by the first.
    if (!isUniqueViolation(error)) throw error;
    const [row] = await withScope(scopeOf(ctx), (tx) => departmentRows(tx, ctx, unitId, departmentId));
    if (!row) throw notFound();
    return row;
  });
}

// ── Department heads (E-17) ──────────────────────────────────────────────────

const headOverlap = () =>
  new AppError('PERIOD_OVERLAP', 409, 'The department has a head in that period already. End that first.', [
    { field: 'effectiveFrom', code: 'overlap', message: 'Another head in that period' },
  ]);

/** The person's account, whose rights now change (the engine reads department heads with the grants). */
async function touchRights(tx: Tx, employeeId: string): Promise<void> {
  await tx.user.updateMany({ where: { employeeId }, data: { rightsVersion: { increment: 1 } } });
}

/**
 * E-17: a person heads a department of a hotel from a day (`admin.master_data_local` there). The person
 * works in that hotel on that day; one head per department at a time. The same id again returns the list.
 */
export async function setDepartmentHead(
  ctx: AuthContext,
  id: string,
  input: { unitDepartmentId: string; employeeId: string; effectiveFrom: string },
): Promise<DepartmentList> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  if (!isUuid(id) || !isUuid(input.unitDepartmentId) || !isUuid(input.employeeId)) throw notFound();
  if (!isCalendarDay(input.effectiveFrom)) throw validation('effectiveFrom', 'invalid', 'A day');
  let profilesPending = false;
  const unitId = await withScope(scopeOf(ctx), async (tx) => {
    const unitDepartment = await tx.unitDepartment.findUnique({ where: { id: input.unitDepartmentId }, select: { unitId: true } });
    if (!unitDepartment) throw notFound();
    await authorize(tx, ctx, LOCAL, { unitId: unitDepartment.unitId, access: 'write' });
    // X-19 with review 07, F-15: the same request again answers what the first did, "access waits" included.
    if (await tx.departmentHead.findUnique({ where: { id }, select: { id: true } })) {
      profilesPending = await headProfilesWaiting(tx, id, ctx.now);
      return unitDepartment.unitId;
    }
    if (input.effectiveFrom < berlinDate(ctx.now)) throw validation('effectiveFrom', 'past', 'Today or later.');
    // The lock order: the employee, then the hotel.
    await lockEmployee(tx, input.employeeId);
    await lockUnit(tx, unitDepartment.unitId);
    // X-19: a second request with the same id waited for the locks and finds the first.
    if (await tx.departmentHead.findUnique({ where: { id }, select: { id: true } })) {
      profilesPending = await headProfilesWaiting(tx, id, ctx.now);
      return unitDepartment.unitId;
    }
    const day = dateOnly(input.effectiveFrom);
    const works = await tx.employeeUnit.findFirst({
      where: {
        employeeId: input.employeeId,
        unitId: unitDepartment.unitId,
        effectiveFrom: { lte: day },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: day } }],
      },
      select: { id: true },
    });
    if (!works) throw validation('employeeId', 'not_in_hotel', 'The person does not work in this hotel on that day.');
    // Review 06, F-01 (decision 2): nobody makes themselves head, as nobody names themselves substitute.
    const person = await tx.employee.findUniqueOrThrow({
      where: { id: input.employeeId },
      select: { firstName: true, lastName: true, lifecycleStatus: true, exitDate: true, user: { select: { id: true } } },
    });
    if (input.employeeId === ctx.principal.employeeId || person.user?.id === ctx.principal.userId)
      throw validation('employeeId', 'self_named', 'You cannot make yourself head of a department.');
    // F-03 (H4): a deactivated person, or one who has left by the head's first day, heads nothing.
    if (person.lifecycleStatus === 'DEACTIVATED') throw invalidState('This employee is deactivated.');
    if (person.exitDate && person.exitDate < day) throw invalidState('This employee has left by that day.');
    const active = await tx.unitDepartment.findFirst({ where: { id: input.unitDepartmentId, active: true }, select: { id: true } });
    if (!active) throw invalidState('This department is not switched on in the hotel.');
    await tx.departmentHead.create({
      data: {
        id,
        unitId: unitDepartment.unitId,
        unitDepartmentId: input.unitDepartmentId,
        employeeId: input.employeeId,
        effectiveFrom: day,
        createdById: ctx.principal.userId,
      },
    });
    await touchRights(tx, input.employeeId);
    // Decision 15: a department head is also an employee; the two profiles come with the head, through
    // the rules of the rights page (review 06, F-01).
    const given = await giveHeadProfiles(tx, ctx, {
      id,
      employeeId: input.employeeId,
      unitId: unitDepartment.unitId,
      effectiveFrom: input.effectiveFrom,
      name: `${person.firstName} ${person.lastName}`,
    });
    profilesPending = given.pending;
    await writeAudit(tx, actorOf(ctx, unitDepartment.unitId), {
      unitId: unitDepartment.unitId,
      module: 'hr',
      entityType: 'UnitDepartment',
      entityId: input.unitDepartmentId,
      action: 'UPDATE',
      changes: [
        { field: 'head', old: null, new: input.employeeId },
        { field: 'headFrom', old: null, new: input.effectiveFrom },
      ],
    });
    return unitDepartment.unitId;
  }).catch(async (error: unknown) => {
    if (raisedByDatabase(error, 'department_heads_one_head')) throw headOverlap();
    // X-19: the id is a head of a hotel the caller does not see (row-level security hid it): "not found".
    return sameIdAgain(error, () =>
      withScope(
        scopeOf(ctx),
        async (tx) => (await tx.departmentHead.findUnique({ where: { id }, select: { unitId: true } }))?.unitId ?? null,
      ),
    );
  });
  return { ...(await listDepartments(ctx, unitId)), ...(profilesPending ? { profilesPending } : {}) };
}

/** E-17: the head ends from a day (today or later); the rights follow. */
export async function endDepartmentHead(
  ctx: AuthContext,
  id: string,
  input: { version: number; effectiveTo: string },
): Promise<DepartmentList> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  if (!isUuid(id)) throw notFound();
  if (!isCalendarDay(input.effectiveTo)) throw validation('effectiveTo', 'invalid', 'A day');
  const unitId = await withScope(scopeOf(ctx), async (tx) => {
    const seen = await tx.departmentHead.findUnique({ where: { id }, select: { unitId: true, employeeId: true } });
    if (!seen) throw notFound();
    await authorize(tx, ctx, LOCAL, { unitId: seen.unitId, access: 'write' });
    await lockEmployee(tx, seen.employeeId);
    await tx.$queryRaw`SELECT 1 AS locked FROM department_heads WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.departmentHead.findUniqueOrThrow({ where: { id } });
    if (row.version !== input.version) throw versionConflict();
    if (input.effectiveTo < berlinDate(ctx.now)) throw validation('effectiveTo', 'past', 'Today or later.');
    const end = dateOnly(input.effectiveTo);
    // F-35: a head set by mistake is withdrawn on its first day (an empty period); never before it.
    if (end < row.effectiveFrom) throw validation('effectiveTo', 'before_start', 'Not before the first day.');
    if (row.effectiveTo && row.effectiveTo <= end) throw invalidState('This head ends earlier already.');
    await tx.departmentHead.update({ where: { id }, data: { effectiveTo: end, version: { increment: 1 } } });
    // Review 06 fixes, decision 6: withdrawn on its first day, the head takes the profiles it gave back.
    if (end.getTime() === row.effectiveFrom.getTime())
      await takeHeadProfilesBack(tx, id, row.unitId, { actor: actorOf(ctx, row.unitId), now: ctx.now });
    await touchRights(tx, row.employeeId);
    await writeAudit(tx, actorOf(ctx, row.unitId), {
      unitId: row.unitId,
      module: 'hr',
      entityType: 'UnitDepartment',
      entityId: row.unitDepartmentId,
      action: 'UPDATE',
      changes: [{ field: 'headUntil', old: row.effectiveTo ? dayOf(row.effectiveTo) : null, new: input.effectiveTo }],
    });
    return row.unitId;
  });
  return listDepartments(ctx, unitId);
}
