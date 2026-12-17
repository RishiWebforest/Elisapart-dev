// ADM-18 Time settings (/admin/time/settings, build step 6, part 1; T-1 to T-3): the active hotel's reception phones
// (who holds admin.kiosk_devices_manage there) and its people's clock-in PINs (who holds hr.kiosk_pin_assign). The
// other cards of the frame (holidays, models in use, the confirmation deadline, home office) come with part 4. Part 2:
// the tab "Einstellungen" of "Zeit & Abwesenheiten".
import { listKioskDevices, listPinStates } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { forbidden } from 'next/navigation';
import { TimeAdminTabs } from '@/components/time/time-admin-tabs';
import { orHidden } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { timeAdminTabsFor } from '@/server/time-tabs';
import { TimeSettingsPage } from './time-settings-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('timesettings');
  return { title: `${t('time-settings')} · ELISAPART` };
}

export default async function Page() {
  const { overview, ctx } = await requirePage();
  const units = (overview.units ?? []).filter((unit) => unit.type === 'HOTEL');
  const unit = units.length === 1 ? units[0] : units.find((u) => u.id === overview.session.activeUnitId);
  const tabs = <TimeAdminTabs shown={await timeAdminTabsFor(ctx, overview.session.activeUnitId ?? null)} current="/admin/time/settings" />;
  if (!unit) return <TimeSettingsPage hotel={null} devices={null} pins={null} tabs={tabs} />;
  const [devices, pins] = [await orHidden(() => listKioskDevices(ctx, unit.id)), await orHidden(() => listPinStates(ctx, unit.id))];
  // The page opens with either right in some hotel; in this hotel the person holds neither.
  if (!devices && !pins) forbidden();
  return (
    <TimeSettingsPage
      hotel={{ id: unit.id, name: unit.shortName }}
      devices={devices ? JSON.parse(JSON.stringify(devices)) : null}
      pins={pins ? JSON.parse(JSON.stringify(pins)) : null}
      tabs={tabs}
    />
  );
}
