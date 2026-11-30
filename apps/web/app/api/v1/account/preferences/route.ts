// PATCH /api/v1/account/preferences: language, appearance, larger text, start hotel and display filter
// of the signed-in person (COM-20, the account menu).
// A language change also sets the language cookie, a change of appearance the theme cookie and of the
// text size the text cookie, so the next page is already in them. Only offered languages (LG-1).
import { AppError, updatePreferences } from '@elisapart/core';
import { z } from 'zod';
import { offeredLanguages } from '@/i18n/languages';
import { localeCookie, textCookie, themeCookie } from '@/server/cookies';
import { route } from '@/server/route';

const body = z.object({
  locale: z.string().min(2).max(10).optional(),
  theme: z.enum(['SYSTEM', 'LIGHT', 'DARK']).optional(),
  largeText: z.boolean().optional(),
  defaultUnitId: z.uuid().nullable().optional(),
  startAllHotels: z.boolean().optional(),
  displayFilter: z.enum(['PERSONAL', 'ADMIN']).optional(),
});

export const PATCH = route({ auth: 'session', body }, async ({ session, ctx, body }) => {
  if (body.locale !== undefined && !(await offeredLanguages()).some((language) => language.code === body.locale))
    throw new AppError('VALIDATION_ERROR', 400, 'This language is not available.', [
      { field: 'locale', code: 'not_available', message: 'Not available' },
    ]);
  const preferences = await updatePreferences(session, ctx, body);
  return {
    data: preferences,
    cookies: [
      ...(body.locale ? [localeCookie(preferences.locale)] : []),
      ...(body.theme ? [themeCookie(preferences.theme)] : []),
      ...(body.largeText !== undefined ? [textCookie(preferences.largeText)] : []),
    ],
  };
});
