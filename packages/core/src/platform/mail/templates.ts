import { languageIn } from '../languages/text';
// Account mail (foundation plan A-24): security messages about a person's own account. They are not
// notifications, so notification settings do not apply. Plain text, German and English; a locale
// without a text falls back to German.

export type AccountMailKind = 'PASSWORD_RESET' | 'INVITATION' | 'PASSWORD_CHANGED';

interface TemplateParams {
  name: string;
  link?: string;
  validFor?: string;
}

type Template = (params: TemplateParams) => { subject: string; text: string };

const templates: Record<AccountMailKind, Record<'de' | 'en', Template>> = {
  PASSWORD_RESET: {
    de: ({ name, link, validFor }) => ({
      subject: 'ELISAPART: Passwort zurücksetzen',
      text: `Hallo ${name},\n\nüber diesen Link legen Sie ein neues Passwort fest:\n${link}\n\nDer Link gilt ${validFor} und nur einmal. Wenn Sie das nicht angefordert haben, können Sie diese Nachricht ignorieren; Ihr Passwort bleibt unverändert.\n\nELISAPART Portal`,
    }),
    en: ({ name, link, validFor }) => ({
      subject: 'ELISAPART: reset your password',
      text: `Hello ${name},\n\nuse this link to set a new password:\n${link}\n\nThe link is valid for ${validFor} and works once. If you did not ask for it, you can ignore this message; your password stays as it is.\n\nELISAPART portal`,
    }),
  },
  INVITATION: {
    de: ({ name, link, validFor }) => ({
      subject: 'ELISAPART: Ihr Zugang zum Portal',
      text: `Hallo ${name},\n\nfür Sie wurde ein Zugang zum ELISAPART Portal eingerichtet. Über diesen Link melden Sie sich zum ersten Mal an und richten einen Passkey oder ein Passwort ein:\n${link}\n\nDer Link gilt ${validFor} und nur einmal.\n\nELISAPART Portal`,
    }),
    en: ({ name, link, validFor }) => ({
      subject: 'ELISAPART: your access to the portal',
      text: `Hello ${name},\n\nan account for the ELISAPART portal has been set up for you. Use this link to sign in for the first time and set up a passkey or a password:\n${link}\n\nThe link is valid for ${validFor} and works once.\n\nELISAPART portal`,
    }),
  },
  PASSWORD_CHANGED: {
    de: ({ name }) => ({
      subject: 'ELISAPART: Ihr Passwort wurde geändert',
      text: `Hallo ${name},\n\ndas Passwort Ihres Zugangs wurde soeben geändert. Wenn Sie das nicht waren, wenden Sie sich bitte sofort an Ihre Hotelleitung.\n\nELISAPART Portal`,
    }),
    en: ({ name }) => ({
      subject: 'ELISAPART: your password was changed',
      text: `Hello ${name},\n\nthe password of your account has just been changed. If that was not you, please contact your hotel management at once.\n\nELISAPART portal`,
    }),
  },
};

export function renderAccountMail(kind: AccountMailKind, locale: string, params: TemplateParams) {
  return templates[kind][languageIn(templates[kind], locale)](params);
}

const VALIDITY_WORDS = {
  de: { day: 'Tag', days: 'Tage', minutes: 'Minuten' },
  en: { day: 'day', days: 'days', minutes: 'minutes' },
};

/** "60 Minuten" / "7 days": how long a link is valid, in the reader's language. */
export function validity(minutes: number, locale: string): string {
  const words = VALIDITY_WORDS[languageIn(VALIDITY_WORDS, locale)];
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return `${days} ${days === 1 ? words.day : words.days}`;
  }
  return `${minutes} ${words.minutes}`;
}
