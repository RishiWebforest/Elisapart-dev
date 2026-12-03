// The roster's tools (build step 5, part 3; docs/plans/roster.md, rules R-14 to R-16; TIME-09 to TIME-11, OQ-49,
// OQ-50). A copy brings the drafts of one week (all of it, chosen departments or chosen people) into another week,
// day by day; it adds and never replaces. A changed model is applied to the draft shifts chosen. Either is a mass
// change: every shift it made, changed or skipped is written down, and the hotel's latest one can be undone while
// none of its weeks changed since (a later change or a publication raises the week's version).
import type { Prisma } from '../../generated/prisma/client';
import { withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate, dateOnly, dayOf } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { newId } from '../../platform/ids';
import { isUuid } from '../../platform/lists';
import { sameIdAgain } from '../../platform/same-id';
import { authorize } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { draftSides, fieldsChanged, latestPublished } from './publication.service';
import { shiftMinutes, SHIFT_MODEL_LIST } from './shift-models.service';
import { checkShiftFacts, isoWeekOf, lockedWeek, mayWorkFromHome, mondayOf, touchWeek } from './week.service';
import { lockPeople } from './presence';
import { departmentScopeOf, withinScope } from './scope';

const EDIT = 'roster.edit';
const VIEW_DRAFT = 'roster.view_draft';
const DAY = 86_400_000;

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const weekOver = () => new AppError('INVALID_STATE', 409, 'This week is over; its roster stays as it was planned.');
const nothingToCopy = () => new AppError('NOTHING_TO_COPY', 409, 'The source has no shifts for this choice.');
const conflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this meanwhile.');
const noUndo = () => new AppError('UNDO_NOT_AVAILABLE', 409, 'Only the latest mass change can be undone, while nothing changed since.');

const addDays = (day: string, days: number) => dayOf(new Date(dateOnly(day).getTime() + days * DAY));
const isPast = (weekStart: string, now: Date) => addDays(weekStart, 7) <= berlinDate(now);

export type CopyScope = 'WEEK' | 'DEPARTMENT' | 'EMPLOYEES';
export type ConflictMode = 'SKIP' | 'MARK';
export type MassKind = 'COPY_WEEK' | 'COPY_DEPARTMENT' | 'COPY_EMPLOYEES' | 'APPLY_SHIFT_MODEL';

export interface CopyInput {
  unitId: string;
  sourceWeekStart: string;
  targetWeekStart: string;
  scope: CopyScope;
  departmentIds?: string[];
  employeeIds?: string[];
  conflictMode?: ConflictMode;
}

/** What a mass change did, per person: made, skipped (with the reasons), marked. */
export interface MassResult {
  id: string;
  kind: MassKind;
  created: number;
  updated: number;
  skipped: number;
  marked: number;
  people: { employeeId: string; name: string; created: number; skipped: number; marked: number; reasons: string[] }[];
}

const shiftData = (side: {
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
  shiftModelName: string | null;
  unitDepartmentId: string;
}) => ({
  startTime: side.startTime,
  endTime: side.endTime,
  endsNextDay: side.endsNextDay,
  shiftModelName: side.shiftModelName,
  unitDepartmentId: side.unitDepartmentId,
});

async function namesOf(tx: Tx, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await tx.employee.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, firstName: true, lastName: true },
  });
  return new Map(rows.map((row) => [row.id, `${row.firstName} ${row.lastName}`]));
}

/**
 * The answer of a mass change made earlier, from its items (X-19: the same id again). Review 08, F-11: only for the
 * same hotel; an id used in another hotel answers "not found".
 */
async function resultOf(tx: Tx, id: string, unitId: string): Promise<MassResult | null> {
  const row = await tx.rosterMassUpdate.findUnique({ where: { id }, select: { id: true, unitId: true, kind: true, resultSummary: true } });
  if (!row) return null;
  if (row.unitId !== unitId) throw notFound();
  return { ...(row.resultSummary as unknown as Omit<MassResult, 'id' | 'kind'>), id: row.id, kind: row.kind as MassKind };
}

/**
 * ADM-02 "Copy" (R-15, TIME-09, OQ-50): the drafts of one week of the hotel into another week, the same weekday.
 * A person's day that already has a shift keeps it: the copied shift is skipped, or with "mark" added beside it and
 * marked. A shift the drawer would refuse (the person no longer works here that day, a model out of use, home office
 * without the right) is skipped with its reason. Nothing at all to copy answers `NOTHING_TO_COPY`.
 */
export async function copyShifts(ctx: AuthContext, id: string, input: CopyInput): Promise<MassResult> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id) || !isUuid(input.unitId)) throw notFound();
  for (const [field, day] of [
    ['sourceWeekStart', input.sourceWeekStart],
    ['targetWeekStart', input.targetWeekStart],
  ] as const)
    if (mondayOf(day) !== day) throw invalid(field, 'not_monday', 'A Monday');
  if (input.sourceWeekStart === input.targetWeekStart) throw invalid('targetWeekStart', 'same_week', 'Another week');
  if (input.scope === 'DEPARTMENT' && !(input.departmentIds?.length && input.departmentIds.every(isUuid)))
    throw invalid('departmentIds', 'required', 'At least one department');
  if (input.scope === 'EMPLOYEES' && !(input.employeeIds?.length && input.employeeIds.every(isUuid)))
    throw invalid('employeeIds', 'required', 'At least one person');
  if (isPast(input.targetWeekStart, ctx.now)) throw weekOver();
  const mode: ConflictMode = input.conflictMode ?? 'SKIP';
  const offset = (dateOnly(input.targetWeekStart).getTime() - dateOnly(input.sourceWeekStart).getTime()) / DAY;
  // R-5 is read before the transaction: who of the source's home-office shifts may work from home.
  const source0 = await withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, EDIT, { unitId: input.unitId, access: 'write' });
    const week = await tx.rosterWeek.findUnique({
      where: { unitId_weekStart: { unitId: input.unitId, weekStart: dateOnly(input.sourceWeekStart) } },
      select: { id: true },
    });
    return week ? draftSides(tx, week.id) : [];
  });
  const homeAllowed = new Map<string, boolean>();
  for (const side of source0.filter((s) => s.isHomeOffice))
    if (!homeAllowed.has(side.employeeId)) homeAllowed.set(side.employeeId, await mayWorkFromHome(ctx, input.unitId, side.employeeId));
  const kind: MassKind = input.scope === 'WEEK' ? 'COPY_WEEK' : input.scope === 'DEPARTMENT' ? 'COPY_DEPARTMENT' : 'COPY_EMPLOYEES';
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, EDIT, { unitId: input.unitId, access: 'write' });
    const done = await resultOf(tx, id, input.unitId);
    if (done) return done;
    const sourceWeek = await tx.rosterWeek.findUnique({
      where: { unitId_weekStart: { unitId: input.unitId, weekStart: dateOnly(input.sourceWeekStart) } },
      select: { id: true },
    });
    const source = (sourceWeek ? await draftSides(tx, sourceWeek.id) : []).filter((side) =>
      input.scope === 'DEPARTMENT'
        ? (input.departmentIds ?? []).includes(side.unitDepartmentId)
        : input.scope === 'EMPLOYEES'
          ? (input.employeeIds ?? []).includes(side.employeeId)
          : true,
    );
    // Review 08, F-01: the people first, then the target week (`presence.ts`); the drawer's checks read each
    // person under this lock.
    await lockPeople(
      tx,
      source.map((side) => side.employeeId),
    );
    const target = await lockedWeek(tx, input.unitId, input.targetWeekStart, ctx.principal.userId);
    const again = await resultOf(tx, id, input.unitId);
    if (again) return again;
    if (source.length === 0) throw nothingToCopy();
    const today = berlinDate(ctx.now);
    const existing = await tx.shift.findMany({ where: { rosterWeekId: target.id }, select: { employeeId: true, shiftDate: true } });
    const taken = new Set(existing.map((row) => `${row.employeeId}:${dayOf(row.shiftDate)}`));
    const items: Prisma.RosterMassUpdateItemCreateManyInput[] = [];
    const made: { side: (typeof source)[number]; day: string; marked: boolean; facts: Awaited<ReturnType<typeof checkShiftFacts>> }[] = [];
    for (const side of source) {
      const day = addDays(side.shiftDate, offset);
      const skip = (reason: string) =>
        items.push({
          id: newId(),
          unitId: input.unitId,
          massUpdateId: id,
          shiftKey: side.key,
          employeeId: side.employeeId,
          shiftDate: dateOnly(day),
          operation: 'SKIPPED',
          beforeData: shiftData(side),
          skipReason: reason,
        });
      if (target.latestVersionNo > 0 && day < today) {
        skip('day_over');
        continue;
      }
      const conflict = taken.has(`${side.employeeId}:${day}`);
      if (conflict && mode === 'SKIP') {
        skip('same_day');
        continue;
      }
      try {
        // X-21: the drawer's own checks; inside a savepoint, so a refusal leaves the transaction usable.
        const facts = await checkInSavepoint(tx, () =>
          checkShiftFacts(
            tx,
            input.unitId,
            { ...side, shiftDate: day, unitDepartmentId: side.unitDepartmentId },
            homeAllowed.get(side.employeeId) ?? false,
          ),
        );
        made.push({ side, day, marked: conflict, facts });
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        const detail = error.details?.[0];
        skip(detail ? `${detail.field}.${detail.code}` : error.code);
      }
    }
    await tx.rosterMassUpdate.create({
      data: {
        id,
        unitId: input.unitId,
        kind,
        sourceWeekId: sourceWeek?.id ?? null,
        targetWeekIds: [target.id],
        conflictMode: mode,
        parameters: {
          scope: input.scope,
          departmentIds: input.departmentIds ?? [],
          employeeIds: input.employeeIds ?? [],
          targetWeekStart: input.targetWeekStart,
        },
        createdById: ctx.principal.userId,
      },
    });
    for (const entry of made) {
      const shiftId = newId();
      await tx.shift.create({
        data: {
          id: shiftId,
          unitId: input.unitId,
          rosterWeekId: target.id,
          shiftKey: shiftId,
          employeeId: entry.side.employeeId,
          shiftDate: dateOnly(entry.day),
          startTime: entry.side.startTime,
          endTime: entry.side.endTime,
          endsNextDay: entry.side.endsNextDay,
          plannedMinutes: shiftMinutes(entry.day, entry.side.startTime, entry.side.endTime, entry.side.endsNextDay),
          shiftModelValueId: entry.facts.shiftModelValueId,
          shiftModelName: entry.facts.shiftModelName ?? entry.side.shiftModelName,
          unitDepartmentId: entry.facts.unitDepartmentId,
          locationId: entry.facts.locationId,
          locationText: entry.side.locationText,
          isHomeOffice: entry.side.isHomeOffice,
          internalNote: entry.side.internalNote,
          copyConflictMark: entry.marked ? 'SAME_DAY' : null,
          lastMassUpdateId: id,
          createdById: ctx.principal.userId,
          updatedById: ctx.principal.userId,
        },
      });
      items.push({
        id: newId(),
        unitId: input.unitId,
        massUpdateId: id,
        shiftKey: shiftId,
        employeeId: entry.side.employeeId,
        shiftDate: dateOnly(entry.day),
        operation: 'CREATE',
        afterData: { shiftId, ...shiftData(entry.side), marked: entry.marked },
      });
    }
    if (items.length > 0) await tx.rosterMassUpdateItem.createMany({ data: items });
    if (made.length > 0) await touchWeek(tx, target);
    const after = await tx.rosterWeek.findUniqueOrThrow({ where: { id: target.id }, select: { version: true } });
    const result = await summarise(tx, id, kind, items);
    await tx.rosterMassUpdate.update({
      where: { id },
      data: { weekVersions: { [target.id]: after.version }, resultSummary: strip(result) },
    });
    await writeAudit(tx, actorOf(ctx, input.unitId), {
      unitId: input.unitId,
      module: 'roster',
      entityType: 'RosterWeek',
      entityId: target.id,
      action: 'CREATE',
      changes: [{ field: 'copied', old: `KW ${isoWeekOf(input.sourceWeekStart).week}`, new: `${result.created} / ${result.skipped}` }],
    });
    return result;
  }).catch((error: unknown) => sameIdAgain(error, () => withScope(scopeOf(ctx), (tx) => resultOf(tx, id, input.unitId))));
}

type ItemRow = Pick<Prisma.RosterMassUpdateItemCreateManyInput, 'employeeId' | 'operation' | 'skipReason' | 'afterData'>;

async function summarise(tx: Tx, id: string, kind: MassKind, items: ItemRow[]): Promise<MassResult> {
  const names = await namesOf(
    tx,
    items.map((item) => item.employeeId).filter((value): value is string => Boolean(value)),
  );
  const people = new Map<string, MassResult['people'][number]>();
  for (const item of items) {
    if (!item.employeeId) continue;
    const person = people.get(item.employeeId) ?? {
      employeeId: item.employeeId,
      name: names.get(item.employeeId) ?? '',
      created: 0,
      skipped: 0,
      marked: 0,
      reasons: [],
    };
    if (item.operation === 'CREATE') {
      person.created += 1;
      if ((item.afterData as { marked?: boolean } | null)?.marked) person.marked += 1;
    }
    if (item.operation === 'SKIPPED') {
      person.skipped += 1;
      if (item.skipReason && !person.reasons.includes(item.skipReason)) person.reasons.push(item.skipReason);
    }
    people.set(item.employeeId, person);
  }
  const list = [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'de'));
  return {
    id,
    kind,
    created: items.filter((item) => item.operation === 'CREATE').length,
    updated: items.filter((item) => item.operation === 'UPDATE').length,
    skipped: items.filter((item) => item.operation === 'SKIPPED').length,
    marked: list.reduce((sum, person) => sum + person.marked, 0),
    people: list,
  };
}

/** What is kept with the mass change: the result without its id and kind (those are columns). */
const strip = (result: MassResult): object => ({
  created: result.created,
  updated: result.updated,
  skipped: result.skipped,
  marked: result.marked,
  people: result.people,
});

/** Runs a check in a savepoint: its refusal rolls back only itself. */
async function checkInSavepoint<T>(tx: Tx, check: () => Promise<T>): Promise<T> {
  await tx.$executeRawUnsafe('SAVEPOINT roster_check');
  try {
    const value = await check();
    await tx.$executeRawUnsafe('RELEASE SAVEPOINT roster_check');
    return value;
  } catch (error) {
    await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT roster_check');
    throw error;
  }
}

// ── ADM-05 "Apply to drafts" (R-14, TIME-10, OQ-49) ───────────────────────────

export interface ApplyCandidate {
  id: string;
  version: number;
  employeeId: string;
  name: string;
  shiftDate: string;
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
}

export interface ApplyCandidates {
  valueId: string;
  unitId: string;
  model: { label: string; startTime: string; endTime: string; endsNextDay: boolean };
  candidates: ApplyCandidate[];
  /** Shifts of the model in the published state: they never change by it. */
  publishedCount: number;
}

/** The draft shifts of a model in a hotel that do not carry its times (weeks not over; not as published). */
async function candidatesOf(tx: Tx, unitId: string, valueId: string, now: Date) {
  const model = await tx.shiftModel.findUnique({
    where: { valueId },
    select: { startTime: true, endTime: true, endsNextDay: true, value: { select: { label: true, listKey: true, unitId: true } } },
  });
  if (!model || model.value.listKey !== SHIFT_MODEL_LIST || (model.value.unitId && model.value.unitId !== unitId)) throw notFound();
  const fromMonday = mondayOf(berlinDate(now));
  const rows = await tx.shift.findMany({
    where: { unitId, shiftModelValueId: valueId, week: { weekStart: { gte: dateOnly(fromMonday) } } },
    orderBy: [{ shiftDate: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      version: true,
      shiftKey: true,
      employeeId: true,
      shiftDate: true,
      startTime: true,
      endTime: true,
      endsNextDay: true,
      unitDepartmentId: true,
      locationId: true,
      isHomeOffice: true,
      week: { select: { id: true, latestVersionNo: true } },
    },
  });
  const publishedKeys = new Map<string, Set<string>>();
  let publishedCount = 0;
  const candidates = [];
  const today = berlinDate(now);
  for (const row of rows) {
    if (row.startTime === model.startTime && row.endTime === model.endTime && row.endsNextDay === model.endsNextDay) continue;
    const weekId = row.week.id;
    if (!publishedKeys.has(weekId)) {
      const latest = await latestPublished(tx, row.week);
      // A key counts as published while its draft is exactly as published.
      const drafts = latest.version ? await draftSides(tx, weekId) : [];
      const byKey = new Map(latest.shifts.map((side) => [side.key, side]));
      publishedKeys.set(
        weekId,
        new Set(
          drafts
            .filter((side) => {
              const published = byKey.get(side.key);
              return published && published.employeeId === side.employeeId && fieldsChanged(published, side).length === 0;
            })
            .map((side) => side.key),
        ),
      );
    }
    if (publishedKeys.get(weekId)?.has(row.shiftKey) || (row.week.latestVersionNo > 0 && dayOf(row.shiftDate) < today)) {
      publishedCount += 1;
      continue;
    }
    candidates.push(row);
  }
  return { model, candidates, publishedCount };
}

/** ADM-05: the draft shifts a changed model may be applied to. */
export async function shiftModelApplyCandidates(ctx: AuthContext, valueId: string, unitId: string): Promise<ApplyCandidates> {
  if (!isUuid(valueId) || !isUuid(unitId)) throw notFound();
  const homeAllowed = await homeOfficeOf(ctx, unitId, { shiftModelValueId: valueId });
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, EDIT, { unitId, access: 'write' });
    const found = await candidatesOf(tx, unitId, valueId, ctx.now);
    const { model, publishedCount } = found;
    // Review 08, F-05: a shift the drawer would refuse with the model's times is not offered.
    const candidates = [];
    for (const row of found.candidates) {
      const passes = await checkInSavepoint(tx, () => drawerChecks(tx, unitId, valueId, model, row, homeAllowed)).then(
        () => true,
        (error: unknown) => {
          if (error instanceof AppError) return false;
          throw error;
        },
      );
      if (passes) candidates.push(row);
    }
    const names = await namesOf(
      tx,
      candidates.map((row) => row.employeeId),
    );
    return {
      valueId,
      unitId,
      model: { label: model.value.label, startTime: model.startTime, endTime: model.endTime, endsNextDay: model.endsNextDay },
      candidates: candidates.map((row) => ({
        id: row.id,
        version: row.version,
        employeeId: row.employeeId,
        name: names.get(row.employeeId) ?? '',
        shiftDate: dayOf(row.shiftDate),
        startTime: row.startTime,
        endTime: row.endTime,
        endsNextDay: row.endsNextDay,
      })),
      publishedCount,
    };
  });
}

/** R-5: whether the people of some home-office draft shifts of a hotel may work from home, read before any transaction. */
async function homeOfficeOf(
  ctx: AuthContext,
  unitId: string,
  where: { shiftModelValueId?: string; ids?: string[] },
): Promise<Map<string, boolean>> {
  const people = await withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, EDIT, { unitId, access: 'write' });
    const rows = await tx.shift.findMany({
      where: {
        unitId,
        isHomeOffice: true,
        ...(where.shiftModelValueId ? { shiftModelValueId: where.shiftModelValueId } : {}),
        ...(where.ids ? { id: { in: where.ids } } : {}),
      },
      select: { employeeId: true },
      distinct: ['employeeId'],
    });
    return rows.map((row) => row.employeeId);
  });
  const allowed = new Map<string, boolean>();
  for (const employeeId of people) allowed.set(employeeId, await mayWorkFromHome(ctx, unitId, employeeId));
  return allowed;
}

/** Review 08, F-05 (X-21): the drawer's checks for a draft shift with a model's times applied. */
function drawerChecks(
  tx: Tx,
  unitId: string,
  valueId: string,
  model: { startTime: string; endTime: string; endsNextDay: boolean },
  row: { employeeId: string; shiftDate: Date; unitDepartmentId: string; locationId: string | null; isHomeOffice: boolean },
  homeAllowed: Map<string, boolean>,
) {
  return checkShiftFacts(
    tx,
    unitId,
    {
      employeeId: row.employeeId,
      shiftDate: dayOf(row.shiftDate),
      startTime: model.startTime,
      endTime: model.endTime,
      endsNextDay: model.endsNextDay,
      unitDepartmentId: row.unitDepartmentId,
      shiftModelValueId: valueId,
      locationId: row.locationId,
      isHomeOffice: row.isHomeOffice,
    },
    homeAllowed.get(row.employeeId) ?? false,
  );
}

/**
 * ADM-05 "Apply to drafts" (R-14): the model's times to the chosen draft shifts that still differ from them. A shift
 * as published, of a week over, or changed meanwhile is not among them and is refused. Review 08: each chosen shift
 * names the version the dialog saw (F-12: changed since answers `VERSION_CONFLICT`), and each runs the drawer's checks
 * with the model applied (F-05: a model out of use, a person no longer there that day, ... refuse the whole change
 * with that reason). One mass change.
 */
export async function applyShiftModel(
  ctx: AuthContext,
  id: string,
  input: { unitId: string; valueId: string; shifts: { id: string; version: number }[] },
): Promise<MassResult> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id) || !isUuid(input.unitId) || !isUuid(input.valueId)) throw notFound();
  const chosen = new Map(input.shifts.map((row) => [row.id, row.version]));
  const shiftIds = [...chosen.keys()];
  if (shiftIds.length === 0 || shiftIds.length > 500 || chosen.size !== input.shifts.length || !shiftIds.every(isUuid))
    throw invalid('shifts', 'required', 'One to 500 shifts, each once');
  const homeAllowed = await homeOfficeOf(ctx, input.unitId, { ids: shiftIds });
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, EDIT, { unitId: input.unitId, access: 'write' });
    const done = await resultOf(tx, id, input.unitId);
    if (done) return done;
    // The people, then the weeks of the chosen shifts in id order (`presence.ts`); then the shifts are looked at again.
    const seen = await tx.shift.findMany({
      where: { id: { in: shiftIds }, unitId: input.unitId },
      select: { rosterWeekId: true, employeeId: true },
    });
    await lockPeople(
      tx,
      seen.map((row) => row.employeeId),
    );
    const weekIds = [...new Set(seen.map((row) => row.rosterWeekId))].sort();
    for (const weekId of weekIds) await tx.$queryRaw`SELECT 1 AS locked FROM roster_weeks WHERE id = ${weekId}::uuid FOR UPDATE`;
    const again = await resultOf(tx, id, input.unitId);
    if (again) return again;
    const { model, candidates } = await candidatesOf(tx, input.unitId, input.valueId, ctx.now);
    const allowed = new Map(candidates.map((row) => [row.id, row]));
    if (shiftIds.some((shiftId) => !allowed.has(shiftId)))
      throw new AppError('INVALID_STATE', 409, 'A chosen shift is published, over or changed meanwhile.', [
        { field: 'shiftIds', code: 'not_draft', message: 'Only draft shifts that differ from the model' },
      ]);
    if (shiftIds.some((shiftId) => allowed.get(shiftId)?.version !== chosen.get(shiftId))) throw conflict();
    for (const shiftId of shiftIds) {
      const row = allowed.get(shiftId);
      if (row) await drawerChecks(tx, input.unitId, input.valueId, model, row, homeAllowed);
    }
    await tx.rosterMassUpdate.create({
      data: {
        id,
        unitId: input.unitId,
        kind: 'APPLY_SHIFT_MODEL',
        targetWeekIds: weekIds,
        parameters: { valueId: input.valueId, label: model.value.label },
        createdById: ctx.principal.userId,
      },
    });
    const items: Prisma.RosterMassUpdateItemCreateManyInput[] = [];
    for (const shiftId of shiftIds) {
      const row = allowed.get(shiftId);
      if (!row) continue;
      await tx.shift.update({
        where: { id: shiftId },
        data: {
          startTime: model.startTime,
          endTime: model.endTime,
          endsNextDay: model.endsNextDay,
          plannedMinutes: shiftMinutes(dayOf(row.shiftDate), model.startTime, model.endTime, model.endsNextDay),
          lastMassUpdateId: id,
          updatedById: ctx.principal.userId,
          version: { increment: 1 },
        },
      });
      items.push({
        id: newId(),
        unitId: input.unitId,
        massUpdateId: id,
        shiftKey: row.shiftKey,
        employeeId: row.employeeId,
        shiftDate: row.shiftDate,
        operation: 'UPDATE',
        beforeData: { shiftId, startTime: row.startTime, endTime: row.endTime, endsNextDay: row.endsNextDay, version: row.version + 1 },
        afterData: { shiftId, startTime: model.startTime, endTime: model.endTime, endsNextDay: model.endsNextDay },
      });
    }
    await tx.rosterMassUpdateItem.createMany({ data: items });
    const versions: Record<string, number> = {};
    for (const weekId of weekIds) {
      const week = await tx.rosterWeek.findUniqueOrThrow({ where: { id: weekId } });
      await touchWeek(tx, week);
      versions[weekId] = week.version + 1;
      await writeAudit(tx, actorOf(ctx, input.unitId), {
        unitId: input.unitId,
        module: 'roster',
        entityType: 'RosterWeek',
        entityId: weekId,
        action: 'UPDATE',
        changes: [{ field: 'modelApplied', old: null, new: `${model.value.label} ${model.startTime}–${model.endTime}` }],
      });
    }
    const result = await summarise(tx, id, 'APPLY_SHIFT_MODEL', items);
    await tx.rosterMassUpdate.update({ where: { id }, data: { weekVersions: versions, resultSummary: strip(result) } });
    return result;
  }).catch((error: unknown) => sameIdAgain(error, () => withScope(scopeOf(ctx), (tx) => resultOf(tx, id, input.unitId))));
}

// ── ADM-02 "Undo the last mass change" (R-16, TIME-11) ─────────────────────────

/** Review 08, F-12: a mass change that made or changed something (an empty copy is kept for X-19, never undone). */
const madeSomething = { items: { some: { operation: { in: ['CREATE', 'UPDATE'] } } } };

/**
 * Whether a mass change can still be undone: the hotel's latest that made something, not undone, none of its weeks
 * moved on or over (review 08, F-12).
 */
async function undoable(tx: Tx, massUpdateId: string, now: Date): Promise<{ ok: boolean; unitId: string; weekIds: string[] } | null> {
  const row = await tx.rosterMassUpdate.findUnique({
    where: { id: massUpdateId },
    select: { id: true, unitId: true, undoneAt: true, weekVersions: true, targetWeekIds: true, createdAt: true },
  });
  if (!row) return null;
  const latest = await tx.rosterMassUpdate.findFirst({
    where: { unitId: row.unitId, ...madeSomething },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true },
  });
  if (row.undoneAt || latest?.id !== row.id) return { ok: false, unitId: row.unitId, weekIds: row.targetWeekIds };
  const versions = row.weekVersions as Record<string, number>;
  for (const weekId of row.targetWeekIds) {
    const week = await tx.rosterWeek.findUnique({ where: { id: weekId }, select: { version: true, weekStart: true } });
    if (!week || week.version !== versions[weekId] || isPast(dayOf(week.weekStart), now))
      return { ok: false, unitId: row.unitId, weekIds: row.targetWeekIds };
  }
  return { ok: true, unitId: row.unitId, weekIds: row.targetWeekIds };
}

/** The hotel's mass change that a week shows "Undo" for, if it can still be undone (ADM-02). */
export async function undoFor(
  tx: Tx,
  unitId: string,
  weekId: string,
  now: Date,
): Promise<{ id: string; kind: MassKind; createdAt: string; available: boolean } | null> {
  const latest = await tx.rosterMassUpdate.findFirst({
    where: { unitId, targetWeekIds: { has: weekId }, ...madeSomething },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, kind: true, createdAt: true, undoneAt: true },
  });
  if (!latest || latest.undoneAt) return null;
  const state = await undoable(tx, latest.id, now);
  return { id: latest.id, kind: latest.kind as MassKind, createdAt: latest.createdAt.toISOString(), available: Boolean(state?.ok) };
}

/**
 * ADM-02 (R-16): undoes the hotel's latest mass change while none of its weeks changed since: the shifts a copy made
 * go, the shifts a model changed get their times back. Undone once; the same request again answers it undone.
 */
export async function undoMassUpdate(ctx: AuthContext, massUpdateId: string): Promise<{ undone: true; weeks: string[] }> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(massUpdateId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const seen = await tx.rosterMassUpdate.findUnique({ where: { id: massUpdateId }, select: { unitId: true, targetWeekIds: true } });
    if (!seen) throw notFound();
    await authorize(tx, ctx, EDIT, { unitId: seen.unitId, access: 'write' });
    for (const weekId of [...seen.targetWeekIds].sort())
      await tx.$queryRaw`SELECT 1 AS locked FROM roster_weeks WHERE id = ${weekId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT 1 AS locked FROM roster_mass_updates WHERE id = ${massUpdateId}::uuid FOR UPDATE`;
    const row = await tx.rosterMassUpdate.findUniqueOrThrow({ where: { id: massUpdateId }, select: { undoneAt: true, kind: true } });
    const weekStarts = async () =>
      (await tx.rosterWeek.findMany({ where: { id: { in: seen.targetWeekIds } }, select: { weekStart: true } })).map((w) =>
        dayOf(w.weekStart),
      );
    if (row.undoneAt) return { undone: true as const, weeks: await weekStarts() };
    // Review 08, F-12: a week it touched is over: read only, as removing the same shift answers.
    if ((await weekStarts()).some((monday) => isPast(monday, ctx.now))) throw weekOver();
    const state = await undoable(tx, massUpdateId, ctx.now);
    if (!state?.ok) throw noUndo();
    const items = await tx.rosterMassUpdateItem.findMany({ where: { massUpdateId, operation: { in: ['CREATE', 'UPDATE'] } } });
    for (const item of items) {
      if (item.operation === 'CREATE') {
        const shiftId = (item.afterData as { shiftId: string }).shiftId;
        await tx.shift.deleteMany({ where: { id: shiftId, lastMassUpdateId: massUpdateId } });
      } else {
        const before = item.beforeData as { shiftId: string; startTime: string; endTime: string; endsNextDay: boolean };
        const day = item.shiftDate ? dayOf(item.shiftDate) : '';
        await tx.shift.updateMany({
          where: { id: before.shiftId, lastMassUpdateId: massUpdateId },
          data: {
            startTime: before.startTime,
            endTime: before.endTime,
            endsNextDay: before.endsNextDay,
            ...(day ? { plannedMinutes: shiftMinutes(day, before.startTime, before.endTime, before.endsNextDay) } : {}),
            lastMassUpdateId: null,
            updatedById: ctx.principal.userId,
            version: { increment: 1 },
          },
        });
      }
    }
    await tx.rosterMassUpdate.update({ where: { id: massUpdateId }, data: { undoneAt: ctx.now, undoneById: ctx.principal.userId } });
    for (const weekId of seen.targetWeekIds) {
      const week = await tx.rosterWeek.findUniqueOrThrow({ where: { id: weekId } });
      await touchWeek(tx, week);
      await writeAudit(tx, actorOf(ctx, seen.unitId), {
        unitId: seen.unitId,
        module: 'roster',
        entityType: 'RosterWeek',
        entityId: weekId,
        action: 'RESTORE',
        changes: [{ field: 'massChangeUndone', old: row.kind, new: null }],
      });
    }
    return { undone: true as const, weeks: await weekStarts() };
  });
}

// ── ADM-02 "Draft vs published" ────────────────────────────────────────────────

export interface DraftComparison {
  weekStart: string;
  versionNo: number | null;
  changes: {
    kind: 'ADDED' | 'CHANGED' | 'REMOVED';
    employeeId: string;
    name: string;
    day: string;
    before: string;
    after: string;
    fields: string[];
    needsConfirmation: boolean;
  }[];
}

/** ADM-02: what the draft changes against the latest published version (for who reads drafts). */
export async function draftAgainstPublished(ctx: AuthContext, unitId: string, weekStart: string): Promise<DraftComparison> {
  if (!isUuid(unitId)) throw notFound();
  if (mondayOf(weekStart) !== weekStart) throw invalid('weekStart', 'not_monday', 'A Monday');
  const { diffWeek, sideOf } = await import('./publication.service');
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW_DRAFT, { unitId, access: 'read' });
    const week = await tx.rosterWeek.findUnique({ where: { unitId_weekStart: { unitId, weekStart: dateOnly(weekStart) } } });
    if (!week) return { weekStart, versionNo: null, changes: [] };
    const latest = await latestPublished(tx, week);
    if (!latest.version) return { weekStart, versionNo: null, changes: [] };
    const headed = departmentScopeOf(ctx, unitId, VIEW_DRAFT);
    const lines = diffWeek(await draftSides(tx, week.id), latest.shifts, berlinDate(ctx.now)).filter((line) =>
      withinScope(headed, sideOf(line).unitDepartmentId),
    );
    const names = await namesOf(
      tx,
      lines.map((line) => line.employeeId),
    );
    const times = (side: { startTime: string; endTime: string; shiftModelName: string | null } | null) =>
      side ? `${side.shiftModelName ? `${side.shiftModelName} ` : ''}${side.startTime}–${side.endTime}` : '–';
    return {
      weekStart,
      versionNo: latest.version.versionNo,
      changes: lines.map((line) => ({
        kind: line.kind,
        employeeId: line.employeeId,
        name: names.get(line.employeeId) ?? '',
        day: sideOf(line).shiftDate,
        before: times(line.before),
        after: times(line.after),
        fields: line.fields,
        needsConfirmation: line.needsConfirmation,
      })),
    };
  });
}
