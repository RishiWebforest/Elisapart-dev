// COM-20 My profile (/account, slice 2g part 1; PR-1 to PR-5, decision D-2): the account part, and since
// build step 3 the employee cards of who is an employee (E-16).
import { accountProfile, myEmployeeRecord, PAGES } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { redirect } from 'next/navigation';
import { offeredLanguages } from '@/i18n/languages';
import { pageContext, requirePageSession } from '@/server/session';
import { ProfilePage } from './profile-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('account');
  return { title: `${t('my-profile')} · ELISAPART` };
}

export default async function Page() {
  const { session, overview } = await requirePageSession();
  // One's own account is not part of a view of someone else's portal (SA-14, PR-5).
  if (session.viewAsSessionId) redirect('/settings/view-as');
  const ctx = await pageContext(session, { own: true });
  const profile = await accountProfile(session, ctx);
  const employee = await myEmployeeRecord(ctx);
  // As the account menu: the display filter only for who sees more than the areas.
  const mayFilter = (overview.menu ?? []).some((key) => {
    const page = PAGES.find((entry) => entry.key === key);
    return page !== undefined && page.section !== 'areas';
  });
  return (
    <ProfilePage
      profile={JSON.parse(JSON.stringify(profile))}
      languages={await offeredLanguages()}
      units={(overview.units ?? []).map((unit) => ({ id: unit.id, shortName: unit.shortName }))}
      mayFilter={mayFilter}
      employee={employee ? JSON.parse(JSON.stringify(employee)) : null}
    />
  );
}
