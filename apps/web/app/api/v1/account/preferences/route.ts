// PATCH /api/v1/account/preferences: language, theme and start hotel of the signed-in person.
// A language change also sets the language cookie, so the next page is already in that language.
import { updatePreferences } from '@elisapart/core';
import { z } from 'zod';
import { localeCookie } from '@/server/cookies';
import { route } from '@/server/route';

const body = z.object({
  locale: z.string().min(2).max(10).optional(),
  theme: z.enum(['SYSTEM', 'LIGHT', 'DARK']).optional(),
  defaultUnitId: z.uuid().nullable().optional(),
  startAllHotels: z.boolean().optional(),
});

export const PATCH = route({ auth: 'session', body }, async ({ session, ctx, body }) => {
  const preferences = await updatePreferences(session, ctx, body);
  return { data: preferences, cookies: body.locale ? [localeCookie(preferences.locale)] : [] };
});
