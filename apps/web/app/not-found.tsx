// "Not found" for an address outside the signed-in area (no menu to keep here).
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';

export default async function NotFound() {
  const t = await getTranslations('errors');
  return (
    <main className="mx-auto flex min-h-dvh max-w-[28rem] flex-col justify-center gap-3 p-6">
      <h1 className="text-2xl font-semibold">{t('page-not-found')}</h1>
      <p className="text-fg-muted">{t('page-not-found-text')}</p>
      <Link href="/" className="self-start text-sm font-medium text-fg-brand underline underline-offset-4">
        {t('to-home')}
      </Link>
    </main>
  );
}
