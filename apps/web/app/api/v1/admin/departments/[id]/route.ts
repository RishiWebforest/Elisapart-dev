// /api/v1/admin/departments/:id: PUT adds a department to the central list under a client id
// (optionally switched on for one hotel); PATCH renames it (version required).
import { createDepartment, renameDepartment } from '@elisapart/core';
import { z } from 'zod';
import { idParams, newIdParams } from '@/server/auth-schemas';
import { departmentCode, departmentName, version } from '@/server/hr-schemas';
import { route } from '@/server/route';

const create = z.object({ code: departmentCode, name: departmentName, unitId: z.uuid().nullable().optional() });

export const PUT = route({ auth: 'session', params: newIdParams, body: create }, async ({ ctx, params, body }) => ({
  data: await createDepartment(ctx, params.id, body),
  status: 201,
}));

export const PATCH = route(
  { auth: 'session', params: idParams, body: z.object({ version, name: departmentName }) },
  async ({ ctx, params, body }) => ({ data: await renameDepartment(ctx, params.id, body) }),
);
