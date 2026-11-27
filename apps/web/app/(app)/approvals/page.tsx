// COM-13 My Approvals (/approvals): what waits for the person's decision; `?open=<id>` opens one (COM-14),
// as the message about it does.
import { APPROVAL_SOURCE_KEYS, listApprovals } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { ApprovalsList } from './approvals-list';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('approvals')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : undefined);
  const { ctx } = await requirePage();
  const source = APPROVAL_SOURCE_KEYS.find((key) => key === one('source')) ?? null;
  const list = await orNotFound(() => listApprovals(ctx, { source }));
  return <ApprovalsList initial={JSON.parse(JSON.stringify(list))} source={source} open={one('open') ?? null} />;
}
