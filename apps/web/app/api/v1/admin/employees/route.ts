// GET /api/v1/admin/employees: the employees of the person's hotels, filtered and paged (ADM-19).
import { listEmployees } from '@elisapart/core';
import { z } from 'zod';
import { employeeStatus } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  unitId: z.uuid().optional(),
  departmentId: z.uuid().optional(),
  workingTimeModelId: z.uuid().optional(),
  status: employeeStatus.optional(),
  showDeactivated: z.enum(['true', 'false']).optional(),
  q: z.string().trim().max(100).optional(),
  // LS-1: one of the list's columns, `-` in front for descending; core refuses anything else.
  sort: z.string().max(30).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => {
  const { items, pagination, ...rest } = await listEmployees(ctx, { ...query, showDeactivated: query.showDeactivated === 'true' });
  return { data: { items, ...rest }, meta: { pagination } };
});
