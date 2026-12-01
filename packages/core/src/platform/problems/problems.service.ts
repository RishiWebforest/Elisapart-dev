// Report a problem (slice 2g part 3; COM-22; PLAT-59; rules RP-1 to RP-6, decisions D-10 to D-12). A
// person who holds `platform.report_problem` sends the area, page and time (filled in), the error page's
// reference when sent from one, a description and, when ticked, a screenshot of the page. The report gets
// its own short reference (`P-` and five characters, the form the error references of 2h will have) and
// reaches system administration in the Info Board: the holders of `admin.system_status_view` at group
// level, not support accounts (a description or screenshot can show personal data). The list, statuses
// and the reply come with System status (SA-16, slice 2h). No device queue before step 6 (D-12): the id
// is made by the device, so sending twice gives one report.
import { systemScope, withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../audit/audit.service';
import { AppError } from '../errors';
import { sameIdAgain } from '../same-id';
import { fileStorage } from '../files/storage';
import { newId, shortReference } from '../ids';
import { isUuid, pageRequest, pageWithin } from '../lists';
import { notify } from '../notifications/notify';
import { authorize } from '../rights/engine/authorize';
import { actorOf, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { PROBLEM_REPORT_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';

const RIGHT = 'platform.report_problem';
export const HANDLER_RIGHT = 'admin.system_status_view';

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);

export interface ProblemReportInput {
  area: string;
  page: string;
  occurredAt: string;
  description: string;
  errorReference?: string | null;
  /** A PNG or JPEG of the page, base64; only when the person ticked it. */
  screenshot?: { type: 'image/png' | 'image/jpeg'; base64: string } | null;
  /** App version, screen size, language, browser; never form values. */
  context?: Record<string, string | number | boolean>;
}

export interface ProblemReportView {
  id: string;
  reference: string;
  sentAt: string;
  area: string;
  page: string;
  errorReference: string | null;
  screenshot: boolean;
}

export interface ProblemReportSettings {
  screenshotDefault: boolean;
  maxScreenshotBytes: number;
}

const referenceOf = () => shortReference('P');

/** What the dialog needs before it opens: whether the screenshot starts ticked, how large it may be. */
export async function problemReportSettings(ctx: AuthContext): Promise<ProblemReportSettings> {
  return withScope(scopeOf(ctx), async (tx) => ({
    screenshotDefault: await getSetting(tx, PROBLEM_REPORT_SETTINGS.screenshotDefault),
    maxScreenshotBytes: await getSetting(tx, PROBLEM_REPORT_SETTINGS.maxScreenshotBytes),
  }));
}

/** RP-1 to RP-5: the report, under the id the device made. The same id again returns it. */
export async function reportProblem(
  ctx: AuthContext,
  id: string,
  input: ProblemReportInput,
  activeUnitId: string | null = null,
): Promise<ProblemReportView> {
  if (!isUuid(id)) throw notFound();
  const description = input.description.trim();
  if (description.length < 10 || description.length > 2000) throw invalid('description', 'length', '10 to 2,000 characters');
  const area = input.area.trim().slice(0, 80) || '–';
  const page = input.page.trim().slice(0, 200);
  if (!page.startsWith('/')) throw invalid('page', 'invalid', 'A page of the portal');
  const occurred = new Date(input.occurredAt);
  if (Number.isNaN(occurred.getTime())) throw invalid('occurredAt', 'invalid', 'A time');
  const errorReference = input.errorReference?.trim().slice(0, 100) || null;
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  const reporter = ctx.principal.userId;
  // Slice 2h: the error this report belongs to, when its error reference is one of the portal's (`E-…`).
  // Read before the transaction, as the system: error occurrences are system administration's rows.
  // ER-10 (review 04, F-25): only an error the reporter met themselves is linked. A reference of someone
  // else's failure (typed in, or passed on) stays in the report as the text it is, without a link.
  const named = errorReference?.startsWith('E-')
    ? await withScope(systemScope('problem report: the error it names'), (tx) =>
        tx.errorEvent.findUnique({ where: { reference: errorReference }, select: { id: true, userId: true } }),
      )
    : null;
  const errorEventId = named && named.userId === reporter ? named.id : null;
  /** The picture written for this request, to take it away again if the report is not written. */
  let written: string | null = null;
  const made = withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, RIGHT, {
      unitId: activeUnitId && ctx.grants.unitIds.includes(activeUnitId) ? activeUnitId : 'ANY',
      access: 'read',
    });
    const again = await tx.problemReport.findUnique({ where: { id } });
    if (again) {
      if (again.reporterUserId !== reporter) throw notFound();
      return viewOf(again);
    }
    // RP-7 (review 04, F-26): at most so many reports of a person within 24 hours. Counted under a lock per
    // person, so a burst sent at the same moment cannot pass the limit together.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`problem-reports:${reporter}`}))`;
    const limit = await getSetting(tx, PROBLEM_REPORT_SETTINGS.maxPerDay);
    const recent = await tx.problemReport.count({
      where: { reporterUserId: reporter, createdAt: { gt: new Date(ctx.now.getTime() - 86_400_000) } },
    });
    if (recent >= limit) {
      throw new AppError('PROBLEM_REPORT_LIMIT', 429, `At most ${limit} reports within a day.`, [
        { field: 'description', code: String(limit), message: `At most ${limit}` },
      ]);
    }
    let screenshot: { key: string; type: string; bytes: number } | null = null;
    if (input.screenshot) {
      const bytes = Buffer.from(input.screenshot.base64, 'base64');
      const max = await getSetting(tx, PROBLEM_REPORT_SETTINGS.maxScreenshotBytes);
      if (bytes.length === 0 || bytes.length > max) throw invalid('screenshot', 'too_large', String(max));
      const png = bytes[0] === 0x89 && bytes[1] === 0x50;
      const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
      if (!png && !jpeg) throw invalid('screenshot', 'type', 'A PNG or JPEG picture');
      const type = png ? 'image/png' : 'image/jpeg';
      // RP-7: a name of its own for every picture. Under the report's id alone, a request with an id that
      // exists already (another person's, which is invisible here, or the same sent twice) overwrote the
      // picture of the report that was there. A picture whose report is not written in the end is removed.
      const key = `problem-reports/${id}/${newId()}.${png ? 'png' : 'jpg'}`;
      await fileStorage().put(key, bytes);
      written = key;
      screenshot = { key, type, bytes: bytes.length };
    }
    let reference = referenceOf();
    while (await tx.problemReport.findUnique({ where: { reference }, select: { id: true } })) reference = referenceOf();
    const row = await tx.problemReport.create({
      data: {
        id,
        reference,
        subjectUnitId: activeUnitId && ctx.grants.unitIds.includes(activeUnitId) ? activeUnitId : null,
        reporterUserId: reporter,
        area,
        page,
        clientOccurredAt: occurred,
        description,
        errorReference,
        screenshotKey: screenshot?.key ?? null,
        screenshotType: screenshot?.type ?? null,
        screenshotBytes: screenshot?.bytes ?? null,
        // Slice 2h: the error this report belongs to, when its error reference is one of ours.
        errorEventId,
        clientContext: Object.fromEntries(
          Object.entries(input.context ?? {})
            .slice(0, 20)
            .map(([key, value]) => [key.slice(0, 40), typeof value === 'string' ? value.slice(0, 300) : value]),
        ),
      },
    });
    await writeAudit(tx, actorOf(ctx), {
      unitId: null,
      module: 'platform',
      entityType: 'ProblemReport',
      entityId: id,
      action: 'CREATE',
      changes: [
        { field: 'reference', old: null, new: reference },
        { field: 'area', old: null, new: area },
        { field: 'page', old: null, new: page },
      ],
    });
    await notify(tx, {
      event: 'problems.report.received',
      recordType: 'ProblemReport',
      recordId: id,
      unitId: null,
      recipients: { groupHolders: { right: HANDLER_RIGHT } },
      actorUserId: reporter,
      params: {
        reference,
        name: ctx.principal.displayName,
        area,
        page,
        description: description.length > 300 ? `${description.slice(0, 299)}…` : description,
        errorReference: errorReference ?? '–',
        screenshot: screenshot ? 'yes' : 'no',
        href: `/settings/system?report=${id}`,
      },
      dedupeKey: `problems.report.received:${id}`,
    });
    return viewOf(row);
  });
  // X-19: the same report sent twice at once (the second answer is the report the first one made), or
  // another person's id, which is invisible here: for this person it does not exist.
  return made.catch(async (error: unknown) => {
    if (written)
      await fileStorage()
        .remove(written)
        .catch(() => undefined);
    return sameIdAgain(error, () =>
      withScope(scopeOf(ctx), async (tx) => {
        const row = await tx.problemReport.findUnique({ where: { id } });
        return row && row.reporterUserId === reporter ? viewOf(row) : null;
      }),
    );
  });
}

function viewOf(row: {
  id: string;
  reference: string;
  createdAt: Date;
  area: string;
  page: string;
  errorReference: string | null;
  screenshotKey: string | null;
}): ProblemReportView {
  return {
    id: row.id,
    reference: row.reference,
    sentAt: row.createdAt.toISOString(),
    area: row.area,
    page: row.page,
    errorReference: row.errorReference,
    screenshot: row.screenshotKey !== null,
  };
}

/** May this person handle problem reports? The handler right at group level, and not a support account (D-10). */
export function handlesProblemReports(ctx: AuthContext): boolean {
  if (ctx.principal.kind === 'SUPPORT') return false;
  const info = ctx.grants.group.get(HANDLER_RIGHT);
  return info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
}

/** RP-5: the screenshot of a report, for system administration only. */
export async function problemReportScreenshot(
  ctx: AuthContext,
  id: string,
): Promise<{ bytes: Buffer; contentType: string; fileName: string }> {
  if (!isUuid(id)) throw notFound();
  if (!handlesProblemReports(ctx)) throw new AppError('PERMISSION_DENIED', 403, 'Only system administration sees problem reports.');
  const row = await withScope(systemScope('problem report: screenshot'), (tx) =>
    tx.problemReport.findUnique({ where: { id }, select: { reference: true, screenshotKey: true, screenshotType: true } }),
  );
  if (!row?.screenshotKey || !row.screenshotType) throw notFound();
  return {
    bytes: await fileStorage().get(row.screenshotKey),
    contentType: row.screenshotType,
    fileName: `${row.reference}.${row.screenshotType === 'image/png' ? 'png' : 'jpg'}`,
  };
}

// ── System status: the list, the reply, the state (slice 2h part 1; rules PB-1 to PB-4, decision D-7) ──

export interface ProblemReportRow {
  id: string;
  reference: string;
  state: 'OPEN' | 'IN_PROGRESS' | 'COMPLETED';
  reporter: string;
  unit: string | null;
  area: string;
  createdAt: string;
  screenshot: boolean;
  replies: number;
  forwarded: boolean;
  version: number;
}

export interface ProblemReportDetail extends ProblemReportRow {
  page: string;
  occurredAt: string;
  description: string;
  errorReference: string | null;
  /** The error group the report belongs to, when its reference is one of the portal's errors. */
  errorGroupId: string | null;
  context: Record<string, string | number | boolean>;
  forwardedAt: string | null;
  forwardedNote: string | null;
  replyList: { id: string; author: string; text: string; createdAt: string }[];
}

const handlerOnly = (ctx: AuthContext) => {
  if (!handlesProblemReports(ctx)) throw new AppError('PERMISSION_DENIED', 403, 'Only system administration sees problem reports.');
};
const listInclude = {
  reporter: { select: { displayName: true } },
  unit: { select: { shortName: true } },
  _count: { select: { replies: true } },
} as const;

function rowOf(row: {
  id: string;
  reference: string;
  state: 'OPEN' | 'IN_PROGRESS' | 'COMPLETED';
  reporter: { displayName: string };
  unit: { shortName: string } | null;
  area: string;
  createdAt: Date;
  screenshotKey: string | null;
  forwardedToSupportAt: Date | null;
  version: number;
  _count: { replies: number };
}): ProblemReportRow {
  return {
    id: row.id,
    reference: row.reference,
    state: row.state,
    reporter: row.reporter.displayName,
    unit: row.unit?.shortName ?? null,
    area: row.area,
    createdAt: row.createdAt.toISOString(),
    screenshot: row.screenshotKey !== null,
    replies: row._count.replies,
    forwarded: row.forwardedToSupportAt !== null,
    version: row.version,
  };
}

/** PB-1: the reports by state, newest first. Read as the system after the handler check (reports are their reporters' rows). */
export async function listProblemReports(ctx: AuthContext, query: { state?: string; page?: number; limit?: number }) {
  handlerOnly(ctx);
  const state = (['OPEN', 'IN_PROGRESS', 'COMPLETED'] as const).find((value) => value === query.state);
  const { page, limit } = pageRequest(query, 10, 50);
  return withScope(scopeOf(ctx), async (tx) => {
    const where = state ? { state } : {};
    const total = await tx.problemReport.count({ where });
    const current = pageWithin(page, limit, total);
    const rows = await tx.problemReport.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (current - 1) * limit,
      take: limit,
      include: listInclude,
    });
    return { items: rows.map(rowOf), pagination: { page: current, limit, total } };
  });
}

async function detailOf(tx: Tx, id: string): Promise<ProblemReportDetail> {
  const row = await tx.problemReport.findUnique({
    where: { id },
    include: {
      ...listInclude,
      errorEvent: { select: { groupId: true } },
      replies: { orderBy: { createdAt: 'asc' }, include: { author: { select: { displayName: true } } } },
    },
  });
  if (!row) throw notFound();
  return {
    ...rowOf(row),
    page: row.page,
    occurredAt: row.clientOccurredAt.toISOString(),
    description: row.description,
    errorReference: row.errorReference,
    errorGroupId: row.errorEvent?.groupId ?? null,
    context: row.clientContext as Record<string, string | number | boolean>,
    forwardedAt: row.forwardedToSupportAt?.toISOString() ?? null,
    forwardedNote: row.forwardedNote,
    replyList: row.replies.map((reply) => ({
      id: reply.id,
      author: reply.author.displayName,
      text: reply.body,
      createdAt: reply.createdAt.toISOString(),
    })),
  };
}

export async function problemReportDetail(ctx: AuthContext, id: string): Promise<ProblemReportDetail> {
  handlerOnly(ctx);
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), (tx) => detailOf(tx, id));
}

/** PB-4: the state by hand; "forwarded to support" as a mark with a note of what was passed on and how. */
export async function changeProblemReport(
  ctx: AuthContext,
  id: string,
  input: { version: number; state?: 'OPEN' | 'IN_PROGRESS' | 'COMPLETED'; forwardedNote?: string | null },
): Promise<ProblemReportDetail> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  handlerOnly(ctx);
  if (!isUuid(id)) throw notFound();
  const note = input.forwardedNote === undefined ? undefined : input.forwardedNote?.trim() || null;
  if (note && note.length > 500) throw invalid('forwardedNote', 'length', 'At most 500 characters');
  return withScope(scopeOf(ctx), async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM problem_reports WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.problemReport.findUnique({ where: { id } });
    if (!row) throw notFound();
    if (row.version !== input.version)
      throw new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
    const changes = [
      ...(input.state && input.state !== row.state ? [{ field: 'state', old: row.state, new: input.state }] : []),
      ...(note !== undefined && note !== row.forwardedNote ? [{ field: 'forwardedNote', old: row.forwardedNote, new: note }] : []),
    ];
    if (changes.length > 0) {
      await tx.problemReport.update({
        where: { id },
        data: {
          ...(input.state ? { state: input.state } : {}),
          ...(note !== undefined ? { forwardedNote: note, forwardedToSupportAt: note ? (row.forwardedToSupportAt ?? ctx.now) : null } : {}),
          version: { increment: 1 },
        },
      });
      await writeAudit(tx, actorOf(ctx), {
        unitId: null,
        module: 'platform',
        entityType: 'ProblemReport',
        entityId: id,
        action: 'UPDATE',
        changes,
      });
    }
    return detailOf(tx, id);
  });
}

/** PB-3: the answer goes to the reporter's Info Board and stays on the report; an open report is then in progress. */
export async function replyToProblemReport(ctx: AuthContext, id: string, replyId: string, text: string): Promise<ProblemReportDetail> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  handlerOnly(ctx);
  if (!isUuid(id) || !isUuid(replyId)) throw notFound();
  const body = text.trim();
  if (body.length < 1 || body.length > 2000) throw invalid('text', 'length', '1 to 2,000 characters');
  return withScope(scopeOf(ctx), async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM problem_reports WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.problemReport.findUnique({ where: { id } });
    if (!row) throw notFound();
    // The same reply sent twice is one reply.
    if (!(await tx.problemReportReply.findUnique({ where: { id: replyId }, select: { id: true } }))) {
      await tx.problemReportReply.create({ data: { id: replyId, reportId: id, authorUserId: ctx.principal.userId, body } });
      if (row.state === 'OPEN') await tx.problemReport.update({ where: { id }, data: { state: 'IN_PROGRESS', version: { increment: 1 } } });
      await notify(tx, {
        event: 'problems.report.replied',
        recordType: 'ProblemReport',
        recordId: id,
        unitId: null,
        recipients: { users: [row.reporterUserId] },
        actorUserId: ctx.principal.userId,
        params: { reference: row.reference, text: body },
        dedupeKey: `problems.report.replied:${replyId}`,
      });
    }
    return detailOf(tx, id);
  });
}
