'use client';
// The tab bar over the "Users & Rights" screens: SA-04 Users, SA-06 Roles & profiles, SA-22 Group
// structure and SA-25 Support access. Support access shows only to those who may open it.
import { useTranslations } from 'next-intl';
import { SectionTabs } from './section-tabs';

export type UsersTab = '/settings/users' | '/settings/roles' | '/settings/group' | '/settings/support';

export function UsersTabs({ current, support }: { current: UsersTab; support: boolean }) {
  const t = useTranslations('nav');
  const tabs = [
    { href: '/settings/users', label: t('users') },
    { href: '/settings/roles', label: t('roles-profiles') },
    { href: '/settings/group', label: t('group-structure') },
    ...(support ? [{ href: '/settings/support', label: t('support-access') }] : []),
  ];
  return <SectionTabs label={t('users-rights')} tabs={tabs} current={current} />;
}
