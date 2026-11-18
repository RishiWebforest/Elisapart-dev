// Keeps monthly partitions of the three logs ahead of time (docs/plans/foundation.md B8). The
// database function runs with the owner's rights; the app role only asks for it.
import { systemScope, withScope } from '../../db/scope';

const LOG_TABLES = ['entries', 'sensitive_access', 'security_events'] as const;

export async function ensureAuditPartitions(monthsAhead = 3): Promise<Record<string, number>> {
  return withScope(systemScope('audit partition maintenance'), async (tx) => {
    const created: Record<string, number> = {};
    for (const table of LOG_TABLES) {
      const rows = await tx.$queryRaw<{ n: number }[]>`SELECT audit.ensure_partitions(${table}, ${monthsAhead}::int) AS n`;
      created[table] = rows[0]?.n ?? 0;
    }
    return created;
  });
}
