'use client';
// COM-20 My profile (slice 2g part 1; PR-1 to PR-5, decision D-2). The account card is read only: name,
// e-mail and roles are changed by the central administration. The settings apply at once, as in the
// account menu, and are saved with the account: language, appearance, larger text, start hotel (two or
// more hotels only) and display filter. The employee cards (step 3) are in `my-employee.tsx`.
import type { AccountProfile, EmployeeDetail } from '@elisapart/core';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { selectClass } from '@/components/admin/form';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { Switch } from '@/components/admin/switch';
import { Alert } from '@/components/ui/alert';
import { Field } from '@/components/ui/label';
import type { OfferedLanguage } from '@/i18n/locales';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { textIn } from '@/lib/text-in';
import { MyEmployee } from './my-employee';

type Preferences = AccountProfile['preferences'];

export function ProfilePage({
  profile,
  languages,
  units,
  mayFilter,
  employee,
}: {
  profile: AccountProfile;
  languages: OfferedLanguage[];
  units: { id: string; shortName: string }[];
  mayFilter: boolean;
  employee: EmployeeDetail | null;
}) {
  const t = useTranslations('account');
  const tShell = useTranslations('shell');
  const locale = useLocale();
  const router = useRouter();
  const [preferences, setPreferences] = useState<Preferences>(profile.preferences);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState(false);

  /** Saves one setting; a language or display filter reloads the page, the others show at once. */
  async function save(change: Partial<Preferences>, after?: () => void) {
    const before = preferences;
    setPreferences({ ...preferences, ...change });
    setSaved(false);
    setProblem(false);
    try {
      await api('/account/preferences', { method: 'PATCH', body: change });
      setSaved(true);
      after?.();
    } catch {
      setPreferences(before);
      setProblem(true);
    }
  }

  const root = () => document.documentElement;
  const startValue = preferences.startAllHotels ? 'all' : (preferences.defaultUnitId ?? 'all');
  const scopeOf = (role: AccountProfile['roles'][number]) =>
    role.unit ?? role.unitGroup ?? (role.scope === 'GROUP_WIDE' ? t('scope-group') : t('scope-all-hotels'));

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader
        title={t('my-profile')}
        subtitle={profile.organisationName ? `${profile.displayName} · ${profile.organisationName}` : profile.displayName}
      />
      {saved ? <Alert tone="success" title={t('saved')} /> : null}
      {problem ? <Alert tone="danger" title={t('save-failed')} /> : null}

      <Panel title={t('account-card')}>
        <p className="text-sm text-fg-muted">{t('account-read-only')}</p>
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[12rem_1fr]">
          <dt className="text-fg-muted">{t('name')}</dt>
          <dd>
            {profile.firstName} {profile.lastName}
          </dd>
          <dt className="text-fg-muted">{t('email')}</dt>
          <dd className="break-all">{profile.email}</dd>
          {profile.organisationName ? (
            <>
              <dt className="text-fg-muted">{t('organisation')}</dt>
              <dd>{profile.organisationName}</dd>
            </>
          ) : null}
          <dt className="text-fg-muted">{t('roles')}</dt>
          <dd>
            {profile.roles.length === 0 ? (
              '–'
            ) : (
              <ul className="flex flex-col gap-1">
                {profile.roles.map((role, index) => (
                  <li key={`${role.role.key}-${index}`}>
                    {textIn(role.role.name, locale)} · {scopeOf(role)}
                  </li>
                ))}
              </ul>
            )}
          </dd>
          <dt className="text-fg-muted">{t('account-since')}</dt>
          <dd>{formatDate(new Date(profile.createdAt))}</dd>
        </dl>
      </Panel>

      <Panel title={t('settings')}>
        <div className="flex flex-col gap-4">
          <Field label={t('language')} htmlFor="profile-language">
            <select
              id="profile-language"
              className={selectClass}
              value={preferences.locale}
              onChange={(e) => void save({ locale: e.target.value }, () => window.location.reload())}
            >
              {languages.map((language) => (
                <option key={language.code} value={language.code} lang={language.code}>
                  {language.nativeName}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('appearance')} htmlFor="profile-theme">
            <select
              id="profile-theme"
              className={selectClass}
              value={preferences.theme}
              onChange={(e) => {
                const theme = e.target.value as 'SYSTEM' | 'LIGHT' | 'DARK';
                void save({ theme }, () => {
                  if (theme === 'SYSTEM') delete root().dataset.theme;
                  else root().dataset.theme = theme.toLowerCase();
                  router.refresh();
                });
              }}
            >
              <option value="SYSTEM">{tShell('theme-system')}</option>
              <option value="LIGHT">{tShell('theme-light')}</option>
              <option value="DARK">{tShell('theme-dark')}</option>
            </select>
          </Field>
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium" id="profile-larger-text">
                {t('larger-text')}
              </p>
              <p className="text-xs text-fg-muted">{t('larger-text-note')}</p>
            </div>
            <Switch
              checked={preferences.largeText}
              label={t('larger-text')}
              onChange={(largeText) =>
                void save({ largeText }, () => {
                  if (largeText) root().dataset.text = 'large';
                  else delete root().dataset.text;
                })
              }
            />
          </div>
          {units.length >= 2 ? (
            <Field label={t('default-hotel-at-start')} htmlFor="profile-start" hint={t('start-hotel-note')}>
              <select
                id="profile-start"
                className={selectClass}
                value={startValue}
                onChange={(e) =>
                  void save(
                    e.target.value === 'all'
                      ? { startAllHotels: true, defaultUnitId: null }
                      : { startAllHotels: false, defaultUnitId: e.target.value },
                  )
                }
              >
                <option value="all">{t('all-hotels')}</option>
                {units.map((unit) => (
                  <option key={unit.id} value={unit.id}>
                    {unit.shortName}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          {mayFilter ? (
            <Field label={tShell('display-filter')} htmlFor="profile-filter" hint={tShell('display-filter-note')}>
              <select
                id="profile-filter"
                className={selectClass}
                value={preferences.displayFilter === 'PERSONAL' ? 'PERSONAL' : 'ADMIN'}
                onChange={(e) => void save({ displayFilter: e.target.value as 'PERSONAL' | 'ADMIN' }, () => window.location.reload())}
              >
                <option value="PERSONAL">{tShell('filter-personal')}</option>
                <option value="ADMIN">{tShell('filter-admin')}</option>
              </select>
            </Field>
          ) : null}
        </div>
      </Panel>
      {employee ? <MyEmployee employee={employee} /> : null}
    </div>
  );
}
