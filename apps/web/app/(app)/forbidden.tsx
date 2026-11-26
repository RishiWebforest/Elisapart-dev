// What a page of the menu shows when its guard refuses (COM-23, rules EP-1 and EP-2; `requirePage` in
// server/pages.ts answers 403 and the framework renders this file). The reason is worked out here from
// the address, by the same check the guard made: the module is off or not live for the person's hotel
// ("module not enabled"), or they hold no right for the section ("no access"). It names the section,
// never a record.
import { Inbox } from 'lucide-react';
import { accessToPath } from '@elisapart/core';
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { ErrorState } from '@/components/errors/error-state';
import { buttonVariants } from '@/components/ui/button';
import { pageLabel } from '@/lib/pages';
import { pageContext, requirePageSession } from '@/server/session';

export default async function Forbidden() {
  const t = await getTranslations('errors');
  const tNav = await getTranslations('nav');
  const tCommon = await getTranslations('common');
  const { session, overview, path } = await requirePageSession();
  const ctx = await pageContext(session);
  const units = overview.units ?? [];
  const result = await accessToPath(ctx, path, overview.session.activeUnitId ?? null);
  const label = pageLabel(result.entry);
  const section = label ? tNav(label as never) : null;
  const home = (
    <Link href="/" className={buttonVariants({ variant: 'outline', size: 'small' })}>
      {tCommon('go-to-home')}
    </Link>
  );
  if (result.access === 'module' && section) {
    const hotel = units.length === 1 ? units[0] : units.find((unit) => unit.id === overview.session.activeUnitId);
    return (
      <ErrorState
        heading={section}
        kind={t('module-not-enabled')}
        icon={Inbox}
        title={
          hotel
            ? t('module-not-enabled-for', { module: section, hotel: hotel.shortName })
            : t('module-not-enabled-plain', { module: section })
        }
        text={t(
          result.state === 'off' ? 'module-off-text' : result.state === 'pilot-closed' ? 'module-pilot-text' : 'module-not-live-text',
        )}
        action={home}
      />
    );
  }
  return (
    <ErrorState
      heading={t('no-access')}
      kind={t('error-403')}
      icon={Inbox}
      title={t('no-access-403')}
      text={section ? t('no-access-text', { section }) : t('no-access-plain')}
      action={home}
    />
  );
}
