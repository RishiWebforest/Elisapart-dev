// SA-04 Users & accounts (/settings/users): the accounts the person may see, filtered by the address.
import { listAccounts, type AccountFilter } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { holdsGroupRight, pageContext, requirePageSession, SUPPORT_RIGHT } from '@/server/session';
import { UsersList } from './users-list';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('system');
  return { title: `${t('users-accounts')} · ELISAPART` };
}

const FILTERS: readonly AccountFilter[] = ['ALL', 'EXTERNAL', 'DEACTIVATED', 'SUPPORT'];
const uuid = (value: string | undefined) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : undefined);
  const query = {
    filter: FILTERS.find((f) => f === one('filter')) ?? ('ALL' as const),
    roleId: uuid(one('roleId')),
    unitId: uuid(one('unitId')),
    q: one('q')?.slice(0, 100),
    page: Math.max(1, Number.parseInt(one('page') ?? '1', 10) || 1),
    limit: 25,
  };
  const { session, overview } = await requirePageSession();
  const ctx = await pageContext(session);
  const list = await orNotFound(() => listAccounts(ctx, query));
  return <UsersList list={JSON.parse(JSON.stringify(list))} query={query} supportTab={holdsGroupRight(overview, SUPPORT_RIGHT)} />;
}
