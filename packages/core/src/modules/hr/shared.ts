// Shared pieces of the hr module: errors, locks and the record history read from the audit trail.
import type { Tx } from '../../db/scope';
import { AppError } from '../../platform/errors';

export const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
export const versionConflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
export const invalidState = (message: string) => new AppError('INVALID_STATE', 409, message);
export const validation = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);

/** Changes to one employee happen one after the other ("lock, then read"). Held until the transaction ends. */
export async function lockEmployee(tx: Tx, employeeId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM employees WHERE id = ${employeeId}::uuid FOR UPDATE`;
}

/** Changes to one hotel's departments happen one after the other. NO KEY: rows referring to the unit stay writable. */
export async function lockUnit(tx: Tx, unitId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM units WHERE id = ${unitId}::uuid FOR NO KEY UPDATE`;
}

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
 * reader gets the entries of their own hotels only.
 */
export async function recordHistory(tx: Tx, rootEntityType: string, rootEntityId: string, limit = 30): Promise<HistoryEntry[]> {
  const rows = await tx.auditEntry.findMany({
    where: { rootEntityType, rootEntityId },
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
