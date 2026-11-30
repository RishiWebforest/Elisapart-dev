// SA-04 Users & accounts (/settings/users): the accounts the person may see, filtered by the address.
import { ACCOUNT_SORTS, isUuid, listAccounts, type AccountFilter } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { pagingOf, sortParam } from '@/lib/paging';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { holdsGroupRight, SUPPORT_RIGHT } from '@/server/session';
import { columnsParam, pageView } from '@/server/views';
import { UsersList } from './users-list';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('system');
  return { title: `${t('users-accounts')} · ELISAPART` };
}

const FILTERS: readonly AccountFilter[] = ['ALL', 'EXTERNAL', 'DEACTIVATED', 'SUPPORT'];
const uuid = (value: string | undefined) => (isUuid(value) ? value : undefined);

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const { overview, ctx } = await requirePage();
  // A saved view (slice 2f, SV-4): the address, else the view the list opens with.
  const shown = await pageView(ctx, 'accounts', raw, overview.session.activeUnitId ?? null);
  const one = shown.one;
  const query = {
    filter: FILTERS.find((f) => f === one('filter')) ?? ('ALL' as const),
    roleId: uuid(one('roleId')),
    unitId: uuid(one('unitId')),
    q: one('q')?.slice(0, 100),
    sort: sortParam(one('sort'), ACCOUNT_SORTS),
    ...pagingOf(one),
  };
  const list = await orNotFound(() => listAccounts(ctx, query));
  return (
    <UsersList
      list={JSON.parse(JSON.stringify(list))}
      query={{ ...query, view: shown.view?.id, columns: shown.columns ? columnsParam(shown.columns) : undefined }}
      supportTab={holdsGroupRight(overview, SUPPORT_RIGHT)}
      columns={shown.columns}
      unitId={overview.session.activeUnitId ?? null}
    />
  );
}
