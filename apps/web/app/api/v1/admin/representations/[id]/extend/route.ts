// POST /api/v1/admin/representations/:id/extend (review 06 fixes, F-15, decision 9): a later end for a
// representation that runs or is planned, within `representation.maxDays` from its start.
import { extendRepresentation } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const POST = route(
  { auth: 'session', params: idParams, body: z.object({ version, endsAt: z.iso.datetime({ offset: true }) }) },
  async ({ ctx, params, body }) => {
    await extendRepresentation(ctx, params.id, body);
    return { data: null };
  },
);
