// KIO-01 PIN pad and KIO-02 actions (/kiosk; frames 47:169, 47:296, 47:470, 82:2786 to 82:3544). The phone knows
// itself by its key; the person by the PIN typed. A phone that is not registered shows how to set it up.
// Part 2 (slice 2c-1, T-33): the temporary statuses of the phone's hotel come with the page, for "Status setzen".
import { kioskStatusLabels } from '@elisapart/core';
import { kioskDeviceOfPage } from '@/server/kiosk';
import { KioskApp } from './kiosk-app';
import { KioskNotRegistered } from './not-registered';

export const dynamic = 'force-dynamic';

export default async function KioskPage() {
  const device = await kioskDeviceOfPage();
  if (!device) return <KioskNotRegistered />;
  return (
    <KioskApp
      device={{
        id: device.deviceId,
        hotel: device.unitName,
        name: device.name,
        idleReturnSeconds: device.idleReturnSeconds,
        pinLength: device.pinLength,
        statusLabels: await kioskStatusLabels(device.unitId),
      }}
    />
  );
}
