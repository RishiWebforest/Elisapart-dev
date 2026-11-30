// D-4 (slice 2h): the three outside services the portal needs to run. Written into the processor register
// at deploy, once each, without a provider's name (hosting is not chosen yet): the Super Admin adds the
// provider, the place of processing and the two documents on SA-28. The texts are the starting values of
// a record the Super Admin edits, in the portal's default language.
export const CORE_PROCESSORS = [
  {
    coreKey: 'hosting',
    kind: 'hosting',
    name: 'Hosting',
    purpose: 'Betrieb des Portals: Server, Datenbank, Dateiablage und Sicherungen',
    dataCategories: 'Alle Daten des Portals',
  },
  {
    coreKey: 'email',
    kind: 'email',
    name: 'E-Mail-Versand',
    purpose: 'System-E-Mails: Einladungen, Passwort zurücksetzen, Nachrichten an externe Büros',
    dataCategories: 'E-Mail-Adresse, Name, Inhalt der Nachricht',
  },
  {
    coreKey: 'push',
    kind: 'push',
    name: 'Push-Zustellung',
    purpose: 'Benachrichtigungen auf die Geräte der Nutzer',
    dataCategories: 'Geräteadresse des Browsers, verschlüsselter Text der Benachrichtigung',
  },
] as const;
