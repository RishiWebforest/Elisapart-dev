// EMP-03 Shift and confirm (/roster/shift/[key], build step 5, part 2; R-12): one of the person's own shifts and its
// change; another person's shift is "not found".
import { myShift } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { ShiftDetail } from './shift-detail';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('myroster');
  return { title: `${t('shift')} · ELISAPART` };
}

export default async function Page({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const { ctx } = await requirePage();
  const view = await orNotFound(() => myShift(ctx, key));
  return <ShiftDetail view={JSON.parse(JSON.stringify(view))} />;
}
