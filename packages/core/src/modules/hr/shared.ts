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
 * reader gets the entries of their own hotels only. `unitIds` narrows it further, to the hotels whose
 * part of the record the reader may see (employees, E-8).
 */
export async function recordHistory(
  tx: Tx,
  rootEntityType: string,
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

/**
 * E-9: how many assignments one employee has in all hotels, and the earliest start among them. The one
 * read of this module that looks past the reader's hotels: a home hotel that corrects the entry date
 * does not see the other hotels' rows, and the rule must hold for them too. It runs inside the
 * caller's transaction (the employee is locked there, so no assignment can be added meanwhile) by
 * switching that transaction to system scope for this single query and back. It returns a count and a
 * date and no row; never hand anything else out of it. If the query throws, the transaction is over
 * and nothing is left open.
 */
export async function assignmentSpan(tx: Tx, employeeId: string): Promise<{ count: number; earliest: Date | null }> {
  const [before] = await tx.$queryRaw<{ scope: string; unit_ids: string; group_level: string }[]>`
    SELECT current_setting('app.scope') AS scope, current_setting('app.unit_ids') AS unit_ids, current_setting('app.group_level') AS group_level`;
  if (!before) throw new Error('the transaction has no scope');
  await tx.$executeRaw`SELECT set_config('app.scope', 'system', true)`;
  const [found] = await tx.$queryRaw<{ count: number; earliest: Date | null }[]>`
    SELECT count(*)::int AS count, min(effective_from) AS earliest FROM employee_units WHERE employee_id = ${employeeId}::uuid`;
  await tx.$executeRaw`SELECT set_config('app.scope', ${before.scope}, true), set_config('app.unit_ids', ${before.unit_ids}, true), set_config('app.group_level', ${before.group_level}, true)`;
  return { count: found?.count ?? 0, earliest: found?.earliest ?? null };
}
