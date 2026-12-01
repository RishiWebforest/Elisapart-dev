// GET /api/v1/account/employee/salary (step 3, OQ-35): the person's own salary after a tap; logged.
import { revealMySalary } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await revealMySalary(ctx) }));
