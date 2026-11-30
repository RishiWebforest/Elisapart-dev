// Report a problem (slice 2g part 3; COM-22; PLAT-59; rules RP-1 to RP-6, decisions D-10 to D-12). A
// person who holds `platform.report_problem` sends the area, page and time (filled in), the error page's
// reference when sent from one, a description and, when ticked, a screenshot of the page. The report gets
// its own short reference (`P-` and five characters, the form the error references of 2h will have) and
// reaches system administration in the Info Board: the holders of `admin.system_status_view` at group
// level, not support accounts (a description or screenshot can show personal data). The list, statuses
// and the reply come with System status (SA-16, slice 2h). No device queue before step 6 (D-12): the id
// is made by the device, so sending twice gives one report.
import { randomInt } from 'node:crypto';
import { isUniqueViolation } from '../../db/conflicts';
import { systemScope, withScope } from '../../db/scope';
import { writeAudit } from '../audit/audit.service';
import { AppError } from '../errors';
import { fileStorage } from '../files/storage';
import { isUuid } from '../lists';
import { notify } from '../notifications/notify';
import { authorize } from '../rights/engine/authorize';
import { actorOf, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { PROBLEM_REPORT_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';

const RIGHT = 'platform.report_problem';
export const HANDLER_RIGHT = 'admin.system_status_view';
/** Letters and digits that cannot be mistaken for each other (no 0/O, 1/I/L). */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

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

const referenceOf = () => `P-${Array.from({ length: 5 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`;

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
    let screenshot: { key: string; type: string; bytes: number } | null = null;
    if (input.screenshot) {
      const bytes = Buffer.from(input.screenshot.base64, 'base64');
      const max = await getSetting(tx, PROBLEM_REPORT_SETTINGS.maxScreenshotBytes);
      if (bytes.length === 0 || bytes.length > max) throw invalid('screenshot', 'too_large', String(max));
      const png = bytes[0] === 0x89 && bytes[1] === 0x50;
      const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
      if (!png && !jpeg) throw invalid('screenshot', 'type', 'A PNG or JPEG picture');
      const type = png ? 'image/png' : 'image/jpeg';
      const key = `problem-reports/${id}/screenshot.${png ? 'png' : 'jpg'}`;
      await fileStorage().put(key, bytes);
      screenshot = { key, type, bytes: bytes.length };
    }
    let reference = referenceOf();
    while (await tx.problemReport.findUnique({ where: { reference }, select: { id: true } })) reference = referenceOf();
    const row = await tx.problemReport.create({
      data: {
        id,
        reference,
        unitId: activeUnitId && ctx.grants.unitIds.includes(activeUnitId) ? activeUnitId : null,
        reporterUserId: reporter,
        area,
        page,
        clientOccurredAt: occurred,
        description,
        errorReference,
        screenshotKey: screenshot?.key ?? null,
        screenshotType: screenshot?.type ?? null,
        screenshotBytes: screenshot?.bytes ?? null,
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
        ...(screenshot ? { href: `/api/v1/problem-reports/${id}/screenshot` } : {}),
      },
      dedupeKey: `problems.report.received:${id}`,
    });
    return viewOf(row);
  });
  // Another person's id is invisible here; the insert then meets it: for this person it does not exist.
  return made.catch((error: unknown) => {
    if (isUniqueViolation(error)) throw notFound();
    throw error;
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
