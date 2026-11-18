// next-intl without locale routes: URLs carry no language (as in the screen inventory). The language
// comes from negotiateLocale; a text missing in English falls back to German.
import { cookies, headers } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import de from '../messages/de.json';
import en from '../messages/en.json';
import { TIME_ZONE } from '../lib/format';
import { negotiateLocale, type AppLocale } from './locales';

export const LOCALE_COOKIE = 'ep_locale';

type Messages = Record<string, Record<string, string>>;

function withGermanFallback(messages: Messages): Messages {
  const merged: Messages = {};
  for (const [group, texts] of Object.entries(de as Messages)) merged[group] = { ...texts, ...messages[group] };
  return merged;
}

const MESSAGES: Record<AppLocale, Messages> = { de: de as Messages, en: withGermanFallback(en as Messages) };

export default getRequestConfig(async () => {
  const locale = negotiateLocale((await cookies()).get(LOCALE_COOKIE)?.value, (await headers()).get('accept-language'));
  return { locale, messages: MESSAGES[locale], timeZone: TIME_ZONE };
});
