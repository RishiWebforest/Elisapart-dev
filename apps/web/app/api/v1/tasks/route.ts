// GET /api/v1/tasks: "My tasks" by tab, "Given by me" (TK-6), or every task of the hotel for those who
// manage tasks (COM-09).
import { listTasks, TASK_TABS } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  tab: z.enum(TASK_TABS).optional(),
  scope: z.enum(['mine', 'all', 'given']).optional(),
  unitId: z.uuid().optional(),
  // LS-1: one of the list's columns, `-` in front for descending; core refuses anything else.
  sort: z.string().max(30).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => {
  const { items, pagination, ...rest } = await listTasks(ctx, query);
  return { data: { items, ...rest }, meta: { pagination } };
});
