// "Not found" inside the portal (COM-23, rule EP-1): an address that does not exist, or a single record
// this account may not open; the page never says which. The menu around it stays.
import { Search } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { ErrorState } from '@/components/errors/error-state';
import { buttonVariants } from '@/components/ui/button';

export default async function NotFound() {
  const t = await getTranslations('errors');
  const tCommon = await getTranslations('common');
  return (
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
  );
}
