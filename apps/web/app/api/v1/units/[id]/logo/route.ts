// GET /api/v1/units/:id/logo?variant=light|dark: a hotel's logo as the portal shows it (slice 2c, LG-1,
// LG-2), for everyone who works in the hotel. Always a picture made by the portal, never an SVG as it is.
// 404 when the hotel has none: the page then shows the group's logo.
import { unitLogo } from '@elisapart/core';
import { z } from 'zod';
import { pictureResponse } from '@/lib/picture-response';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const query = z.object({ variant: z.enum(['light', 'dark']).default('light'), v: z.string().max(20).optional() });

export const GET = route({ auth: 'session', params: idParams, query }, async ({ ctx, params, query }) =>
  pictureResponse(await unitLogo(ctx, params.id, query.variant)),
);
