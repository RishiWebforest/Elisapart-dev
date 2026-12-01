// My data & privacy and the requests for one's data (slice 2g part 2; COM-21, SA-24; HR-21, HR-23;
// rules DP-1 to DP-4, decisions D-3, D-4). Everyone who signs in sees what is stored about them, the
// confirmations they were asked for and the privacy contact, and can ask for their data: a request with
// the day it came in and the day it should be answered by (`privacy.dataAccess.answerDays`). The Super
// Admin (admin.data_export_person) is told, can enter a request that came by letter or e-mail, and marks
// it answered once the export was handed over; the person is told. One open request per person.
import { systemScope, withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../audit/audit.service';
import { berlinDate, isCalendarDay } from '../dates';
import { AppError } from '../errors';
import { sameIdAgain } from '../same-id';
import { isUuid } from '../lists';
import { lockPerson } from '../locks';
import { notify } from '../notifications/notify';
import { authorize } from '../rights/engine/authorize';
import { actorOf, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { PRIVACY_SETTINGS } from '../settings/catalogue';
import { getSetting, setSetting } from '../settings/settings.service';

export const EXPORT_RIGHT = 'admin.data_export_person';

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const conflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);
const dateOf = (value: string) => new Date(`${value}T00:00:00Z`);
const addDays = (value: string, days: number) => day(new Date(dateOf(value).getTime() + days * 86_400_000)) as string;
/** One calendar month on: the same day of the next month, or its last day when it has no such day (31 Jan: 28 or 29 Feb). */
export function addOneMonth(value: string): string {
  const [year = 0, month = 1, dayOfMonth = 1] = value.split('-').map(Number);
  const lastOfNext = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return day(new Date(Date.UTC(year, month, Math.min(dayOfMonth, lastOfNext)))) as string;
}
/**
 * DP-5 (review 04, F-17): the day a request must be answered by: `privacy.dataAccess.answerDays` after it
 * came in, and never later than one calendar month after it (the law's own limit).
 */
export function answerByDay(receivedOn: string, answerDays: number): string {
  const byDays = addDays(receivedOn, answerDays);
  const byMonth = addOneMonth(receivedOn);
  return byDays < byMonth ? byDays : byMonth;
}

export interface DataRequestView {
  id: string;
  source: 'PORTAL' | 'ENTERED';
  reference: string | null;
  receivedOn: string;
  answerBy: string;
  state: 'OPEN' | 'ANSWERED' | 'WITHDRAWN';
  answeredOn: string | null;
  answeredBy: string | null;
  withdrawnAt: string | null;
  createdAt: string;
  /** Past its answer-by day and still open. */
  overdue: boolean;
  version: number;
}

const include = { answeredBy: { select: { displayName: true } } } as const;
type RequestRow = Awaited<ReturnType<Tx['dataAccessRequest']['findUniqueOrThrow']>> & { answeredBy: { displayName: string } | null };

function viewOf(row: RequestRow, today: string): DataRequestView {
  const answerBy = day(row.answerBy) as string;
  return {
    id: row.id,
    source: row.source,
    reference: row.reference,
    receivedOn: day(row.receivedOn) as string,
    answerBy,
    state: row.state,
    answeredOn: day(row.answeredOn),
    answeredBy: row.answeredBy?.displayName ?? null,
    withdrawnAt: row.withdrawnAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    overdue: row.state === 'OPEN' && answerBy < today,
    version: row.version,
  };
}

// ── COM-21: my data & privacy ──────────────────────────────────────────────────────────────────────

export interface MyPrivacy {
  /** DP-1: the confirmations the person was asked for (slice 2d), newest first. */
  acknowledgments: {
    id: string;
    title: string;
    version: number | null;
    state: 'OPEN' | 'CONFIRMED' | 'CANCELLED';
    requestedAt: string;
    dueAt: string | null;
    confirmedAt: string | null;
  }[];
  contact: { name: string; email: string };
  answerDays: number;
  /** The open request, else the newest one; null when the person never asked. */
  request: DataRequestView | null;
}

export async function myPrivacy(ctx: AuthContext): Promise<MyPrivacy> {
  const me = ctx.principal.userId;
  return withScope(scopeOf(ctx), async (tx) => {
    const rows = await tx.acknowledgment.findMany({
      where: { userId: me },
      orderBy: { requestedAt: 'desc' },
      take: 50,
      select: {
        id: true,
        entityType: true,
        entityId: true,
        entityVersion: true,
        status: true,
        requestedAt: true,
        dueAt: true,
        acknowledgedAt: true,
      },
    });
    const files = await tx.file.findMany({
      where: { id: { in: rows.filter((row) => row.entityType === 'File').map((row) => row.entityId) } },
      select: { id: true, title: true },
    });
    const titles = new Map(files.map((file) => [file.id, file.title]));
    const request =
      (await tx.dataAccessRequest.findFirst({ where: { subjectUserId: me, state: 'OPEN' }, include })) ??
      (await tx.dataAccessRequest.findFirst({ where: { subjectUserId: me }, orderBy: { createdAt: 'desc' }, include }));
    return {
      acknowledgments: rows.map((row) => ({
        id: row.id,
        title: titles.get(row.entityId) ?? row.entityType,
        version: row.entityVersion,
        state: row.status === 'ACKNOWLEDGED' ? 'CONFIRMED' : row.status === 'CANCELLED' ? 'CANCELLED' : 'OPEN',
        requestedAt: row.requestedAt.toISOString(),
        dueAt: row.dueAt?.toISOString() ?? null,
        confirmedAt: row.acknowledgedAt?.toISOString() ?? null,
      })),
      contact: { name: await getSetting(tx, PRIVACY_SETTINGS.contactName), email: await getSetting(tx, PRIVACY_SETTINGS.contactEmail) },
      answerDays: await getSetting(tx, PRIVACY_SETTINGS.answerDays),
      request: request ? viewOf(request, berlinDate(ctx.now)) : null,
    };
  });
}

/** Opens a request for a person, after the checks of both ways in. */
async function openRequest(
  tx: Tx,
  ctx: AuthContext,
  id: string,
  subjectUserId: string,
  input: { source: 'PORTAL' | 'ENTERED'; receivedOn: string; reference: string | null },
): Promise<RequestRow> {
  await lockPerson(tx, subjectUserId);
  const open = await tx.dataAccessRequest.findFirst({ where: { subjectUserId, state: 'OPEN' }, include });
  if (open) {
    // X-19: the same request sent twice at once waited for the lock above: this is the request the first made.
    if (open.id === id) return open;
    throw new AppError('DUPLICATE', 409, 'A request of this person is still open.');
  }
  const answerDays = await getSetting(tx, PRIVACY_SETTINGS.answerDays);
  const row = await tx.dataAccessRequest.create({
    data: {
      id,
      subjectUserId,
      source: input.source,
      reference: input.reference,
      receivedOn: dateOf(input.receivedOn),
      answerBy: dateOf(answerByDay(input.receivedOn, answerDays)),
      createdById: ctx.principal.userId,
    },
    include,
  });
  await writeAudit(tx, actorOf(ctx), {
    unitId: null,
    module: 'admin',
    entityType: 'DataAccessRequest',
    entityId: id,
    root: { entityType: 'User', entityId: subjectUserId },
    action: 'CREATE',
    changes: [
      { field: 'channel', old: null, new: input.source },
      { field: 'receivedOn', old: null, new: input.receivedOn },
      ...(input.reference ? [{ field: 'reference', old: null, new: input.reference }] : []),
    ],
  });
  return row;
}

/** DP-2: the person asks for their data. The same id again returns the request. */
export async function requestMyData(ctx: AuthContext, id: string): Promise<DataRequestView> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  const me = ctx.principal.userId;
  const today = berlinDate(ctx.now);
  return withScope(scopeOf(ctx), async (tx) => {
    const again = await tx.dataAccessRequest.findUnique({ where: { id }, include });
    if (again) {
      if (again.subjectUserId !== me) throw notFound();
      return viewOf(again, today);
    }
    const row = await openRequest(tx, ctx, id, me, { source: 'PORTAL', receivedOn: today, reference: null });
    await notify(tx, {
      event: 'privacy.request.received',
      recordType: 'DataAccessRequest',
      recordId: id,
      unitId: null,
      recipients: { groupHolders: { right: EXPORT_RIGHT } },
      actorUserId: me,
      params: {
        name: ctx.principal.displayName,
        date: (day(row.answerBy) as string).split('-').reverse().join('.'),
        href: `/settings/users/${me}/export`,
      },
      dedupeKey: `privacy.request.received:${id}`,
    });
    return viewOf(row, today);
  }).catch((error: unknown) =>
    // X-19: the same request sent twice at once, or the id of another person's request.
    sameIdAgain(error, () =>
      withScope(scopeOf(ctx), async (tx) => {
        const row = await tx.dataAccessRequest.findUnique({ where: { id }, include });
        return row && row.subjectUserId === me ? viewOf(row, today) : null;
      }),
    ),
  );
}

/** DP-2: the person takes back their open request. */
export async function withdrawMyRequest(ctx: AuthContext, id: string, version: number): Promise<DataRequestView> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM data_access_requests WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.dataAccessRequest.findUnique({ where: { id } });
    if (!row || row.subjectUserId !== ctx.principal.userId) throw notFound();
    if (row.version !== version) throw conflict();
    if (row.state !== 'OPEN') throw new AppError('INVALID_STATE', 409, 'Only an open request can be withdrawn.');
    // DP-5 (review 04, F-17): a request that came by letter or e-mail was entered by the Super Admin; it is
    // closed by its answer, not by a click of the person (who may not know it was entered).
    if (row.source !== 'PORTAL') throw new AppError('INVALID_STATE', 409, 'Only a request made in the portal can be withdrawn here.');
    const next = await tx.dataAccessRequest.update({
      where: { id },
      data: { state: 'WITHDRAWN', withdrawnAt: ctx.now, version: { increment: 1 } },
      include,
    });
    await writeAudit(tx, actorOf(ctx), {
      unitId: null,
      module: 'admin',
      entityType: 'DataAccessRequest',
      entityId: id,
      root: { entityType: 'User', entityId: row.subjectUserId },
      action: 'STATUS_CHANGE',
      changes: [{ field: 'state', old: 'OPEN', new: 'WITHDRAWN' }],
    });
    return viewOf(next, berlinDate(ctx.now));
  });
}

// ── SA-24: the Super Admin's side ────────────────────────────────────────────────────────────────

export interface EnterRequestInput {
  receivedOn: string;
  reference: string;
}

/** DP-3: a request that came by letter or e-mail, entered with the day it arrived and a reference. */
export async function enterDataRequest(
  ctx: AuthContext,
  subjectUserId: string,
  id: string,
  input: EnterRequestInput,
): Promise<DataRequestView> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id) || !isUuid(subjectUserId)) throw notFound();
  const today = berlinDate(ctx.now);
  if (!isCalendarDay(input.receivedOn)) throw invalid('receivedOn', 'invalid', 'A day');
  if (input.receivedOn > today) throw invalid('receivedOn', 'future', 'Not in the future');
  const reference = input.reference.trim();
  if (reference === '' || reference.length > 300) throw invalid('reference', 'length', '1 to 300 characters');
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, EXPORT_RIGHT, { unitId: null, access: 'write' });
    const again = await tx.dataAccessRequest.findUnique({ where: { id }, include });
    if (again) return viewOf(again, today);
    if (!(await tx.user.findUnique({ where: { id: subjectUserId }, select: { id: true } }))) throw notFound();
    return viewOf(await openRequest(tx, ctx, id, subjectUserId, { source: 'ENTERED', receivedOn: input.receivedOn, reference }), today);
  });
}

/** DP-4: answered, with the day the export was handed over (and the export, when one was made). */
export async function answerDataRequest(
  ctx: AuthContext,
  id: string,
  input: { version: number; handedOverOn: string; exportJobId?: string | null },
): Promise<DataRequestView> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  const today = berlinDate(ctx.now);
  if (!isCalendarDay(input.handedOverOn)) throw invalid('handedOverOn', 'invalid', 'A day');
  if (input.handedOverOn > today) throw invalid('handedOverOn', 'future', 'Not in the future');
  const exportJobId = input.exportJobId || null;
  if (exportJobId && !isUuid(exportJobId)) throw invalid('exportJobId', 'invalid', 'A data export of this person');
  // DP-5 (review 04, F-17): the export an answer names is a data export of this person that is ready. An
  // export is its asker's own (row-level security), and another Super Admin may have made it, so it is read
  // as the system, before the transaction (never a second connection inside one); the right is checked first.
  const named = exportJobId
    ? await withScope(scopeOf(ctx), async (tx) => {
        await authorize(tx, ctx, EXPORT_RIGHT, { unitId: null, access: 'write' });
      }).then(() =>
        withScope(systemScope('privacy: the export an answer names'), (tx) =>
          tx.exportJob.findUnique({ where: { id: exportJobId }, select: { kind: true, status: true, parameters: true } }),
        ),
      )
    : null;
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, EXPORT_RIGHT, { unitId: null, access: 'write' });
    await tx.$queryRaw`SELECT 1 AS locked FROM data_access_requests WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.dataAccessRequest.findUnique({ where: { id } });
    if (!row) throw notFound();
    if (row.version !== input.version) throw conflict();
    if (row.state !== 'OPEN') throw new AppError('INVALID_STATE', 409, 'Only an open request can be answered.');
    if (input.handedOverOn < (day(row.receivedOn) as string)) throw invalid('handedOverOn', 'before', 'Not before the request came in');
    if (exportJobId) {
      const subject = (named?.parameters as { subjectUserId?: unknown } | null)?.subjectUserId;
      if (!named || named.kind !== 'person' || subject !== row.subjectUserId)
        throw invalid('exportJobId', 'not_this_person', 'A data export of this person');
      if (named.status !== 'READY') throw invalid('exportJobId', 'not_ready', 'The export is not ready (or no longer kept)');
    }
    const next = await tx.dataAccessRequest.update({
      where: { id },
      data: {
        state: 'ANSWERED',
        answeredOn: dateOf(input.handedOverOn),
        answeredById: ctx.principal.userId,
        exportJobId,
        version: { increment: 1 },
      },
      include,
    });
    await writeAudit(tx, actorOf(ctx), {
      unitId: null,
      module: 'admin',
      entityType: 'DataAccessRequest',
      entityId: id,
      root: { entityType: 'User', entityId: row.subjectUserId },
      action: 'STATUS_CHANGE',
      changes: [
        { field: 'state', old: 'OPEN', new: 'ANSWERED' },
        { field: 'answeredOn', old: null, new: input.handedOverOn },
      ],
    });
    await notify(tx, {
      event: 'privacy.request.answered',
      recordType: 'DataAccessRequest',
      recordId: id,
      unitId: null,
      recipients: { users: [row.subjectUserId] },
      actorUserId: ctx.principal.userId,
      params: { date: input.handedOverOn.split('-').reverse().join('.'), href: '/account/privacy' },
      dedupeKey: `privacy.request.answered:${id}`,
    });
    return viewOf(next, today);
  });
}

/** The requests of one person, newest first (SA-24). */
export async function requestsOf(tx: Tx, subjectUserId: string, today: string): Promise<DataRequestView[]> {
  const rows = await tx.dataAccessRequest.findMany({ where: { subjectUserId }, orderBy: { createdAt: 'desc' }, take: 50, include });
  return rows.map((row) => viewOf(row, today));
}

// ── The privacy contact (DP-1), set on SA-15 next to retention ───────────────────────────────────

export async function privacyContact(ctx: AuthContext): Promise<{ name: string; email: string }> {
  return withScope(scopeOf(ctx), async (tx) => ({
    name: await getSetting(tx, PRIVACY_SETTINGS.contactName),
    email: await getSetting(tx, PRIVACY_SETTINGS.contactEmail),
  }));
}

/** The name and e-mail address people see on My data & privacy; central settings, with history. */
export async function setPrivacyContact(
  ctx: AuthContext,
  input: { name: string; email: string },
): Promise<{ name: string; email: string }> {
  if (ctx.viewAs) throw readOnly();
  const name = input.name.trim();
  const email = input.email.trim();
  if (name.length > 120) throw invalid('name', 'length', 'At most 120 characters');
  if (email !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw invalid('email', 'invalid', 'An e-mail address');
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, 'admin.settings_central', { unitId: null, access: 'write' });
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('setting:privacy.contact'))`;
    if ((await getSetting(tx, PRIVACY_SETTINGS.contactName)) !== name)
      await setSetting(tx, actorOf(ctx), PRIVACY_SETTINGS.contactName, name);
    if ((await getSetting(tx, PRIVACY_SETTINGS.contactEmail)) !== email)
      await setSetting(tx, actorOf(ctx), PRIVACY_SETTINGS.contactEmail, email);
    return { name, email };
  });
}
