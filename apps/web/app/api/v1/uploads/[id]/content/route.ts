// PUT /api/v1/uploads/:id/content: step 2 of an upload (slice 2c, UP-2): the bytes of the file, as they
// are (no form encoding). They must be what step 1 announced. Answers the file (201); the same again
// returns it.
import { uploadContent } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { readBytes, route } from '@/server/route';

/** The transport's ceiling: the largest value the size setting allows. The setting itself is checked in step 1. */
const CEILING = 104_857_600;

export const PUT = route({ auth: 'session', params: idParams, maxBodyBytes: CEILING }, async ({ ctx, params, request }) => ({
  data: await uploadContent(ctx, params.id, await readBytes(request, CEILING)),
  status: 201,
}));
