// POST /api/v1/kiosk/devices/:id (build step 6, T-1, T-2; KIO-03): an admin signed in on the phone registers it as a
// reception phone of a hotel, or as the replacement of one. The phone gets its key (a cookie that opens the kiosk
// routes only) and the admin's session on it ends. The same id again answers the phone and sets nothing (X-19).
import { registerKioskDevice, signOut } from '@elisapart/core';
import { z } from 'zod';
import { newIdParams } from '@/server/auth-schemas';
import { clearSessionCookie, kioskCookie, localeCookie, readCookie, SESSION_COOKIE } from '@/server/cookies';
import { deviceSettings } from '@/server/kiosk-schemas';
import { route } from '@/server/route';

const body = z.object({ unitId: z.uuid(), ...deviceSettings, replacesDeviceId: z.uuid().nullish() });

export const POST = route({ auth: 'session', params: newIdParams, body }, async ({ ctx, params, body, request, client }) => {
  const { device, key } = await registerKioskDevice(ctx, params.id, body, client);
  if (!key) return { data: { device } };
  await signOut(readCookie(request, SESSION_COOKIE()), client);
  return {
    data: { device },
    status: 201,
    cookies: [kioskCookie(key), localeCookie(device.displayLocale), ...clearSessionCookie()],
  };
});
