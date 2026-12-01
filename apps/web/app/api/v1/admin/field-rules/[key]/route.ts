// PUT /api/v1/admin/field-rules/:key: the text shown instead of a hidden field, for Central (`unitId` null) or
// one hotel (foundation plan G-14; review 05 fixes, part 5). An empty German text for a hotel takes its own
// text away, so the central one shows again.
import { AppError, isAppError, REPLACEMENT_TEXT_MAX, setReplacementText } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

const params = z.object({ key: z.string().regex(/^[a-z][a-zA-Z0-9.]{2,80}$/) });
const body = z.object({
  unitId: z.uuid().nullable(),
  de: z.string().max(REPLACEMENT_TEXT_MAX),
  en: z.string().max(REPLACEMENT_TEXT_MAX).nullable().optional(),
  version: z.number().int().min(0).optional(),
});

export const PUT = route({ auth: 'session', params, body }, async ({ ctx, params, body }) => ({
  // X-3: the API names a refused field by where it was sent.
  data: await setReplacementText(ctx, params.key, body).catch((error: unknown) => {
    if (!isAppError(error) || error.code !== 'VALIDATION_ERROR') throw error;
    throw new AppError(
      error.code,
      error.status,
      error.message,
      error.details.map((detail) => ({ ...detail, field: `body.${detail.field}` })),
    );
  }),
}));
