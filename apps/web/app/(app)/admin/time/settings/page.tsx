// ADM-18 Time settings (/admin/time/settings, build step 6, part 1; T-1 to T-3): the active hotel's reception phones
// (who holds admin.kiosk_devices_manage there) and its people's clock-in PINs (who holds hr.kiosk_pin_assign). Part 2:
// the tab "Einstellungen" of "Zeit & Abwesenheiten". Part 4, slice 4c (T-44, T-46, T-47): the hotel's cards for who
// holds time.settings_unit there (holidays of `?year=`, the models in use, the confirmation deadline, home office), and
// the phones' offline switch (D-7). Each card only with its own right.
import { hotelTimeSettings, listKioskDevices, listPinStates } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { forbidden } from 'next/navigation';
import { TimeAdminTabs } from '@/components/time/time-admin-tabs';
import { todayInBerlin } from '@/lib/format';
import { orHidden } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { timeAdminTabsFor } from '@/server/time-tabs';
import { TimeSettingsPage } from './time-settings-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('timesettings');
  return { title: `${t('time-settings')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const { overview, ctx } = await requirePage();
  const units = (overview.units ?? []).filter((unit) => unit.type === 'HOTEL');
  const unit = units.length === 1 ? units[0] : units.find((u) => u.id === overview.session.activeUnitId);
  const tabs = <TimeAdminTabs shown={await timeAdminTabsFor(ctx, overview.session.activeUnitId ?? null)} current="/admin/time/settings" />;
  if (!unit) return <TimeSettingsPage hotel={null} settings={null} devices={null} pins={null} tabs={tabs} />;
  const thisYear = Number(todayInBerlin().slice(0, 4));
  const asked = typeof raw.year === 'string' && /^\d{4}$/.test(raw.year) ? Number(raw.year) : thisYear;
  // The holiday card looks one year back and two ahead.
  const year = asked >= thisYear - 1 && asked <= thisYear + 2 ? asked : thisYear;
  const settings = await orHidden(() => hotelTimeSettings(ctx, unit.id, year));
  const devices = await orHidden(() => listKioskDevices(ctx, unit.id));
  const pins = await orHidden(() => listPinStates(ctx, unit.id));
  // The page opens with one of its rights in some hotel; in this hotel the person holds none.
  if (!settings && !devices && !pins) forbidden();
  return (
    <TimeSettingsPage
      hotel={{ id: unit.id, name: unit.shortName }}
      settings={settings ? JSON.parse(JSON.stringify(settings)) : null}
      years={{ first: thisYear - 1, last: thisYear + 2 }}
      devices={devices ? JSON.parse(JSON.stringify(devices)) : null}
      pins={pins ? JSON.parse(JSON.stringify(pins)) : null}
      tabs={tabs}
    />
  );
}
