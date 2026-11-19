// PUT /api/v1/admin/roles/:id/permissions: replace a custom role's rights (version required; G-10, G-19).
import { setRolePermissions } from '@elisapart/core';
import { z } from 'zod';
import { permissionKey } from '@/server/admin-schemas';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({ version: z.number().int().min(1), permissionKeys: z.array(permissionKey).max(250) });

export const PUT = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: await setRolePermissions(ctx, params.id, body),
}));
