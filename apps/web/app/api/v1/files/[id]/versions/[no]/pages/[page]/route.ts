// GET /api/v1/files/:id/versions/:no/pages/:page: the picture of one page (a photo has one) (slice 2c,
// PV-1). Whoever may see the file may look at it, also without the right to download.
import { openPicture } from '@elisapart/core';
import { z } from 'zod';
import { pictureResponse } from '@/lib/picture-response';
import { route } from '@/server/route';

const params = z.object({ id: z.uuid(), no: z.coerce.number().int().min(1).max(100_000), page: z.coerce.number().int().min(1).max(1000) });

export const GET = route({ auth: 'session', params }, async ({ ctx, params }) =>
  pictureResponse(await openPicture(ctx, params.id, params.no, params.page)),
);
