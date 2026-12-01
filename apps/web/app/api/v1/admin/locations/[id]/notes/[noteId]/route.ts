// PUT /api/v1/admin/locations/:id/notes/:noteId (step 4, LC-5): a note on a location under the page's id.
import { addLocationNote } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

const params = z.object({ id: z.uuid(), noteId: z.uuidv7() });
const body = z.object({ body: z.string().trim().min(1).max(2000), pinned: z.boolean() });

export const PUT = route({ auth: 'session', params, body }, async ({ ctx, params, body }) => ({
  data: await addLocationNote(ctx, params.id, params.noteId, body),
}));
