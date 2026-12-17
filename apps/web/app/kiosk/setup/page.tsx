// KIO-03 Setup (/kiosk/setup; frames 82:4103, 82:4569 registered, 82:4714 unregistered, 82:5039 replaced device).
// T-1: the hotel management signs in on the phone and registers it here; the phone then holds its key and the
// session ends. A registered phone shows its card and goes on to the PIN pad.
import { contextForSession, kioskSetupOf } from '@elisapart/core';
import { kioskDeviceOfPage, setupPageSession } from '@/server/kiosk';
import { KioskNotRegistered } from '../not-registered';
import { KioskRegistered } from './registered';
import { KioskSetupForm } from './setup-form';

export const dynamic = 'force-dynamic';

export default async function KioskSetupPage() {
  const device = await kioskDeviceOfPage();
  if (device) return <KioskRegistered hotel={device.unitName} name={device.name} />;
  const session = await setupPageSession('/kiosk/setup');
  if (!session) return <KioskNotRegistered />;
  const hotels = await kioskSetupOf(await contextForSession(session));
  return <KioskSetupForm hotels={hotels} />;
}
