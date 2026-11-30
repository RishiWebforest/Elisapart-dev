// GET /api/v1/system/backups: the backup runs the hosting side reported, newest first (SA-16; BK-2, BK-6).
// A run is reported with the server command `pnpm cli ops backup-run`; there is no route for that (D-9).
import { listBackupRuns } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  kind: z.enum(['DATABASE', 'FILES']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => ({ data: await listBackupRuns(ctx, query) }));
