// GET /api/v1/account/employee/bank (step 3, E-15): the person's own full bank details; logged.
import { AppError, revealBank } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => {
  if (!ctx.principal.employeeId) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
  return { data: await revealBank(ctx, ctx.principal.employeeId) };
});
