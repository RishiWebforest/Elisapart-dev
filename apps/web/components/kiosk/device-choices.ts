// The choices a reception phone's settings offer, on KIO-03 (registering) and ADM-18 (changing). The server accepts an
// idle return of 5 to 120 seconds and the languages of `DISPLAY_LOCALES`.

/** The choices for the idle return, in seconds. */
export const IDLE_CHOICES = [10, 15, 20, 30, 45, 60, 90, 120] as const;
export const DEFAULT_IDLE = 20;

/** The phone's language, with its name's key in the `kiosk` group. */
export const DEVICE_LANGUAGES = [
  { code: 'de', label: 'german' },
  { code: 'en', label: 'english' },
] as const;

/** The idle choices, with a value set before that is not among them (kept, so a change of name does not change it). */
export const idleChoicesWith = (current: number): number[] => [...new Set<number>([...IDLE_CHOICES, current])].sort((a, b) => a - b);
