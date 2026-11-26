// /api/v1/admin/employees/:id: one employee (ADM-20). PUT creates the record with its home hotel
// under a client id (a retry returns the record); PATCH changes master data (version required).
import { createEmployee, getEmployee, updateEmployee } from '@elisapart/core';
import { z } from 'zod';
import { idParams, newIdParams } from '@/server/auth-schemas';
import { employeeMasterData, functionValueId, version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({ data: await getEmployee(ctx, params.id) }));

const create = z.object({ ...employeeMasterData, unitId: z.uuid(), unitDepartmentId: z.uuid(), functionValueId });

export const PUT = route({ auth: 'session', params: newIdParams, body: create }, async ({ ctx, params, body }) => ({
  data: await createEmployee(ctx, params.id, body),
  status: 201,
}));

const update = z.object({ ...employeeMasterData, version });

export const PATCH = route({ auth: 'session', params: idParams, body: update }, async ({ ctx, params, body }) => ({
  data: await updateEmployee(ctx, params.id, body),
}));
