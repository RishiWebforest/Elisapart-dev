// PUT /api/v1/admin/employees/:id/onboarding/items/:key (step 3, part 3, ON-2): an item marked "does not
// apply" with its reason, or taken back (reason null).
import { markOnboardingItem } from '@elisapart/core';
import { z } from 'zod';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

const params = z.object({ id: z.uuid(), key: z.string().regex(/^[a-z-]{2,20}(:[0-9a-f-]{36})?$/) });
const body = z.object({ version, reason: z.string().trim().max(300).nullable() });

export const PUT = route({ auth: 'session', params, body }, async ({ ctx, params, body }) => ({
  data: await markOnboardingItem(ctx, params.id, params.key, body),
}));
