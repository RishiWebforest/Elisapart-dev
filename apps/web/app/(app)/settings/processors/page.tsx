// SA-28 Processor register (/settings/processors, slice 2h part 2; PR-1 to PR-6, decisions D-4, D-5): a
// tab of "Interfaces". Every outside service that receives personal data, with its purpose, its
// agreement and its privacy information.
import { INTERFACES, listProcessors } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { ProcessorsPage } from './processors-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('processors')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const { ctx } = await requirePage();
  const processors = await orNotFound(() => listProcessors(ctx));
  const open = typeof raw.open === 'string' ? raw.open : null;
  return (
    <ProcessorsPage
      key={open ?? 'list'}
      processors={JSON.parse(JSON.stringify(processors))}
      interfaceNames={Object.fromEntries(INTERFACES.map((entry) => [entry.key, entry.label]))}
      open={open}
      viewing={Boolean(ctx.viewAs)}
    />
  );
}
