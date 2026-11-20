// /api/v1/admin/roles/:id: one role with its rights per module. PUT creates a custom role with a
// client id (G-19: no sensitive rights).
import { createRole, getRole } from '@elisapart/core';
import { z } from 'zod';
import { permissionKey } from '@/server/admin-schemas';
import { idParams, newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({ data: await getRole(ctx, params.id) }));

const create = z.object({
  name: z.string().trim().min(1).max(80),
  basedOnRoleId: z.uuid(),
  permissionKeys: z.array(permissionKey).max(250),
  description: z.string().trim().max(300).nullable().optional(),
});

export const PUT = route({ auth: 'session', params: newIdParams, body: create }, async ({ ctx, params, body }) => ({
  data: await createRole(ctx, params.id, body),
  status: 201,
}));
