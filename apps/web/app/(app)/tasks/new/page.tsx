// COM-11 New task (/tasks/new): for the hotels where the person may create tasks.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { requirePageSession } from '@/server/session';
import { NewTask } from './new-task';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tasks');
  return { title: `${t('new-task')} · ELISAPART` };
}

export default async function Page() {
  const { overview } = await requirePageSession();
  // In a view as another person nothing is created; the page is the person's, the button is refused.
  const units = (overview.units ?? []).filter((unit) => overview.permissions?.[unit.id]?.includes('tasks.create_assign'));
  if (units.length === 0) notFound();
  const active = units.find((unit) => unit.id === overview.session.activeUnitId) ?? units[0];
  return (
    <NewTask units={units} unitId={active?.id ?? ''} me={{ userId: overview.user.id ?? '', displayName: overview.user.displayName }} />
  );
}
