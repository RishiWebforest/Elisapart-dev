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
  // Review 07, F-16: NO KEY, as `lockUnit`: changes to one employee still wait for each other, but a row that
  // refers to the employee (an account's `employee_id`, checked again by the database when that account row
  // was already changed in the same transaction) stays writable. With a full lock, deactivating a head and
  // switching off the head's department met in a deadlock.
  await tx.$queryRaw`SELECT 1 AS locked FROM employees WHERE id = ${employeeId}::uuid FOR NO KEY UPDATE`;
}

/** Changes to one hotel's departments happen one after the other. NO KEY: rows referring to the unit stay writable. */
export async function lockUnit(tx: Tx, unitId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM units WHERE id = ${unitId}::uuid FOR NO KEY UPDATE`;
}

// The history of a record is read from the audit trail by the platform; kept here for the module's callers.

/**
 * Review 06, F-20: "in n hotels" for a page of the list at once: the same approved read across hotels as
 * `assignmentSpan` (decision 17), one query for all rows, a count per person and nothing else.
 */
export async function hotelsNowOf(tx: Tx, employeeIds: readonly string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (employeeIds.length === 0) return counts;
  const [before] = await tx.$queryRaw<{ scope: string; unit_ids: string; group_level: string }[]>`
    SELECT current_setting('app.scope') AS scope, current_setting('app.unit_ids') AS unit_ids, current_setting('app.group_level') AS group_level`;
  if (!before) throw new Error('the transaction has no scope');
  await tx.$executeRaw`SELECT set_config('app.scope', 'system', true)`;
  const rows = await tx.$queryRaw<{ employee_id: string; hotels_now: number }[]>`
    SELECT employee_id, count(DISTINCT unit_id)::int AS hotels_now
      FROM employee_units
     WHERE employee_id = ANY(${[...employeeIds]}::uuid[])
       AND effective_from <= (now() AT TIME ZONE 'Europe/Berlin')::date
       AND (effective_to IS NULL OR effective_to > (now() AT TIME ZONE 'Europe/Berlin')::date)
     GROUP BY employee_id`;
  await tx.$executeRaw`SELECT set_config('app.scope', ${before.scope}, true), set_config('app.unit_ids', ${before.unit_ids}, true), set_config('app.group_level', ${before.group_level}, true)`;
  for (const row of rows) counts.set(row.employee_id, row.hotels_now);
  return counts;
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
export async function assignmentSpan(
  tx: Tx,
  employeeId: string,
): Promise<{ count: number; earliest: Date | null; latest: Date | null; hotelsNow: number }> {
  const [before] = await tx.$queryRaw<{ scope: string; unit_ids: string; group_level: string }[]>`
    SELECT current_setting('app.scope') AS scope, current_setting('app.unit_ids') AS unit_ids, current_setting('app.group_level') AS group_level`;
  if (!before) throw new Error('the transaction has no scope');
  await tx.$executeRaw`SELECT set_config('app.scope', 'system', true)`;
  // Review 05, F-16: also the latest start of an assignment that is not empty, for the exit date.
  // Review 05 fixes, decision 17 (E-19): also how many hotels the person works in today, for "in n hotels".
  const [found] = await tx.$queryRaw<{ count: number; earliest: Date | null; latest: Date | null; hotels_now: number }[]>`
    SELECT count(*)::int AS count, min(effective_from) AS earliest,
           max(effective_from) FILTER (WHERE effective_to IS NULL OR effective_to > effective_from) AS latest,
           count(DISTINCT unit_id) FILTER (WHERE effective_from <= (now() AT TIME ZONE 'Europe/Berlin')::date AND (effective_to IS NULL OR effective_to > (now() AT TIME ZONE 'Europe/Berlin')::date))::int AS hotels_now
      FROM employee_units WHERE employee_id = ${employeeId}::uuid`;
  await tx.$executeRaw`SELECT set_config('app.scope', ${before.scope}, true), set_config('app.unit_ids', ${before.unit_ids}, true), set_config('app.group_level', ${before.group_level}, true)`;
  return { count: found?.count ?? 0, earliest: found?.earliest ?? null, latest: found?.latest ?? null, hotelsNow: found?.hotels_now ?? 0 };
}

/**
 * Runs `fn` with the transaction switched to system scope, and switches it back: the scope switch of `assignmentSpan`,
 * approved for one person's rows when they leave (review 08 fix plan, decision 3 and decision 6 of the review: the
 * leaver's shifts, and what "deactivate now" reads and ends of that person in every hotel). Never for anything else
 * without asking (`AGENT.md` §9).
 */
export async function acrossHotels<T>(tx: Tx, fn: () => Promise<T>): Promise<T> {
  const [before] = await tx.$queryRaw<{ scope: string; unit_ids: string; group_level: string }[]>`
    SELECT current_setting('app.scope') AS scope, current_setting('app.unit_ids') AS unit_ids, current_setting('app.group_level') AS group_level`;
  if (!before) throw new Error('the transaction has no scope');
  await tx.$executeRaw`SELECT set_config('app.scope', 'system', true)`;
  const result = await fn();
  await tx.$executeRaw`SELECT set_config('app.scope', ${before.scope}, true), set_config('app.unit_ids', ${before.unit_ids}, true), set_config('app.group_level', ${before.group_level}, true)`;
  return result;
}
