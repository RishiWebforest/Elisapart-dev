// The cookies of the portal (foundation plan A-7). All are httpOnly: scripts never see them.
//   session: the signed-in session; ends with the session's absolute lifetime
//   device:  recognises this browser at the next sign-in, so "new device" is only said once
//   kiosk:   the key of a registered reception phone (build step 6); opens the kiosk routes only
// On HTTPS they carry the __Host- prefix (Secure, no Domain, Path=/): another subdomain cannot set or
// overwrite them. Plain http://localhost in development uses the names without the prefix.

const secure = () => (process.env.APP_ORIGIN ?? '').startsWith('https://');
const name = (base: string) => (secure() ? `__Host-${base}` : base);

export const SESSION_COOKIE = () => name('ep_session');
export const DEVICE_COOKIE = () => name('ep_device');

const DEVICE_MAX_AGE_SECONDS = 400 * 86_400; // the longest lifetime browsers accept

export function readCookie(request: Request, cookieName: string): string | null {
  return cookieFrom(request.headers.get('cookie'), cookieName);
}

/** The same from the text of a Cookie header (the page failure hook gets plain headers, not a Request). */
export function cookieFrom(header: string | null | undefined, cookieName: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key !== cookieName) continue;
    try {
      return decodeURIComponent(rest.join('='));
    } catch {
      // A value that is not valid percent-encoding is no cookie of ours: the caller is not signed in (X-1).
      return null;
    }
  }
  return null;
}

function serialise(cookieName: string, value: string, maxAgeSeconds: number): string {
  return [
    `${cookieName}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
    ...(secure() ? ['Secure'] : []),
  ].join('; ');
}

/**
 * The cookies of a new session. The person's saved language, appearance and text size come along, so
 * the first paint on a new device is already in them (slice 2g, PR-2).
 */
export function sessionCookies(session: {
  sessionToken: string;
  deviceKey: string;
  expiresAt: Date;
  user?: { locale: string };
  display?: { theme: string; largeText: boolean };
}): string[] {
  const maxAge = Math.max(0, Math.floor((session.expiresAt.getTime() - Date.now()) / 1000));
  return [
    serialise(SESSION_COOKIE(), session.sessionToken, maxAge),
    serialise(DEVICE_COOKIE(), session.deviceKey, DEVICE_MAX_AGE_SECONDS),
    ...(session.user ? [localeCookie(session.user.locale)] : []),
    ...(session.display ? [themeCookie(session.display.theme), textCookie(session.display.largeText)] : []),
  ];
}

/** The UI language, chosen by the person; read by i18n/request.ts. Not secret, but httpOnly anyway. */
export function localeCookie(locale: string): string {
  return serialise('ep_locale', locale, DEVICE_MAX_AGE_SECONDS);
}

/**
 * The appearance the person chose (light, dark, or the system's), so the very first paint of every page,
 * the sign-in screen included, is already in it. Read by app/layout.tsx.
 */
export const THEME_COOKIE = 'ep_theme';
export function themeCookie(theme: string): string {
  return serialise(THEME_COOKIE, theme.toLowerCase(), DEVICE_MAX_AGE_SECONDS);
}

/** PLAT-54 (slice 2g): the larger type scale, read by app/layout.tsx as `data-text`. */
export const TEXT_COOKIE = 'ep_text';
export function textCookie(largeText: boolean): string {
  return serialise(TEXT_COOKIE, largeText ? 'large' : 'normal', DEVICE_MAX_AGE_SECONDS);
}

export function clearSessionCookie(): string[] {
  return [serialise(SESSION_COOKIE(), '', 0)];
}

/**
 * Build step 6, T-1: the reception phone's key, set when an admin registers the phone. It opens the kiosk routes and
 * nothing else (`kioskRoute` reads it, `route` never does); the kiosk routes read no session.
 */
export const KIOSK_COOKIE = () => name('ep_kiosk');

/** The phone's key; sent again with each kiosk answer, so a phone in daily use never runs out. */
export function kioskCookie(key: string): string {
  return serialise(KIOSK_COOKIE(), key, DEVICE_MAX_AGE_SECONDS);
}

/** A key that opens nothing any more (the phone was replaced or revoked) is removed from the phone. */
export function clearKioskCookie(): string[] {
  return [serialise(KIOSK_COOKIE(), '', 0)];
}
