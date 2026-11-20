// PUT /api/v1/admin/settings/:key: a central or unit value of a registered setting (X-6).
import { AppError, changeSetting, isAppError } from '@elisapart/core';
import { z } from 'zod';
import { reason } from '@/server/admin-schemas';
import { route } from '@/server/route';

const params = z.object({ key: z.string().regex(/^[a-z][a-zA-Z0-9.]{2,80}$/) });
const body = z.object({ unitId: z.uuid().optional(), value: z.unknown(), reason: reason.optional() });

export const PUT = route({ auth: 'session', params, body }, async ({ ctx, params, body }) => ({
  // X-3: core names the refused field `value`; the API names fields by where they were sent.
  data: await changeSetting(ctx, params.key, body).catch((error: unknown) => {
    if (!isAppError(error) || error.code !== 'VALIDATION_ERROR') throw error;
    throw new AppError(
      error.code,
      error.status,
      error.message,
      error.details.map((detail) => ({ ...detail, field: `body.${detail.field}` })),
    );
  }),
}));
