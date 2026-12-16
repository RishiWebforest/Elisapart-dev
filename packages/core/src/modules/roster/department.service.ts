// The department heads' side of the roster and the noticeboard print (build step 5, part 3; docs/plans/roster.md,
// rules R-17, R-18; TIME-04, TIME-12; decision 10). A department head reads the draft of the departments they head
// and comments on it for the roster admins; after the next publication the head no longer sees that comment, the
// admins do. DH-01 shows what the built modules give: their departments, today's and this week's published shifts
// of their people, the drafts waiting for comments, the open confirmations of their people.
import { withScope, type Tx } from '../../db/scope';
import { berlinDate, dateOnly, dayOf } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { isUuid } from '../../platform/lists';
import { notify } from '../../platform/notifications/notify';
import { sameIdAgain } from '../../platform/same-id';
import { authorize } from '../../platform/rights/engine/authorize';
import { scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { leaversOf, publishedDepartmentsOf } from './open-changes';
import { latestPublished } from './publication.service';
import { isoWeekOf, mondayOf } from './week.service';
import { departmentScopeOf, withinScope } from './scope';

const VIEW_DRAFT = 'roster.view_draft';
const COMMENT = 'roster.comment_draft';
const PRINT = 'roster.export_pdf';
const DAY = 86_400_000;

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const addDays = (day: string, days: number) => dayOf(new Date(dateOnly(day).getTime() + days * DAY));

/** The departments of a hotel the reader reaches with a right: all (scope ALL) or the ones they head. */
function departmentScope(ctx: AuthContext, unitId: string, right: string): string[] | null {
  const all = ctx.grants.units.get(unitId)?.get(right)?.scopes.includes('ALL') ?? false;
  return all ? null : (ctx.headedDepartments?.get(unitId) ?? []);
}

async function departmentsOf(tx: Tx, unitId: string, scope: string[] | null) {
  const rows = await tx.unitDepartment.findMany({
    where: { unitId, active: true, ...(scope ? { id: { in: scope } } : {}) },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    select: { id: true, department: { select: { name: true } } },
  });
  return rows.map((row) => ({ id: row.id, name: row.department.name }));
}

// ── DH-01 ──────────────────────────────────────────────────────────────────────

export interface DepartmentOverview {
  unitId: string;
  today: string;
  departments: {
    id: string;
    name: string;
    /** Today's published shifts of the department. */
    today: { employeeId: string; name: string; startTime: string; endTime: string; shiftModelName: string | null }[];
    /** This week's published shifts per day (Monday first). */
    week: number[];
    /** People of the department with a shift change they have not confirmed yet. */
    openConfirmations: number;
  }[];
  /** Weeks from this one on whose draft is not published yet and has shifts in these departments. */
  drafts: { weekStart: string; isoWeek: number; shifts: number; comments: number; published: boolean }[];
  /** Whether the reader may comment (DH-02). */
  mayComment: boolean;
}

/** DH-01 (decision 10): for who reads drafts with the department scope, or all of a hotel's. */
export async function departmentOverview(ctx: AuthContext, unitId: string): Promise<DepartmentOverview> {
  if (!isUuid(unitId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW_DRAFT, { unitId, access: 'read' });
    const scope = departmentScope(ctx, unitId, VIEW_DRAFT);
    const departments = await departmentsOf(tx, unitId, scope);
    const ids = departments.map((d) => d.id);
    const today = berlinDate(ctx.now);
    const monday = mondayOf(today);
    const week = await tx.rosterWeek.findUnique({ where: { unitId_weekStart: { unitId, weekStart: dateOnly(monday) } } });
    const published = week ? (await latestPublished(tx, week)).shifts.filter((s) => ids.includes(s.unitDepartmentId)) : [];
    const names = new Map(
      (
        await tx.employee.findMany({
          where: { id: { in: [...new Set(published.map((s) => s.employeeId))] } },
          select: { id: true, firstName: true, lastName: true },
        })
      ).map((p) => [p.id, `${p.firstName} ${p.lastName}`]),
    );
    // Review 09, F-01 and F-08 (decision 2, fixes decision 2): the open confirmations as ADM-06 counts them: not a
    // leaver's, and by the department of the shift as last published.
    const asked = (
      await tx.shiftChange.findMany({
        where: { unitId, requiresAcknowledgment: true, acknowledgedAt: null, supersededById: null },
        select: {
          unitId: true,
          rosterWeekId: true,
          shiftKey: true,
          employeeId: true,
          rosterWeek: { select: { weekStart: true } },
          newPublishedShift: { select: { shiftDate: true } },
          previousPublishedShift: { select: { shiftDate: true } },
        },
      })
    ).map((row) => ({ ...row, day: dayOf((row.newPublishedShift ?? row.previousPublishedShift)?.shiftDate ?? row.rosterWeek.weekStart) }));
    const leftOpen = await leaversOf(tx, asked);
    const departmentOfOpen = await publishedDepartmentsOf(tx, asked);
    const open = asked
      .filter((row) => !leftOpen(row))
      .map((row) => ({ employeeId: row.employeeId, unitDepartmentId: departmentOfOpen(row) }));
    const weeks = await tx.rosterWeek.findMany({
      where: { unitId, weekStart: { gte: dateOnly(monday), lte: dateOnly(addDays(monday, 35)) } },
      orderBy: { weekStart: 'asc' },
      select: {
        id: true,
        weekStart: true,
        latestVersionNo: true,
        hasUnpublishedChanges: true,
        shifts: { where: { unitDepartmentId: { in: ids } }, select: { id: true } },
        draftComments: { where: { unitDepartmentId: { in: ids } }, select: { draftForVersionNo: true } },
      },
    });
    return {
      unitId,
      today,
      departments: departments.map((department) => {
        const mine = published.filter((s) => s.unitDepartmentId === department.id);
        const people = new Set(open.filter((c) => c.unitDepartmentId === department.id).map((c) => c.employeeId));
        return {
          id: department.id,
          name: department.name,
          today: mine
            .filter((s) => s.shiftDate === today)
            .map((s) => ({
              employeeId: s.employeeId,
              name: names.get(s.employeeId) ?? '',
              startTime: s.startTime,
              endTime: s.endTime,
              shiftModelName: s.shiftModelName,
            })),
          week: Array.from({ length: 7 }, (_, i) => mine.filter((s) => s.shiftDate === addDays(monday, i)).length),
          openConfirmations: people.size,
        };
      }),
      drafts: weeks
        .filter((w) => w.shifts.length > 0 && (w.latestVersionNo === 0 || w.hasUnpublishedChanges))
        .map((w) => ({
          weekStart: dayOf(w.weekStart),
          isoWeek: isoWeekOf(dayOf(w.weekStart)).week,
          shifts: w.shifts.length,
          comments: w.draftComments.filter((c) => scope === null || c.draftForVersionNo > w.latestVersionNo).length,
          published: w.latestVersionNo > 0,
        })),
      mayComment: !ctx.viewAs && (ctx.grants.units.get(unitId)?.get(COMMENT)?.scopes.length ?? 0) > 0,
    };
  });
}

// ── DH-02: comments on the draft ───────────────────────────────────────────────

export interface DraftComment {
  id: string;
  unitDepartmentId: string;
  departmentName: string;
  authorName: string;
  mine: boolean;
  body: string;
  createdAt: string;
  /** The version this comment was written before. */
  draftForVersionNo: number;
  /** Published since: the head no longer sees it, the admins do (R-17). */
  overtaken: boolean;
}

/**
 * The comments on a week's draft (R-17): the admins (scope ALL) read every comment; a department head reads the
 * comments on their departments written for the draft not published yet.
 */
export async function draftComments(ctx: AuthContext, unitId: string, weekStart: string): Promise<DraftComment[]> {
  if (!isUuid(unitId)) throw notFound();
  if (mondayOf(weekStart) !== weekStart) throw invalid('weekStart', 'not_monday', 'A Monday');
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW_DRAFT, { unitId, access: 'read' });
    const scope = departmentScope(ctx, unitId, VIEW_DRAFT);
    const week = await tx.rosterWeek.findUnique({ where: { unitId_weekStart: { unitId, weekStart: dateOnly(weekStart) } } });
    if (!week) return [];
    const rows = await tx.rosterDraftComment.findMany({
      where: {
        rosterWeekId: week.id,
        ...(scope === null ? {} : { unitDepartmentId: { in: scope }, draftForVersionNo: { gt: week.latestVersionNo } }),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        unitDepartmentId: true,
        body: true,
        createdAt: true,
        draftForVersionNo: true,
        authorId: true,
        author: { select: { displayName: true } },
        unitDepartment: { select: { department: { select: { name: true } } } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      unitDepartmentId: row.unitDepartmentId,
      departmentName: row.unitDepartment.department.name,
      authorName: row.author.displayName,
      mine: row.authorId === ctx.principal.userId,
      body: row.body,
      createdAt: row.createdAt.toISOString(),
      draftForVersionNo: row.draftForVersionNo,
      overtaken: row.draftForVersionNo <= week.latestVersionNo,
    }));
  });
}

/**
 * DH-02 (R-17): a department head comments on the draft of a department they head (`roster.comment_draft`); the
 * roster admins are told. A week without a draft, or one that is over, takes no comment. The same id again is one
 * comment (X-19).
 */
export async function commentDraft(
  ctx: AuthContext,
  id: string,
  input: { unitId: string; weekStart: string; unitDepartmentId: string; body: string },
): Promise<DraftComment> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id) || !isUuid(input.unitId) || !isUuid(input.unitDepartmentId)) throw notFound();
  if (mondayOf(input.weekStart) !== input.weekStart) throw invalid('weekStart', 'not_monday', 'A Monday');
  const body = input.body.trim();
  if (!body) throw invalid('body', 'required', 'A comment');
  if (body.length > 2000) throw invalid('body', 'too_long', 'At most 2,000 characters');
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, COMMENT, { unitId: input.unitId, access: 'write' });
    const scope = departmentScope(ctx, input.unitId, COMMENT);
    if (scope !== null && !scope.includes(input.unitDepartmentId)) throw notFound();
    const department = await tx.unitDepartment.findFirst({
      where: { id: input.unitDepartmentId, unitId: input.unitId },
      select: { id: true },
    });
    if (!department) throw notFound();
    const week = await tx.rosterWeek.findUnique({
      where: { unitId_weekStart: { unitId: input.unitId, weekStart: dateOnly(input.weekStart) } },
    });
    if (!week) throw new AppError('INVALID_STATE', 409, 'This week has no draft yet.');
    if (addDays(input.weekStart, 7) <= berlinDate(ctx.now)) throw new AppError('INVALID_STATE', 409, 'This week is over.');
    const existing = await tx.rosterDraftComment.findUnique({ where: { id }, select: { id: true, authorId: true } });
    if (existing && existing.authorId !== ctx.principal.userId) throw notFound();
    if (!existing) {
      await tx.rosterDraftComment.create({
        data: {
          id,
          unitId: input.unitId,
          rosterWeekId: week.id,
          unitDepartmentId: input.unitDepartmentId,
          draftForVersionNo: week.latestVersionNo + 1,
          authorId: ctx.principal.userId,
          body,
        },
      });
      const name = await tx.unitDepartment.findUniqueOrThrow({
        where: { id: input.unitDepartmentId },
        select: { department: { select: { name: true } } },
      });
      await notify(tx, {
        event: 'roster.draft.comment',
        recordType: 'RosterWeek',
        recordId: week.id,
        unitId: input.unitId,
        recipients: { holders: { right: 'roster.edit', unitId: input.unitId } },
        actorUserId: ctx.principal.userId,
        params: { week: isoWeekOf(input.weekStart).week, department: name.department.name, href: `/admin/roster?week=${input.weekStart}` },
        dedupeKey: `roster.draft.comment:${id}`,
      });
    }
    const row = await tx.rosterDraftComment.findUniqueOrThrow({
      where: { id },
      select: {
        id: true,
        unitDepartmentId: true,
        body: true,
        createdAt: true,
        draftForVersionNo: true,
        author: { select: { displayName: true } },
        unitDepartment: { select: { department: { select: { name: true } } } },
      },
    });
    return {
      id: row.id,
      unitDepartmentId: row.unitDepartmentId,
      departmentName: row.unitDepartment.department.name,
      authorName: row.author.displayName,
      mine: true,
      body: row.body,
      createdAt: row.createdAt.toISOString(),
      draftForVersionNo: row.draftForVersionNo,
      overtaken: row.draftForVersionNo <= week.latestVersionNo,
    };
  }).catch((error: unknown) =>
    sameIdAgain(error, async () => {
      const comments = await draftComments(ctx, input.unitId, input.weekStart).catch(() => []);
      return comments.find((comment) => comment.id === id) ?? null;
    }),
  );
}

// ── The noticeboard print (R-18, TIME-12, decision 7) ──────────────────────────

export interface RosterPrint {
  unitId: string;
  hotelName: string;
  weekStart: string;
  isoWeek: number;
  days: string[];
  version: { versionNo: number; publishedAt: string } | null;
  departments: {
    id: string;
    name: string;
    people: {
      employeeId: string;
      name: string;
      days: { startTime: string; endTime: string; endsNextDay: boolean; shiftModelName: string | null }[][];
    }[];
  }[];
}

/** The latest published week of a hotel (or one department) for the noticeboard, without notes (`roster.export_pdf`). */
export async function rosterPrint(ctx: AuthContext, unitId: string, weekStart: string, departmentId?: string | null): Promise<RosterPrint> {
  if (!isUuid(unitId) || (departmentId && !isUuid(departmentId))) throw notFound();
  if (mondayOf(weekStart) !== weekStart) throw invalid('weekStart', 'not_monday', 'A Monday');
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, PRINT, { unitId, access: 'read' });
    const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { name: true } });
    if (!unit) throw notFound();
    const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
    const week = await tx.rosterWeek.findUnique({ where: { unitId_weekStart: { unitId, weekStart: dateOnly(weekStart) } } });
    const latest = week ? await latestPublished(tx, week) : { version: null, shifts: [] };
    // Review 08, F-03 (decision 3): a head prints only the departments they head.
    const scope = departmentScopeOf(ctx, unitId, PRINT);
    const shifts = latest.shifts.filter(
      (s) => (!departmentId || s.unitDepartmentId === departmentId) && withinScope(scope, s.unitDepartmentId),
    );
    const departments = (await departmentsOf(tx, unitId, null)).filter((d) => shifts.some((s) => s.unitDepartmentId === d.id));
    const names = new Map(
      (
        await tx.employee.findMany({
          where: { id: { in: [...new Set(shifts.map((s) => s.employeeId))] } },
          select: { id: true, firstName: true, lastName: true },
        })
      ).map((p) => [p.id, `${p.firstName} ${p.lastName}`]),
    );
    return {
      unitId,
      hotelName: unit.name,
      weekStart,
      isoWeek: isoWeekOf(weekStart).week,
      days,
      version: latest.version ? { versionNo: latest.version.versionNo, publishedAt: latest.version.publishedAt.toISOString() } : null,
      departments: departments.map((department) => {
        const mine = shifts.filter((s) => s.unitDepartmentId === department.id);
        const people = [...new Set(mine.map((s) => s.employeeId))]
          .map((employeeId) => ({
            employeeId,
            name: names.get(employeeId) ?? '',
            days: days.map((day) =>
              mine
                .filter((s) => s.employeeId === employeeId && s.shiftDate === day)
                .map((s) => ({ startTime: s.startTime, endTime: s.endTime, endsNextDay: s.endsNextDay, shiftModelName: s.shiftModelName })),
            ),
          }))
          .sort((a, b) => a.name.localeCompare(b.name, 'de'));
        return { id: department.id, name: department.name, people };
      }),
    };
  });
}
