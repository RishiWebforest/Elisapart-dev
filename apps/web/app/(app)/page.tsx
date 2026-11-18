// Home. The real start page (EMP-01, ADM-01) comes with the modules it shows (build step 11).
import { getTranslations } from 'next-intl/server';
import { requirePageSession } from '@/server/session';

export default async function Home() {
  const t = await getTranslations('shell');
  const { overview } = await requirePageSession();
  return (
    <div className="flex flex-col gap-2">
      <h1 className="text-2xl font-semibold">{t('welcome', { name: overview.user.displayName })}</h1>
      <p className="text-fg-muted">{t('home-coming-soon')}</p>
    </div>
  );
}
