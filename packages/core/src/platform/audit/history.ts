// The history of one record (slice 2d, COM-16; rules HI-1 to HI-4; PLAT-66 to PLAT-68): its audit
// entries, the record's own and those of its parts, newest first, 30 at a time with "load more".
// Whoever may open the record sees it (decision D-6): the record's access answer (RA-1) decides, then
// the entries are cut to the hotels the record's answer names (rule X-18: the hotels where the reader
// holds the right, never every hotel they hold some role in). Row-level security stays underneath and
// leaves out, for a reader without group-level rights, the entries without a hotel.
import { Prisma } from '../../generated/prisma/client';
import { withScope, type Tx } from '../../db/scope';
import { decodeCursor, encodeCursor } from '../lists';
import { recordAccess } from '../registry/access';
import type { RecordType } from '../registry/record-types';
import { scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { ENTRY_COLUMNS, presentEntries, type EntryView, type RawEntry } from './entries';

export type { EntryView as HistoryEntry } from './entries';

export const HISTORY_PAGE = 30;

export interface HistoryPage {
  entries: EntryView[];
  /** The fields that occur in this record's history, for the filter. */
  fields: string[];
  /** How many entries there are (with the filter). */
  total: number;
  nextCursor: string | null;
}

const FIELD = /^[A-Za-z][A-Za-z0-9.]{0,63}$/;

/** Which hotels' entries a reader gets (X-18), and whether entries without a hotel are left to the database scope. */
export interface HistoryReach {
  units: readonly string[] | 'all';
  /** E-8: only entries of the hotels named, also none without a hotel. */
  strict?: boolean;
}

function whereOf(type: RecordType, id: string, reach: HistoryReach, field: string | null): Prisma.Sql {
  // An entry without a hotel is read at group level only: the database scope decides that, as before.
  const cut =
    reach.units === 'all'
      ? Prisma.empty
      : reach.strict
        ? Prisma.sql`AND unit_id = ANY(${[...reach.units]}::uuid[])`
        : Prisma.sql`AND (unit_id IS NULL OR unit_id = ANY(${[...reach.units]}::uuid[]))`;
  return Prisma.sql`root_entity_type = ${type} AND root_entity_id = ${id}::uuid
    ${cut}
    ${field ? Prisma.sql`AND changes @> ${JSON.stringify([{ field }])}::jsonb` : Prisma.empty}`;
}

/** One page of the history (inside a transaction whose scope is the reader's). */
export async function historyIn(
  tx: Tx,
  ctx: AuthContext,
  target: { type: RecordType; id: string; reach: HistoryReach },
  query: { cursor?: string | null; field?: string | null; limit?: number } = {},
): Promise<HistoryPage> {
  const field = query.field?.trim() || null;
  const limit = query.limit ?? HISTORY_PAGE;
  const where = whereOf(target.type, target.id, target.reach, field && FIELD.test(field) ? field : null);
  const after = query.cursor ? decodeCursor(query.cursor) : null;
  const rows = await tx.$queryRaw<RawEntry[]>`
    SELECT ${Prisma.raw(ENTRY_COLUMNS)} FROM audit.entries
     WHERE ${where} ${after ? Prisma.sql`AND (occurred_at, id) < (${after.at}, ${after.id}::uuid)` : Prisma.empty}
     ORDER BY occurred_at DESC, id DESC
     LIMIT ${limit + 1}`;
  const [count] = await tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM audit.entries WHERE ${where}`;
  const fields = await tx.$queryRaw<Array<{ field: string }>>`
    SELECT DISTINCT change->>'field' AS field
      FROM audit.entries, jsonb_array_elements(changes) AS change
     WHERE ${whereOf(target.type, target.id, target.reach, null)}
     ORDER BY 1`;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    entries: await presentEntries(tx, ctx, page),
    fields: fields.map((row) => row.field).filter((name) => typeof name === 'string'),
    total: count?.n ?? 0,
    nextCursor: rows.length > limit && last ? encodeCursor(last.occurredAt, last.id) : null,
  };
}

/** HI-1: the History panel of a record, for a reader who may open it; `NOT_FOUND` otherwise. */
export async function recordHistoryPage(
  ctx: AuthContext,
  type: string,
  id: string,
  query: { cursor?: string | null; field?: string | null } = {},
): Promise<HistoryPage> {
  const access = await recordAccess(ctx, type, id);
  return withScope(scopeOf(ctx), (tx) =>
    historyIn(tx, ctx, { type: access.type, id, reach: { units: access.historyUnits, strict: access.historyStrict } }, query),
  );
}
