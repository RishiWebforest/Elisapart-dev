// GET /api/v1/files/:id/versions/:no/thumbnail: the small picture of a version (slice 2c, PV-1). Whoever
// may see the file may see it; the right to download is not needed (FL-4 is about the original).
import { openPicture } from '@elisapart/core';
import { z } from 'zod';
import { pictureResponse } from '@/lib/picture-response';
import { route } from '@/server/route';

const params = z.object({ id: z.uuid(), no: z.coerce.number().int().min(1).max(100_000) });

export const GET = route({ auth: 'session', params }, async ({ ctx, params }) =>
  pictureResponse(await openPicture(ctx, params.id, params.no, 'thumbnail')),
);
