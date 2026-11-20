// Refusals by the database that the caller can foresee: two requests at the same moment both pass a
// "does it exist yet?" check, and the unique index lets only one through. Services turn them into
// the answer the check would have given (review 01, F-11 and F-13).

interface DatabaseError {
  code?: string;
  meta?: { target?: unknown; constraint?: unknown; driverAdapterError?: { cause?: { kind?: string; constraint?: unknown } } };
  cause?: unknown;
}

const asError = (error: unknown): DatabaseError => (typeof error === 'object' && error !== null ? (error as DatabaseError) : {});

/** A unique index refused the row (Prisma P2002, PostgreSQL 23505). */
export function isUniqueViolation(error: unknown): boolean {
  const e = asError(error);
  return e.code === 'P2002' || e.code === '23505' || asError(e.cause).code === '23505';
}

/** What the refusal names (index, constraint or fields), for telling two unique rules of one table apart. */
export function violatedConstraint(error: unknown): string {
  const meta = asError(error).meta;
  return JSON.stringify([meta?.target, meta?.constraint, meta?.driverAdapterError?.cause?.constraint]);
}

/**
 * A rule in the database refused the change with this name (`RAISE EXCEPTION '<RULE>'`). The services
 * check the same rule first; the database is what holds when two requests arrive at the same moment.
 */
export function raisedByDatabase(error: unknown, rule: string): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current);
    const message = (current as { message?: unknown }).message;
    if (typeof message === 'string' && message.includes(rule)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
