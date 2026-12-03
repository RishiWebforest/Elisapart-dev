// PUT /api/v1/department/roster-draft/comments/:id (step 5, part 3; DH-02, R-17): a department head's comment on the
// draft of their department, under the page's id (X-19).
import { commentDraft } from '@elisapart/core';
import { z } from 'zod';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const body = z.object({ unitId: z.uuid(), weekStart: z.iso.date(), unitDepartmentId: z.uuid(), body: z.string().trim().min(1).max(2000) });

export const PUT = route({ auth: 'session', params: newIdParams, body }, async ({ ctx, params, body }) => ({
  data: await commentDraft(ctx, params.id, body),
}));
