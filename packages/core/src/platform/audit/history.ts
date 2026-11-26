// The history of one record, read from the audit trail: what a record's "History" panel shows.
import type { Tx } from '../../db/scope';
import type { RecordType } from '../registry/record-types';

export interface HistoryEntry {
  id: string;
  at: string;
  actor: string;
  action: string;
  /** The kind of record the entry is about (the record itself or a part of it). */
  entity: string;
  /** Field names that changed, with old and new value where they are plain values. */
  changes: { field: string; old: unknown; new: unknown }[];
  reason: string | null;
}

/**
 * The history of one record: its audit entries, newest first. Read under row-level security, so a
 * reader gets the entries of their own hotels only. `unitIds` narrows it further, to the hotels whose
 * part of the record the reader may see (employees, E-8).
 */
export async function recordHistory(
  tx: Tx,
  rootEntityType: RecordType,
  rootEntityId: string,
  limit = 30,
  unitIds?: readonly string[],
): Promise<HistoryEntry[]> {
  const rows = await tx.auditEntry.findMany({
    where: { rootEntityType, rootEntityId, ...(unitIds ? { unitId: { in: [...unitIds] } } : {}) },
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    take: limit,
    select: { id: true, occurredAt: true, actorLabel: true, action: true, entityType: true, changes: true, reason: true },
  });
  return rows.map((row) => ({
    id: row.id,
    at: row.occurredAt.toISOString(),
    actor: row.actorLabel,
    action: row.action,
    entity: row.entityType,
    changes: (row.changes as { field: string; old: unknown; new: unknown }[]).map(({ field, old, new: next }) => ({
      field,
      old,
      new: next,
    })),
    reason: row.reason,
  }));
}
