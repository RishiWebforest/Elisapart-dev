// GET /api/v1/admin/employees/:id/onboarding (step 3, part 3, ADM-22): the checklist, worked out from the record (ON-1).
import { onboardingOf } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({ data: await onboardingOf(ctx, params.id) }));
