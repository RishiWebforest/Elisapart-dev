// ADM-05 Shift models (/admin/roster/shift-models, build step 5, part 1; rule R-1): the central models a hotel
// uses as they are, and the hotel's own ones with their times, colour and default department.
import { listShiftModels } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { ShiftModelsPage } from './shift-models-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('shiftmodels');
  return { title: `${t('shift-models')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<{ inactive?: string }> }) {
  const { inactive } = await searchParams;
  const { overview, ctx } = await requirePage();
  const units = (overview.units ?? []).filter((unit) => unit.type === 'HOTEL');
  const unit = units.length === 1 ? units[0] : units.find((u) => u.id === overview.session.activeUnitId);
  const list = unit ? await orNotFound(() => listShiftModels(ctx, unit.id, { inactive: inactive === '1' })) : null;
  return (
    <ShiftModelsPage
      hotel={unit ? { id: unit.id, shortName: unit.shortName } : null}
      showInactive={inactive === '1'}
      list={list ? JSON.parse(JSON.stringify(list)) : null}
    />
  );
}
