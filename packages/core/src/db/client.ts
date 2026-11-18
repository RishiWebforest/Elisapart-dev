// The only Prisma client in the portal. It connects as elisapart_app, so row-level security applies
// to every query. Use it only through withScope (src/db/scope.ts); never import it from apps/*.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';

export type { Prisma } from '../generated/prisma/client';

function createClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  // Every connection runs in UTC. The pg adapter reads timestamptz values as UTC, so a database session
  // in another zone (a developer's Mac in Asia/Kolkata, say) would shift every time written by the
  // database itself (now(), defaults) by the zone's offset. Found 18 Nov 2026 when an idle session
  // did not lock; the test "database times" guards it.
  return new PrismaClient({ adapter: new PrismaPg({ connectionString, options: '-c TimeZone=UTC' }) });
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
