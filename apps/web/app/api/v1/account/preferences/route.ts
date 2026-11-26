// PATCH /api/v1/account/preferences: language, theme, start hotel and display filter of the signed-in
// person.
// A language change also sets the language cookie, and a change of appearance the theme cookie, so the
// next page is already in them.
import { updatePreferences } from '@elisapart/core';
import { z } from 'zod';
import { localeCookie, themeCookie } from '@/server/cookies';
import { route } from '@/server/route';

const body = z.object({
  locale: z.string().min(2).max(10).optional(),
  theme: z.enum(['SYSTEM', 'LIGHT', 'DARK']).optional(),
  defaultUnitId: z.uuid().nullable().optional(),
  startAllHotels: z.boolean().optional(),
  displayFilter: z.enum(['PERSONAL', 'ADMIN']).optional(),
});

export const PATCH = route({ auth: 'session', body }, async ({ session, ctx, body }) => {
  const preferences = await updatePreferences(session, ctx, body);
  return {
    data: preferences,
    cookies: [...(body.locale ? [localeCookie(preferences.locale)] : []), ...(body.theme ? [themeCookie(preferences.theme)] : [])],
  };
});
