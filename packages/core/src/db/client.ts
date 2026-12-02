// The only Prisma client in the portal. It connects as elisapart_app, so row-level security applies
// to every query. Use it only through withScope (src/db/scope.ts); never import it from apps/*.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';

export type { Prisma } from '../generated/prisma/client';

/** Review 07, F-21: a whole number above 0 from the environment, else the default (an empty value is no 0). */
export function positiveOr(value: string | undefined, fallback: number): number {
  const parsed = Number(value?.trim());
  return value?.trim() && Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function createClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  // Every connection runs in UTC. The pg adapter reads timestamptz values as UTC, so a database session
  // in another zone (a developer's Mac in Asia/Kolkata, say) would shift every time written by the
  // database itself (now(), defaults) by the zone's offset. Found 18 Nov 2026 when an idle session
  // did not lock; the test "database times" guards it.
  // Review 06, F-20: the pool and the wait for a free connection are set, not left to the defaults (10, 2 s),
  // which a loaded machine met ("unable to start a transaction in the given time"). Technical, per process.
  const max = positiveOr(process.env.DATABASE_POOL_MAX, 10);
  const maxWait = positiveOr(process.env.DATABASE_TX_WAIT_MS, 10_000);
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString, options: '-c TimeZone=UTC', max }),
    transactionOptions: { maxWait },
  });
}

const globalForPrisma = globalThis as unknown as { elisapartPrisma?: PrismaClient };

/** One client per process (Next.js dev reloads modules; the global keeps it from opening new pools). */
export function db(): PrismaClient {
  globalForPrisma.elisapartPrisma ??= createClient();
  return globalForPrisma.elisapartPrisma;
}

export async function disconnectDb(): Promise<void> {
  await globalForPrisma.elisapartPrisma?.$disconnect();
  globalForPrisma.elisapartPrisma = undefined;
}
