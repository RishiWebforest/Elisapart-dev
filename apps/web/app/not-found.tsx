// "Not found" for an address that belongs to no part of the portal (COM-23). The frame of the
// signed-in area is not around it (the address is outside it), so the designed block stands alone;
// a missing record inside the portal shows the same block within the menu (app/(app)/not-found.tsx).
import { Search } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { ErrorState } from '@/components/errors/error-state';
import { buttonVariants } from '@/components/ui/button';

export default async function NotFound() {
  const t = await getTranslations('errors');
  const tCommon = await getTranslations('common');
  return (
    <main className="mx-auto flex min-h-dvh max-w-[40rem] flex-col justify-center p-6">
      <ErrorState
        heading={t('page-not-found')}
        kind={t('error-404')}
        icon={Search}
        title={t('page-not-found-404')}
        text={t('page-not-found-text')}
        action={
          <Link href="/" className={buttonVariants({ variant: 'outline', size: 'small' })}>
            {tCommon('go-to-home')}
          </Link>
        }
      />
    </main>
  );
}
