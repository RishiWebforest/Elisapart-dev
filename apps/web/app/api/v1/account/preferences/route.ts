// PATCH /api/v1/account/preferences: language, theme and start hotel of the signed-in person.
import { updatePreferences } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

const body = z.object({
  locale: z.string().min(2).max(10).optional(),
  theme: z.enum(['SYSTEM', 'LIGHT', 'DARK']).optional(),
  defaultUnitId: z.uuid().nullable().optional(),
  startAllHotels: z.boolean().optional(),
});

export const PATCH = route({ auth: 'session', body }, async ({ session, ctx, body }) => ({
  data: await updatePreferences(session, ctx, body),
}));
