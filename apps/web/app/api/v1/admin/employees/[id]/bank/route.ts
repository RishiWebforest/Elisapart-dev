// GET /api/v1/admin/employees/:id/bank (step 3, E-15): "Show" the full bank details; every reveal is logged.
import { revealBank } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({
  data: await revealBank(ctx, params.id),
}));
