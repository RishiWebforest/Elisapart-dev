// SA-13 Audit search (slice 2d, rules AU-1 to AU-4; PLAT-67, HR-23, PLAT-71). One screen for two
// readers (decision 8 of 25 Nov 2026): with `admin.audit_search_central` every entry of every hotel,
// the entries without a hotel and the access log; with `platform.audit_view_unit` alone the entries of
// the hotels where it is held, never those without a hotel, never the access log. Values are shown as
// in the History panel (`presentEntries`: protected values only with their reveal right).
import { Prisma } from '../../generated/prisma/client';
import { withScope, type Tx } from '../../db/scope';
import { berlinDate, berlinDayStart, dateOnly, dayOf, isCalendarDay, nextDay } from '../dates';
import { AppError } from '../errors';
import { decodeCursor, encodeCursor, isUuid, likeText } from '../lists';
import { recordAccess } from '../registry/access';
import { MODULE_KEYS } from '../rights/catalogue/types';
import { scopeOf } from '../rights/engine/context';
import type { AuthContext, GrantInfo } from '../rights/engine/types';
import type { AuditAction, SensitiveAccessType } from './audit.service';
import { ENTRY_COLUMNS, nameIds, presentEntries, type EntryView, type RawEntry } from './entries';

export const AUDIT_CENTRAL = 'admin.audit_search_central';
export const AUDIT_UNIT = 'platform.audit_view_unit';
export const AUDIT_PAGE = 50;
/** AU-2: the longest period one search (and one export) may span. */
export const AUDIT_MAX_DAYS = 366;
/** The count stops here: "more than 1,000". */
export const AUDIT_COUNT_CAP = 1000;

/** The modules that write entries so far, for the filter; each module of a later step adds itself. */
export const AUDIT_MODULES = ['platform', 'admin', 'hr', 'tasks'] as const;

export const AUDIT_ACTIONS: readonly AuditAction[] = [
  'CREATE',
  'UPDATE',
  'STATUS_CHANGE',
  'ARCHIVE',
  'RESTORE',
  'DELETE',
  'ANONYMISE',
  'LINK',
  'UNLINK',
  'APPROVE',
  'REJECT',
  'RETURN',
  'REOPEN',
  'EXPORT',
  'DOWNLOAD',
  'SEND',
  'CONFIG_CHANGE',
];
export const ACCESS_KINDS: readonly SensitiveAccessType[] = [
  'VIEW_FIELD',
  'VIEW_RECORD',
  'DOWNLOAD_FILE',
  'EXPORT',
  'REVEAL_MASKED',
  'VIEW_AS_START',
  'VIEW_AS_END',
  'SUPPORT_ACCESS',
];

const effective = (info: GrantInfo | undefined): boolean => info !== undefined && info.missing.length === 0 && info.scopes.length > 0;

export interface AuditReach {
  /** Every hotel, the entries without a hotel, the access log. */
  central: boolean;
  /** Without `central`: the hotels whose entries the reader may search. */
  units: string[];
}

/** AU-1: what this reader may search; null when nothing. */
export function auditReach(ctx: AuthContext): AuditReach | null {
  if (effective(ctx.grants.group.get(AUDIT_CENTRAL))) return { central: true, units: [...ctx.grants.unitIds] };
  const units = ctx.grants.unitIds.filter((unitId) => effective(ctx.grants.units.get(unitId)?.get(AUDIT_UNIT)));
  return units.length > 0 ? { central: false, units } : null;
}

function reachOrDeny(ctx: AuthContext): AuditReach {
  const reach = auditReach(ctx);
  if (!reach) throw new AppError('PERMISSION_DENIED', 403, 'The audit search needs the right to read the audit log.');
  return reach;
}

export interface AuditFilters {
  /** YYYY-MM-DD, Berlin; default: six days before `to`. */
  from?: string | null;
  /** YYYY-MM-DD, Berlin; default: today. */
  to?: string | null;
  /** A hotel, or `group` for the entries without a hotel (central only). */
  unit?: string | null;
  module?: string | null;
  action?: string | null;
  /** A person's id, `system`, or `interface:<key>`. */
  actor?: string | null;
  /** Process number, person, reason or field name. */
  q?: string | null;
}

export interface Period {
  from: string;
  to: string;
}

/** AU-2: the period of a search, checked: both days real, `from` not after `to`, at most a year. */
export function periodOf(filters: Pick<AuditFilters, 'from' | 'to'>, now: Date): Period {
  const bad = (field: string, code: string, message: string) => new AppError('VALIDATION_ERROR', 400, message, [{ field, code, message }]);
  for (const field of ['from', 'to'] as const) {
    const value = filters[field];
    if (value && !isCalendarDay(value)) throw bad(field, 'invalid_date', 'YYYY-MM-DD');
  }
  const to = filters.to || berlinDate(now);
  const from = filters.from || dayOf(new Date(dateOnly(to).getTime() - 6 * 86_400_000));
  if (from > to) throw bad('from', 'after_to', 'The period starts after it ends.');
  const days = Math.round((dateOnly(to).getTime() - dateOnly(from).getTime()) / 86_400_000) + 1;
  if (days > AUDIT_MAX_DAYS) throw bad('from', 'too_long', `At most ${AUDIT_MAX_DAYS} days.`);
  return { from, to };
}

/** The conditions of a search of `audit.entries` for this reader (reach, period and filters). */
export function entryConditions(reach: AuditReach, filters: AuditFilters, period: Period): Prisma.Sql {
  const parts: Prisma.Sql[] = [
    Prisma.sql`occurred_at >= ${berlinDayStart(period.from)} AND occurred_at < ${berlinDayStart(nextDay(period.to))}`,
  ];
  const unit = filters.unit?.trim() || null;
  if (!reach.central) parts.push(Prisma.sql`unit_id = ANY(${reach.units}::uuid[])`);
  if (unit === 'group') {
    if (!reach.central)
      throw new AppError('VALIDATION_ERROR', 400, 'Not a hotel of yours.', [{ field: 'unit', code: 'invalid', message: 'Invalid' }]);
    parts.push(Prisma.sql`unit_id IS NULL`);
  } else if (unit) {
    if (!isUuid(unit) || (!reach.central && !reach.units.includes(unit))) {
      throw new AppError('VALIDATION_ERROR', 400, 'Not a hotel of yours.', [{ field: 'unit', code: 'invalid', message: 'Invalid' }]);
    }
    parts.push(Prisma.sql`unit_id = ${unit}::uuid`);
  }
  const module = filters.module?.trim() || null;
  if (module) {
    if (!(MODULE_KEYS as readonly string[]).includes(module) && module !== 'auth') {
      throw new AppError('VALIDATION_ERROR', 400, 'Unknown module.', [{ field: 'module', code: 'invalid', message: 'Invalid' }]);
    }
    parts.push(Prisma.sql`module = ${module}`);
  }
  const action = filters.action?.trim() || null;
  if (action) {
    if (!(AUDIT_ACTIONS as readonly string[]).includes(action)) {
      throw new AppError('VALIDATION_ERROR', 400, 'Unknown kind of change.', [{ field: 'action', code: 'invalid', message: 'Invalid' }]);
    }
    parts.push(Prisma.sql`action = ${action}::audit_action`);
  }
  const actor = filters.actor?.trim() || null;
  if (actor === 'system') parts.push(Prisma.sql`actor_type = 'SYSTEM'`);
  else if (actor?.startsWith('interface:')) parts.push(Prisma.sql`actor_type = 'INTERFACE' AND interface_key = ${actor.slice(10)}`);
  else if (actor) {
    if (!isUuid(actor))
      throw new AppError('VALIDATION_ERROR', 400, 'Unknown person.', [{ field: 'actor', code: 'invalid', message: 'Invalid' }]);
    parts.push(Prisma.sql`actor_user_id = ${actor}::uuid`);
  }
  const q = filters.q?.trim().slice(0, 100) || null;
  if (q) {
    // Field names only, never values: a search must not find a protected value the reader may not see.
    const like = `%${likeText(q)}%`;
    // F-17: the reason of an entry with a protected value is not searched (it is hidden with the value).
    parts.push(Prisma.sql`(process_number ILIKE ${like} OR actor_label ILIKE ${like}
      OR (reason ILIKE ${like} AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(changes) AS change WHERE change->>'sensitivity' IS NOT NULL))
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(changes) AS change WHERE change->>'field' ILIKE ${like}))`);
  }
  return Prisma.join(parts, ' AND ');
}

export interface AuditRow extends EntryView {
  /** The record the entry belongs to (whose History panel shows it). */
  record: { type: string; id: string; label: string | null };
}

export interface AuditPage {
  entries: AuditRow[];
  /** Up to `AUDIT_COUNT_CAP`; `more` when there are more. */
  total: number;
  more: boolean;
  nextCursor: string | null;
  period: Period;
  reach: { central: boolean; units: string[] };
}

const rowOf = (entry: EntryView): AuditRow => ({
  ...entry,
  record: { type: entry.rootType, id: entry.rootId, label: entry.names[entry.rootId] ?? null },
});

/** Reads one page of entries (for the screen and for the export). */
export async function readEntries(
  tx: Tx,
  ctx: AuthContext,
  where: Prisma.Sql,
  options: { cursor?: string | null; limit: number; log?: boolean },
): Promise<{ rows: AuditRow[]; next: string | null }> {
  const after = options.cursor ? decodeCursor(options.cursor) : null;
  const raw = await tx.$queryRaw<RawEntry[]>`
    SELECT ${Prisma.raw(ENTRY_COLUMNS)} FROM audit.entries
     WHERE ${where} ${after ? Prisma.sql`AND (occurred_at, id) < (${after.at}, ${after.id}::uuid)` : Prisma.empty}
     ORDER BY occurred_at DESC, id DESC
     LIMIT ${options.limit + 1}`;
  const page = raw.slice(0, options.limit);
  const last = page.at(-1);
  const entries = await presentEntries(tx, ctx, page, { log: options.log });
  return { rows: entries.map(rowOf), next: raw.length > options.limit && last ? encodeCursor(last.occurredAt, last.id) : null };
}

/**
 * Review 06, F-05: the search's conditions without the entries about personnel documents (and their files)
 * the reader may not open, so the page, its count and an export agree with what is shown.
 */
export async function withoutUnopened(tx: Tx, ctx: AuthContext, where: Prisma.Sql): Promise<Prisma.Sql> {
  const { personnelRecordsHiddenFrom } = await import('../../modules/hr/personnel.service');
  const hidden = await personnelRecordsHiddenFrom(tx, ctx);
  if (hidden.length === 0) return where;
  return Prisma.sql`${where} AND NOT (entity_id = ANY(${hidden}::uuid[]) OR root_entity_id = ANY(${hidden}::uuid[]))`;
}

/** AU-1, AU-2: one page of the audit search. */
export async function searchAudit(ctx: AuthContext, filters: AuditFilters, cursor?: string | null): Promise<AuditPage> {
  const reach = reachOrDeny(ctx);
  const period = periodOf(filters, ctx.now);
  const where = entryConditions(reach, filters, period);
  return withScope(scopeOf(ctx), async (tx) => {
    const shown = await withoutUnopened(tx, ctx, where);
    const { rows, next } = await readEntries(tx, ctx, shown, { cursor, limit: AUDIT_PAGE });
    const [count] = await tx.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM (SELECT 1 FROM audit.entries WHERE ${shown} LIMIT ${AUDIT_COUNT_CAP + 1}) AS capped`;
    const n = count?.n ?? 0;
    return {
      entries: rows,
      total: Math.min(n, AUDIT_COUNT_CAP),
      more: n > AUDIT_COUNT_CAP,
      nextCursor: next,
      period,
      reach: { central: reach.central, units: reach.units },
    };
  });
}

export interface AuditEntryDetail extends AuditRow {
  /** "Open record": the record's page, when the reader may open it. */
  openHref: string | null;
}

/** AU-3: one entry with every field; `NOT_FOUND` outside the reader's reach. */
export async function auditEntry(ctx: AuthContext, id: string): Promise<AuditEntryDetail> {
  const reach = reachOrDeny(ctx);
  if (!isUuid(id)) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
  const row = await withScope(scopeOf(ctx), async (tx) => {
    const raw = await tx.$queryRaw<RawEntry[]>`
      SELECT ${Prisma.raw(ENTRY_COLUMNS)} FROM audit.entries
       WHERE id = ${id}::uuid ${reach.central ? Prisma.empty : Prisma.sql`AND unit_id = ANY(${reach.units}::uuid[])`}
       LIMIT 1`;
    if (raw.length === 0) return null;
    const [entry] = await presentEntries(tx, ctx, raw);
    return entry ? rowOf(entry) : null;
  });
  if (!row) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
  const openHref = await recordAccess(ctx, row.rootType, row.rootId).then(
    (access) => access.href,
    () => null,
  );
  return { ...row, openHref };
}

export interface AuditActor {
  /** A person's id, `system` or `interface:<key>`. */
  value: string;
  label: string;
  kind: 'USER' | 'SYSTEM' | 'INTERFACE';
}

/** The people (and System, interfaces) who wrote entries in the period, for the filter: up to 20 by name. */
export async function auditActors(ctx: AuthContext, filters: AuditFilters): Promise<AuditActor[]> {
  const reach = reachOrDeny(ctx);
  const period = periodOf(filters, ctx.now);
  const where = entryConditions(reach, { from: filters.from, to: filters.to, unit: filters.unit }, period);
  const q = filters.q?.trim().slice(0, 100) || null;
  const like = q ? `%${likeText(q)}%` : '%';
  return withScope(scopeOf(ctx), async (tx) => {
    const rows = await tx.$queryRaw<Array<{ type: string; userId: string | null; interfaceKey: string | null; label: string }>>`
      SELECT DISTINCT ON (actor_type, actor_user_id, interface_key)
             actor_type::text AS type, actor_user_id AS "userId", interface_key AS "interfaceKey", actor_label AS label
        FROM audit.entries
       WHERE ${where} AND actor_label ILIKE ${like}
       ORDER BY actor_type, actor_user_id, interface_key, occurred_at DESC
       LIMIT 200`;
    const actors: AuditActor[] = [];
    for (const row of rows) {
      if (row.type === 'SYSTEM') actors.push({ value: 'system', label: 'System', kind: 'SYSTEM' });
      else if (row.type === 'INTERFACE' && row.interfaceKey) {
        actors.push({ value: `interface:${row.interfaceKey}`, label: row.label, kind: 'INTERFACE' });
      } else if (row.userId) actors.push({ value: row.userId, label: row.label, kind: 'USER' });
    }
    const unique = [...new Map(actors.map((actor) => [actor.value, actor])).values()];
    return unique.sort((a, b) => a.label.localeCompare(b.label, 'de')).slice(0, 20);
  });
}

// ── The access log (central only) ─────────────────────────────────────────────

export interface AccessFilters {
  from?: string | null;
  to?: string | null;
  unit?: string | null;
  /** Who looked: a person's id. */
  person?: string | null;
  kind?: string | null;
}

export interface AccessRow {
  id: string;
  at: string;
  unitId: string | null;
  person: { id: string; label: string };
  kind: SensitiveAccessType;
  fieldKey: string | null;
  permissionKey: string | null;
  /** Whose data, when known. */
  subject: string | null;
  record: { type: string; id: string; label: string | null } | null;
  viaDelegation: boolean;
  support: boolean;
  viewAs: boolean;
}

export interface AccessPage {
  rows: AccessRow[];
  total: number;
  more: boolean;
  nextCursor: string | null;
  period: Period;
}

interface RawAccess {
  id: string;
  occurredAt: Date;
  unitId: string | null;
  userId: string;
  accessType: SensitiveAccessType;
  fieldKey: string | null;
  permissionKey: string | null;
  subjectEmployeeId: string | null;
  entityType: string | null;
  entityId: string | null;
  viaDelegation: boolean;
  supportAccessGrantId: string | null;
  viewAsSessionId: string | null;
}

function centralOnly(ctx: AuthContext): void {
  if (!reachOrDeny(ctx).central) throw new AppError('PERMISSION_DENIED', 403, 'The access log is read centrally only.');
}

export function accessConditions(filters: AccessFilters, period: Period): Prisma.Sql {
  const parts: Prisma.Sql[] = [
    Prisma.sql`occurred_at >= ${berlinDayStart(period.from)} AND occurred_at < ${berlinDayStart(nextDay(period.to))}`,
  ];
  const unit = filters.unit?.trim() || null;
  if (unit === 'group') parts.push(Prisma.sql`unit_id IS NULL`);
  else if (unit) {
    if (!isUuid(unit))
      throw new AppError('VALIDATION_ERROR', 400, 'Not a hotel.', [{ field: 'unit', code: 'invalid', message: 'Invalid' }]);
    parts.push(Prisma.sql`unit_id = ${unit}::uuid`);
  }
  const person = filters.person?.trim() || null;
  if (person) {
    if (!isUuid(person))
      throw new AppError('VALIDATION_ERROR', 400, 'Unknown person.', [{ field: 'person', code: 'invalid', message: 'Invalid' }]);
    parts.push(Prisma.sql`user_id = ${person}::uuid`);
  }
  const kind = filters.kind?.trim() || null;
  if (kind) {
    if (!(ACCESS_KINDS as readonly string[]).includes(kind)) {
      throw new AppError('VALIDATION_ERROR', 400, 'Unknown kind of access.', [{ field: 'kind', code: 'invalid', message: 'Invalid' }]);
    }
    parts.push(Prisma.sql`access_type = ${kind}::sensitive_access_type`);
  }
  return Prisma.join(parts, ' AND ');
}

export async function readAccess(
  tx: Tx,
  ctx: AuthContext,
  where: Prisma.Sql,
  options: { cursor?: string | null; limit: number },
): Promise<{ rows: AccessRow[]; next: string | null }> {
  const after = options.cursor ? decodeCursor(options.cursor) : null;
  const raw = await tx.$queryRaw<RawAccess[]>`
    SELECT id, occurred_at AS "occurredAt", unit_id AS "unitId", user_id AS "userId", access_type::text AS "accessType",
           field_key AS "fieldKey", permission_key AS "permissionKey", subject_employee_id AS "subjectEmployeeId",
           entity_type AS "entityType", entity_id AS "entityId", via_delegation AS "viaDelegation",
           support_access_grant_id AS "supportAccessGrantId", view_as_session_id AS "viewAsSessionId"
      FROM audit.sensitive_access
     WHERE ${where} ${after ? Prisma.sql`AND (occurred_at, id) < (${after.at}, ${after.id}::uuid)` : Prisma.empty}
     ORDER BY occurred_at DESC, id DESC
     LIMIT ${options.limit + 1}`;
  const page = raw.slice(0, options.limit);
  const ids = new Set<string>();
  for (const row of page) {
    ids.add(row.userId);
    if (row.subjectEmployeeId) ids.add(row.subjectEmployeeId);
    if (row.entityId) ids.add(row.entityId);
  }
  const names = await nameIds(tx, [...ids], ctx.principal.locale);
  const last = page.at(-1);
  return {
    rows: page.map((row) => ({
      id: row.id,
      at: row.occurredAt.toISOString(),
      unitId: row.unitId,
      person: { id: row.userId, label: names[row.userId] ?? '' },
      kind: row.accessType,
      fieldKey: row.fieldKey,
      permissionKey: row.permissionKey,
      subject: row.subjectEmployeeId ? (names[row.subjectEmployeeId] ?? null) : null,
      record: row.entityType && row.entityId ? { type: row.entityType, id: row.entityId, label: names[row.entityId] ?? null } : null,
      viaDelegation: row.viaDelegation,
      support: row.supportAccessGrantId !== null,
      viewAs: row.viewAsSessionId !== null,
    })),
    next: raw.length > options.limit && last ? encodeCursor(last.occurredAt, last.id) : null,
  };
}

/** AU-4: the access log, central only. Reading it is not logged; exporting it is (EX-3). */
export async function searchAccessLog(ctx: AuthContext, filters: AccessFilters, cursor?: string | null): Promise<AccessPage> {
  centralOnly(ctx);
  const period = periodOf(filters, ctx.now);
  const where = accessConditions(filters, period);
  return withScope(scopeOf(ctx), async (tx) => {
    const { rows, next } = await readAccess(tx, ctx, where, { cursor, limit: AUDIT_PAGE });
    const [count] = await tx.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM (SELECT 1 FROM audit.sensitive_access WHERE ${where} LIMIT ${AUDIT_COUNT_CAP + 1}) AS capped`;
    const n = count?.n ?? 0;
    return { rows, total: Math.min(n, AUDIT_COUNT_CAP), more: n > AUDIT_COUNT_CAP, nextCursor: next, period };
  });
}
