// Search (slice 2f; COM-06; PLAT-37, PLAT-25; rules SE-1 to SE-10, decisions D-1 to D-4). One query over
// `search_documents`: German stems and plain words without accents, as prefixes, plus the process
// number. Two checks (SE-3, D-3): the query narrows to the reader's hotels, the kinds whose right they
// hold and, where they see only their own records, the records that are theirs; then every candidate is
// checked by its record's own rule (the same conditions the record's list and detail use) before it is
// counted or shown. Counts are of checked hits, up to 200.
import { Prisma } from '../../generated/prisma/client';
import { withScope, type Tx } from '../../db/scope';
import { isCalendarDay } from '../dates';
import { AppError } from '../errors';
import { isUuid } from '../lists';
import { authorize, can, scopeFilter } from '../rights/engine/authorize';
import { scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { visibleUsersWhere } from '../rights/visibility';
import { SEARCH_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';
import { SEARCH_KINDS, type SearchKind } from './mappers';

export const SEARCH_STATES = ['all', 'active', 'archive'] as const;
export type SearchState = (typeof SEARCH_STATES)[number];

export interface SearchQuery {
  q: string;
  /** A hotel: records that concern it. */
  unit?: string | null;
  kind?: SearchKind | null;
  /** Berlin days, both included. */
  from?: string | null;
  to?: string | null;
  state?: SearchState | null;
  /** How many checked hits were shown already. */
  cursor?: string | null;
}

export interface SearchHit {
  type: string;
  id: string;
  kind: SearchKind;
  title: string;
  number: string | null;
  subtitle: string | null;
  unit: string | null;
  statusKey: string | null;
  archivedAt: string | null;
  href: string | null;
  /** A file: the sentence around the match and its page (SE-7). */
  snippet: string | null;
  page: number | null;
}

export interface SearchResult {
  q: string;
  items: SearchHit[];
  nextCursor: string | null;
  counts: Partial<Record<SearchKind, number>>;
  total: number;
  /** More than the 200 hits counted: narrow the search. */
  capped: boolean;
  /** Only archived hits (COM-06 "archived-only"). */
  archivedOnly: boolean;
  tookMs: number;
}

const PAGE = 20;
const COUNT_CAP = 200;
const BATCH = 100;
const SCAN_LIMIT = 1000;
const RIGHTS = ['tasks.view', 'admin.settings_view', 'hr.employee_view', 'admin.users_view', 'time.correction_decide'] as const;

const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const unavailable = () => new AppError('SEARCH_UNAVAILABLE', 503, 'Search is temporarily unavailable.');

/** The words of a query, as letters and digits only (SE-1). */
export function queryWords(q: string): string[] {
  return (q.normalize('NFC').match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 8);
}

/** Lower case, without accents: how a snippet finds the word. */
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Where the reader may hold a right: all records, only their own, or group-wide. */
function reachOf(ctx: AuthContext, right: string) {
  const all: string[] = [];
  const own: string[] = [];
  for (const [unitId, keys] of ctx.grants.units) {
    const info = keys.get(right);
    if (!info || info.missing.length > 0 || info.scopes.length === 0) continue;
    if (info.scopes.some((scope) => scope !== 'OWN')) all.push(unitId);
    else own.push(unitId);
  }
  const groupInfo = ctx.grants.group.get(right);
  const group = groupInfo !== undefined && groupInfo.missing.length === 0 && groupInfo.scopes.length > 0;
  return { all, own, group };
}

/** SE-3, the first check: the rows of the kinds and hotels the reader may see at all. */
function narrowing(ctx: AuthContext): Prisma.Sql {
  const me = ctx.principal.userId;
  const parts: Prisma.Sql[] = [];
  for (const right of RIGHTS) {
    const reach = reachOf(ctx, right);
    if (reach.group) {
      parts.push(Prisma.sql`d.view_right = ${right}`);
      continue;
    }
    if (reach.all.length > 0) parts.push(Prisma.sql`(d.view_right = ${right} AND d.units && ${reach.all}::uuid[])`);
    if (reach.own.length > 0)
      parts.push(Prisma.sql`(d.view_right = ${right} AND d.units && ${reach.own}::uuid[] AND d.own_user_ids @> ARRAY[${me}]::uuid[])`);
  }
  return parts.length > 0 ? Prisma.join(parts, ' OR ', '(', ')') : Prisma.sql`false`;
}

function textMatch(q: string, words: string[]): { match: Prisma.Sql; rank: Prisma.Sql } {
  const queries = words.map(
    (word) => Prisma.sql`(to_tsquery('app.de_unaccent', ${`${word}:*`}) || to_tsquery('app.simple_unaccent', ${`${word}:*`}))`,
  );
  const tsquery = queries.length > 0 ? Prisma.join(queries, ' && ') : Prisma.sql`''::tsquery`;
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return {
    match: Prisma.sql`(d.tsv @@ (${tsquery}) OR d.process_number ILIKE ${like})`,
    rank: Prisma.sql`(ts_rank_cd(d.tsv, ${tsquery}) + CASE WHEN d.process_number ILIKE ${like} THEN 1 ELSE 0 END)`,
  };
}

interface Candidate {
  entity_type: string;
  entity_id: string;
  kind: SearchKind;
  title: string;
  process_number: string | null;
  subtitle: string | null;
  status_key: string | null;
  archived_at: Date | null;
  unit: string | null;
}

/**
 * SE-11 (review 04, F-24): what an employee hit says under the name: the function and department of an
 * assignment the reader sees (the home hotel's first, then the newest), in a hotel where they may view
 * employees. Another hotel's function is never shown.
 */
async function employeeSubtitles(tx: Tx, ctx: AuthContext, ids: string[]): Promise<Map<string, string>> {
  const shown = new Map<string, string>();
  if (ids.length === 0) return shown;
  const { visibleAssignments } = await import('../../modules/hr/employees.service');
  const { visible } = await visibleAssignments(tx, ctx);
  const rows = await tx.employeeUnit.findMany({
    where: { AND: [{ employeeId: { in: ids } }, visible] },
    orderBy: [{ isHome: 'desc' }, { effectiveFrom: 'desc' }, { id: 'asc' }],
    select: {
      employeeId: true,
      functionValue: { select: { label: true } },
      unitDepartment: { select: { department: { select: { name: true } } } },
    },
  });
  for (const row of rows)
    if (!shown.has(row.employeeId))
      shown.set(row.employeeId, [row.functionValue.label, row.unitDepartment.department.name].filter(Boolean).join(' · '));
  return shown;
}

/** SE-3, the second check: which of these records the reader may open, by each record's own rule. */
async function openable(tx: Tx, ctx: AuthContext, kind: SearchKind, ids: string[]): Promise<Map<string, string | null>> {
  const open = new Map<string, string | null>();
  if (ids.length === 0) return open;
  switch (kind) {
    case 'task': {
      const { TASK_RULE } = await import('../../modules/tasks/tasks.service');
      const visible = await scopeFilter(tx, ctx, 'tasks.view', TASK_RULE);
      for (const row of await tx.task.findMany({ where: { AND: [{ id: { in: ids } }, visible] }, select: { id: true } }))
        open.set(row.id, `/tasks/${row.id}`);
      return open;
    }
    case 'employee': {
      if (!(await can(tx, ctx, 'hr.employee_view', { unitId: 'ANY', access: 'read' }))) return open;
      const { visibleAssignments } = await import('../../modules/hr/employees.service');
      const { visible } = await visibleAssignments(tx, ctx);
      for (const row of await tx.employee.findMany({ where: { id: { in: ids }, assignments: { some: visible } }, select: { id: true } }))
        open.set(row.id, `/admin/employees/${row.id}`);
      return open;
    }
    case 'account': {
      if (!(await can(tx, ctx, 'admin.users_view', { unitId: 'ANY', access: 'read' }))) return open;
      const where = {
        AND: [{ id: { in: ids } }, { kind: { not: 'SYSTEM' as const } }, visibleUsersWhere(ctx, 'admin.users_view', ctx.now)],
      };
      for (const row of await tx.user.findMany({ where, select: { id: true } })) open.set(row.id, `/settings/users/${row.id}/rights`);
      return open;
    }
    case 'hotel': {
      for (const id of ids)
        if (await can(tx, ctx, 'admin.settings_view', { unitId: id, access: 'read' })) open.set(id, `/settings/hotels/${id}`);
      return open;
    }
    case 'time-correction': {
      // As the correction's page (ADM-10): who may decide it, with the record's department; never one's own (T-20).
      const { CORRECTION_RULE } = await import('../../modules/time/queues.service');
      const visible = await scopeFilter(tx, ctx, 'time.correction_decide', CORRECTION_RULE);
      const me = ctx.principal.employeeId;
      const where = { AND: [{ id: { in: ids } }, visible, ...(me ? [{ employeeId: { not: me } }] : [])] };
      for (const row of await tx.correctionRequest.findMany({ where, select: { id: true } }))
        open.set(row.id, `/time/corrections/${row.id}`);
      return open;
    }
    case 'file': {
      // A file is seen through the records it is on (FL-1); the first one the reader may open is where it opens.
      const { visibleLinks } = await import('../files/files.service');
      for (const id of ids) {
        const seen = await visibleLinks(tx, ctx, id);
        const first = seen[0];
        if (first) open.set(id, first.record.href);
      }
      return open;
    }
  }
}

/** SE-7: the sentence around the first match and its page (one line of the stored text per page). */
async function snippetOf(tx: Tx, fileId: string, words: string[]): Promise<{ snippet: string; page: number } | null> {
  const file = await tx.file.findUnique({ where: { id: fileId }, select: { currentVersionId: true } });
  if (!file?.currentVersionId) return null;
  const text = await tx.fileText.findUnique({ where: { fileVersionId: file.currentVersionId }, select: { content: true } });
  if (!text) return null;
  const stems = words.map((word) => fold(word)).map((word) => word.slice(0, Math.max(4, word.length - 2)));
  // The page with the most words of the query; the first such page.
  let best: { index: number; at: number; found: number } | null = null;
  for (const [index, line] of text.content.split('\n').entries()) {
    const folded = fold(line);
    // A word matches where a word of the page starts with it (as the search does).
    const places = stems
      .map((stem) => new RegExp(`(^|[^\\p{L}\\p{N}])${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').exec(folded))
      .filter((found): found is RegExpExecArray => found !== null)
      .map((found) => found.index + (found[1] ?? '').length);
    if (places.length > 0 && (!best || places.length > best.found)) best = { index, at: Math.min(...places), found: places.length };
  }
  if (!best) return null;
  const line = text.content.split('\n')[best.index] ?? '';
  const start = Math.max(0, best.at - 90);
  const end = Math.min(line.length, best.at + 110);
  return { snippet: `${start > 0 ? '… ' : ''}${line.slice(start, end).trim()}${end < line.length ? ' …' : ''}`, page: best.index + 1 };
}

const withFile = (href: string | null, fileId: string, page: number | null) =>
  href ? `${href}${href.includes('?') ? '&' : '?'}file=${fileId}${page ? `&page=${page}` : ''}` : null;

/** COM-06 (SE-1 to SE-10). */
export async function search(ctx: AuthContext, query: SearchQuery): Promise<SearchResult> {
  const started = Date.now();
  const q = query.q.trim().slice(0, 200);
  const words = queryWords(q);
  if (query.unit && !isUuid(query.unit)) throw invalid('unit', 'invalid', 'Not a hotel.');
  if (query.kind && !SEARCH_KINDS.includes(query.kind)) throw invalid('kind', 'invalid', 'Unknown kind.');
  for (const [field, value] of [
    ['from', query.from],
    ['to', query.to],
  ] as const)
    if (value && !isCalendarDay(value)) throw invalid(field, 'invalid', 'A day.');
  const skip = Math.min(Math.max(Number.parseInt(query.cursor ?? '0', 10) || 0, 0), COUNT_CAP);
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, 'platform.search', { unitId: 'ANY', access: 'read' });
    const min = await getSetting(tx, SEARCH_SETTINGS.minQueryLength, { at: ctx.now });
    if (q.length < min || (words.length === 0 && q.length < 3)) throw invalid('q', 'too_short', `At least ${min} characters.`);
    const { match, rank } = textMatch(q, words);
    const filters: Prisma.Sql[] = [narrowing(ctx), match];
    if (query.unit) filters.push(Prisma.sql`d.units @> ARRAY[${query.unit}]::uuid[]`);
    if (query.kind) filters.push(Prisma.sql`d.kind = ${query.kind}`);
    if (query.from) filters.push(Prisma.sql`d.occurred_on >= ${query.from}::date`);
    if (query.to) filters.push(Prisma.sql`d.occurred_on <= ${query.to}::date`);
    if (query.state === 'active') filters.push(Prisma.sql`d.archived_at IS NULL`);
    if (query.state === 'archive') filters.push(Prisma.sql`d.archived_at IS NOT NULL`);
    const where = Prisma.join(filters, ' AND ');

    const visible: Array<Candidate & { href: string | null }> = [];
    let scanned = 0;
    let exhausted = false;
    try {
      while (visible.length < COUNT_CAP && scanned < SCAN_LIMIT) {
        const batch = await tx.$queryRaw<Candidate[]>`
          SELECT d.entity_type, d.entity_id::text AS entity_id, d.kind, d.title, d.process_number, d.subtitle, d.status_key,
                 d.archived_at, u.short_name AS unit
          FROM search_documents d LEFT JOIN units u ON u.id = d.unit_id
          WHERE ${where}
          ORDER BY ${rank} DESC, (d.archived_at IS NOT NULL), d.indexed_at DESC, d.id
          LIMIT ${BATCH} OFFSET ${scanned}`;
        scanned += batch.length;
        for (const kind of SEARCH_KINDS) {
          const rows = batch.filter((row) => row.kind === kind);
          const open = await openable(
            tx,
            ctx,
            kind,
            rows.map((row) => row.entity_id),
          );
          for (const row of rows) if (open.has(row.entity_id)) Object.assign(row, { href: open.get(row.entity_id) ?? null });
        }
        for (const row of batch) if ('href' in row && visible.length < COUNT_CAP) visible.push(row as Candidate & { href: string | null });
        if (batch.length < BATCH) {
          exhausted = true;
          break;
        }
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw unavailable();
    }
    const page = visible.slice(skip, skip + PAGE);
    const functions = await employeeSubtitles(
      tx,
      ctx,
      page.filter((row) => row.kind === 'employee').map((row) => row.entity_id),
    );
    const items: SearchHit[] = [];
    for (const row of page) {
      const found = row.kind === 'file' ? await snippetOf(tx, row.entity_id, words) : null;
      items.push({
        type: row.entity_type,
        id: row.entity_id,
        kind: row.kind,
        title: row.title,
        number: row.process_number,
        subtitle: row.kind === 'employee' ? (functions.get(row.entity_id) ?? null) : row.subtitle,
        unit: row.unit,
        statusKey: row.status_key,
        archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
        href: row.kind === 'file' ? withFile(row.href, row.entity_id, found?.page ?? null) : row.href,
        snippet: found?.snippet ?? null,
        page: found?.page ?? null,
      });
    }
    const counts: Partial<Record<SearchKind, number>> = {};
    for (const row of visible) counts[row.kind] = (counts[row.kind] ?? 0) + 1;
    return {
      q,
      items,
      nextCursor: skip + PAGE < visible.length ? String(skip + PAGE) : null,
      counts,
      total: visible.length,
      capped: !exhausted && visible.length >= COUNT_CAP,
      archivedOnly: visible.length > 0 && visible.every((row) => row.archived_at !== null),
      tookMs: Date.now() - started,
    };
  });
}
