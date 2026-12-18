// EMP-06 Korrektur beantragen (/time/corrections/new?date=; build step 6, part 3, T-18): the person asks to correct one
// entry of a day, or a missing day. The day's rows come from the person's month (`myRecords`).
import { myRecords } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { todayInBerlin } from '@/lib/format';
import { requirePage } from '@/server/pages';
import { CorrectionForm } from './correction-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('mytime');
  return { title: `${t('request-correction')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const { ctx } = await requirePage();
  const today = todayInBerlin();
  const asked = typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date) ? raw.date : today;
  const date = asked > today ? today : asked;
  const view = await myRecords(ctx, date.slice(0, 7));
  const days = view.days.filter((d) => d.workDate === date);
  return (
    <CorrectionForm
      key={date}
      date={date}
      today={today}
      days={JSON.parse(JSON.stringify(days))}
      hotels={view.hotels}
      record={typeof raw.record === 'string' ? raw.record : null}
    />
  );
}
