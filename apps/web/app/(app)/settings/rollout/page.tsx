// SA-17 Rollout & go-live (/settings/rollout): module rows × units, approvals, the go-live log.
import { buildAuthContext, rollout } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { requirePageSession } from '@/server/session';
import { Rollout } from './rollout';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('rollout-golive')} · ELISAPART` };
}

export default async function Page() {
  const { session } = await requirePageSession();
  const ctx = await buildAuthContext(session.userId, { sessionId: session.sessionId });
  const view = await orNotFound(() => rollout(ctx));
  return <Rollout initial={JSON.parse(JSON.stringify(view))} />;
}
