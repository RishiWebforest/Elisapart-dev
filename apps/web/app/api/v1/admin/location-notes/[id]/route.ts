// PATCH /api/v1/admin/location-notes/:id (step 4, LC-5): a note changed (the earlier text stays in the history) or archived.
import { updateLocationNote } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

const body = z.object({
  version,
  body: z.string().trim().min(1).max(2000).optional(),
  pinned: z.boolean().optional(),
  archive: z.literal(true).optional(),
});

export const PATCH = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: await updateLocationNote(ctx, params.id, body),
}));
