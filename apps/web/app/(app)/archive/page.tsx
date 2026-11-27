// COM-24 Archive (/archive): closed records the reader may open, by kind, year and keyword (AR-2).
import { listArchive } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { pagingOf } from '@/lib/paging';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { ArchiveList } from './archive-list';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('archive')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : undefined);
  const { ctx } = await requirePage();
  const year = Number.parseInt(one('year') ?? '', 10);
  const query = {
    kind: one('kind') === 'task' ? ('task' as const) : null,
    year: year >= 2000 && year <= 2100 ? year : null,
    q: one('q')?.slice(0, 100) ?? null,
  };
  const list = await orNotFound(() => listArchive(ctx, { ...query, ...pagingOf(one) }));
  return <ArchiveList list={JSON.parse(JSON.stringify(list))} query={query} />;
}
