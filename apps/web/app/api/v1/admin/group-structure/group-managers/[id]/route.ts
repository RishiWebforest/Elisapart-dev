// PUT /api/v1/admin/group-structure/group-managers/:id: "Add group manager" and "Edit hotel set"
// (SA-22). Afterwards the person (:id) holds the group manager role in exactly the chosen hotels.
import { setGroupManager } from '@elisapart/core';
import { z } from 'zod';
import { optionalReason } from '@/server/admin-schemas';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({ allHotels: z.boolean(), unitIds: z.array(z.uuid()).max(100), reason: optionalReason });

export const PUT = route({ auth: 'session', params: idParams, body }, async ({ ctx, session, params, body }) => ({
  data: await setGroupManager(ctx, session, params.id, body),
}));
