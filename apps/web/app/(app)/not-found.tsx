// "Not found" inside the portal (COM-23): an address that does not exist, or a page or record this
// account may not open. The menu around it stays, so the person can go on.
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';

export default async function NotFound() {
  const t = await getTranslations('errors');
  return (
    <div className="flex max-w-[36rem] flex-col gap-3">
      <h1 className="text-2xl font-semibold">{t('page-not-found')}</h1>
      <p className="text-fg-muted">{t('page-not-found-text')}</p>
      <Link href="/" className="self-start text-sm font-medium text-fg-brand underline underline-offset-4">
        {t('to-home')}
      </Link>
    </div>
  );
}
