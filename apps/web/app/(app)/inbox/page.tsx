// COM-07 Info Board (/inbox, slice 2b): the person's messages. Reached from the top bar's icon; every
// signed-in person has one, so it is not a page of the menu list.
import { infoBoard } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { pageContext, requirePageSession } from '@/server/session';
import { InfoBoardView } from './info-board';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('inbox');
  return { title: `${t('title')} · ELISAPART` };
}

export default async function Page() {
  const { session, overview } = await requirePageSession();
  const board = await infoBoard(await pageContext(session));
  return <InfoBoardView board={JSON.parse(JSON.stringify(board))} viewing={Boolean(overview.viewAs)} />;
}
