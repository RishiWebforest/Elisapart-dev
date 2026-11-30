// next-intl without locale routes: URLs carry no language (as in the screen inventory). The language
// comes from negotiateLocale over the offered languages (LG-1); a text missing in a language falls back
// to German (LG-4).
import { cookies, headers } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { TIME_ZONE } from '../lib/format';
import { messagesFor, offeredLanguages } from './languages';
import { negotiateLocale } from './locales';

export const LOCALE_COOKIE = 'ep_locale';

export default getRequestConfig(async () => {
  const offered = (await offeredLanguages()).map((language) => language.code);
  const locale = negotiateLocale((await cookies()).get(LOCALE_COOKIE)?.value, (await headers()).get('accept-language'), offered);
  return { locale, messages: await messagesFor(locale), timeZone: TIME_ZONE };
});
