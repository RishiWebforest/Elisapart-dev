// PUT /api/v1/system/restore-tests/:id: a restore test recorded by hand, under the id the page made
// (SA-16; BK-4, D-10). The same id again returns it. The next test is due the set interval later.
import { recordRestoreTest } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({
  performedOn: day,
  backupRunId: z.uuid().nullable().optional(),
  backupDescription: z.string().max(200).nullable().optional(),
  result: z.enum(['PASSED', 'FAILED']),
  notes: z.string().max(2000).nullable().optional(),
});

export const PUT = route({ auth: 'session', params: newIdParams, body }, async ({ ctx, params, body }) => ({
  data: await recordRestoreTest(ctx, params.id, body),
  status: 201,
}));
