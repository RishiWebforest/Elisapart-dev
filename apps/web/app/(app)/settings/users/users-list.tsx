'use client';
// SA-04 Users & accounts. States: base, external accounts, deactivated, support accounts, create
// external account, create user (decision D-6). The filters live in the address, so a filtered list
// can be linked and reloaded. Nobody sees a password here.
import type { AccountList, AccountRow } from '@elisapart/core';
import { ChevronRight, Plus, SearchX, Users } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { ClickableRow, RowArrow } from '@/components/admin/clickable-row';
import { useRecent, useRoleName } from '@/components/admin/access';
import { Badge, type BadgeTone } from '@/components/admin/badge';
import { ListEmpty } from '@/components/admin/list-empty';
import { ListToolbar, stickyHeadClass } from '@/components/admin/list-toolbar';
import { PageHeader } from '@/components/admin/page-header';
import { Pagination } from '@/components/admin/pagination';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { useStepUp } from '@/components/admin/step-up';
import { UsersTabs } from '@/components/admin/users-tabs';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { userErrors, type FormErrors, type Say } from '@/lib/admin-errors';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDateTime } from '@/lib/format';
import { newId } from '@/lib/ids';
import { setPaging } from '@/lib/paging';
import { SortHeading, SortSelect } from '@/components/admin/sort';
import { ViewButton } from '@/components/views/views-sheet';
import type { ViewSettings } from '@elisapart/core';

interface Query {
  filter: 'ALL' | 'EXTERNAL' | 'DEACTIVATED' | 'SUPPORT';
  roleId?: string;
  unitId?: string;
  q?: string;
  sort?: string;
  page: number;
  limit: number;
  /** The saved view shown (slice 2f), and the columns as the address carries them. */
  view?: string;
  columns?: string;
}

type InternalKind = 'INTERNAL' | 'OWNER_INVESTOR' | 'SUPPORT';
type Reach = 'UNITS' | 'ALL_HOTELS' | 'GROUP_WIDE';

const BADGE: Record<AccountRow['badge'], BadgeTone> = {
  ACTIVE: 'success',
  INVITED: 'warning',
  DEACTIVATED: 'neutral',
  TIME_LIMITED: 'info',
  NO_ACCESS: 'neutral',
};

const selectClass = 'h-11 w-full rounded-sm border border-border-control bg-surface px-3 text-sm md:h-[var(--control-height)]';
const emptyErrors: FormErrors = { fields: {} };

const blankExternal = {
  kind: 'PAYROLL_OFFICE' as 'PAYROLL_OFFICE' | 'TAX_OFFICE',
  office: '',
  firstName: '',
  lastName: '',
  email: '',
  units: [] as string[],
};
const blankUser = {
  kind: 'INTERNAL' as InternalKind,
  firstName: '',
  lastName: '',
  email: '',
  roleId: '',
  reach: 'UNITS' as Reach,
  units: [] as string[],
  reason: '',
};

/** The columns of the table after the name (COM-19: ordered and hidden by a saved view). */
const USER_COLUMNS = ['role', 'units', 'signin', 'status', 'lastSignIn'] as const;
type UserColumn = (typeof USER_COLUMNS)[number];

export function UsersList({
  list,
  query,
  supportTab,
  columns = null,
  unitId = null,
}: {
  list: AccountList;
  query: Query;
  supportTab: boolean;
  columns?: { key: string; shown: boolean }[] | null;
  unitId?: string | null;
}) {
  const t = useTranslations('users');
  const tSystem = useTranslations('system');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const roleName = useRoleName();
  const recent = useRecent();
  const say: Say = (key, values) => t(key as never, values as never);
  const { guarded, dialog: stepUpDialog } = useStepUp();
  const [search, setSearch] = useState(query.q ?? '');
  const [sheet, setSheet] = useState<null | 'external' | 'user'>(null);
  const [errors, setErrors] = useState<FormErrors>(emptyErrors);
  const [busy, setBusy] = useState(false);
  const [external, setExternal] = useState(blankExternal);
  const [user, setUser] = useState(blankUser);

  const { total, page, limit } = list.pagination;
  const order = (columns ?? USER_COLUMNS.map((key) => ({ key, shown: true })))
    .filter((column) => column.shown)
    .map((column) => column.key as UserColumn);

  function urlOf(change: Partial<Query>) {
    const next = { ...query, page: 1, ...change };
    const params = new URLSearchParams();
    if (next.filter !== 'ALL') params.set('filter', next.filter);
    if (next.roleId) params.set('roleId', next.roleId);
    if (next.unitId) params.set('unitId', next.unitId);
    if (next.q) params.set('q', next.q);
    if (next.sort && next.sort !== 'name') params.set('sort', next.sort);
    if (next.columns) params.set('columns', next.columns);
    if (next.view) params.set('view', next.view);
    const suffix = setPaging(params, next.page, next.limit).toString();
    return suffix ? `/settings/users?${suffix}` : '/settings/users';
  }
  /** A saved view as this list's address (SV-4). */
  const viewHref = (settings: ViewSettings, viewId: string | null) =>
    urlOf({
      filter: (settings.filters.filter as Query['filter'] | undefined) ?? 'ALL',
      roleId: settings.filters.roleId,
      unitId: undefined,
      q: undefined,
      sort: settings.sort ?? undefined,
      limit: settings.limit ?? 25,
      columns: settings.columns ? settings.columns.map((column) => `${column.shown ? '' : '-'}${column.key}`).join(',') : undefined,
      view: viewId ?? undefined,
    });
  const go = (change: Partial<Query>) => router.push(urlOf(change));
  const filtered = Boolean(query.q || query.roleId || query.unitId || query.filter !== 'ALL');
  const resetFilters = () => {
    setSearch('');
    go({ q: undefined, roleId: undefined, unitId: undefined, filter: 'ALL' });
  };

  const unitsOf = (account: AccountRow) => {
    const names = new Set<string>();
    for (const role of account.roles) {
      if (role.scopeType === 'GROUP_WIDE') names.add(t('scope-group'));
      else if (role.scopeType === 'ALL_HOTELS') names.add(t('scope-all-hotels'));
      else if (role.unit) names.add(role.unit.shortName);
    }
    return [...names].join(', ') || '—';
  };
  const rolesOf = (account: AccountRow) => {
    if (account.kind === 'SUPPORT' && account.roles.length === 0) return t('kind-support');
    return [...new Set(account.roles.map((role) => roleName({ key: role.roleKey, name: role.roleName }, false)))].join(', ') || '—';
  };
  const signInOf = (account: AccountRow) =>
    account.signIn === 'NONE' ? '—' : t(`signin-${account.signIn.toLowerCase().replace('_', '-')}` as 'signin-passkey');
  const badgeOf = (account: AccountRow) => t(`badge-${account.badge.toLowerCase().replace('_', '-')}` as 'badge-active');
  /** The text of a column, for the table and the phone's card lines. */
  const textOf = (account: AccountRow, key: UserColumn): string =>
    key === 'role'
      ? rolesOf(account)
      : key === 'units'
        ? unitsOf(account)
        : key === 'signin'
          ? signInOf(account)
          : key === 'lastSignIn'
            ? recent(account.lastLoginAt)
            : badgeOf(account);

  // UI rule U-8: a create form starts fresh each time it is opened.
  function openSheet(which: 'external' | 'user') {
    setExternal(blankExternal);
    setUser(blankUser);
    setErrors(emptyErrors);
    setSheet(which);
  }

  function closeSheet() {
    setSheet(null);
    setErrors(emptyErrors);
    setBusy(false);
  }

  const required = (fields: Record<string, string>, values: Record<string, string>) => {
    for (const [name, value] of Object.entries(values)) if (!value.trim()) fields[name] = t('required');
    if (values.email?.trim() && !/^\S+@\S+\.\S+$/.test(values.email.trim())) fields.email = t('email-invalid');
  };

  async function create(body: Record<string, unknown>) {
    setBusy(true);
    const id = newId();
    await guarded(
      async () => {
        await api(`/admin/users/${id}`, { method: 'PUT', body });
        router.push(`/settings/users/${id}/rights`);
      },
      (error) => {
        setErrors(userErrors(error, say));
        setBusy(false);
      },
      () => setBusy(false),
    );
  }

  function createExternal(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    required(fields, { office: external.office, firstName: external.firstName, lastName: external.lastName, email: external.email });
    if (external.units.length === 0) fields.units = t('choose-unit');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    const roleId = list.roles.find((r) => r.key === (external.kind === 'PAYROLL_OFFICE' ? 'PO' : 'TO'))?.id;
    void create({
      kind: external.kind,
      email: external.email.trim(),
      firstName: external.firstName.trim(),
      lastName: external.lastName.trim(),
      organisationName: external.office.trim(),
      assignments: external.units.map((unitId) => ({ id: newId(), roleId, scopeType: 'UNIT', scopeUnitId: unitId })),
    });
  }

  const rolesFor = (kind: InternalKind) => list.roles.filter((r) => r.active && r.allowedAccountKinds.includes(kind));
  const chosenRole = list.roles.find((r) => r.id === user.roleId);

  function createUser(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    required(fields, { firstName: user.firstName, lastName: user.lastName, email: user.email });
    const needsRole = user.kind !== 'SUPPORT';
    if (needsRole && !user.roleId) fields.roleId = t('required');
    if (needsRole && user.reach === 'UNITS' && user.units.length === 0) fields.units = t('choose-unit');
    if (needsRole && user.reach !== 'UNITS' && !user.reason.trim()) fields.reason = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    const assignments = !needsRole
      ? []
      : user.reach === 'UNITS'
        ? user.units.map((unitId) => ({ id: newId(), roleId: user.roleId, scopeType: 'UNIT', scopeUnitId: unitId }))
        : [{ id: newId(), roleId: user.roleId, scopeType: user.reach, reason: user.reason.trim() }];
    void create({
      kind: user.kind,
      email: user.email.trim(),
      firstName: user.firstName.trim(),
      lastName: user.lastName.trim(),
      assignments,
    });
  }

  const toggle = (units: string[], id: string) => (units.includes(id) ? units.filter((u) => u !== id) : [...units, id]);
  const supportActive = list.accounts.filter((a) => a.badge === 'TIME_LIMITED');

  const unitChecks = (chosen: string[], onChange: (units: string[]) => void, error?: string) => (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">{`${tSystem('units')} *`}</legend>
      {list.units.map((unit) => (
        <label key={unit.id} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-[var(--color-primary)]"
            checked={chosen.includes(unit.id)}
            onChange={() => onChange(toggle(chosen, unit.id))}
          />
          {unit.name}
        </label>
      ))}
      {error ? <p className="text-sm text-status-danger-fg">{error}</p> : null}
    </fieldset>
  );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={tSystem('users-accounts')}
        subtitle={t('accounts-subtitle', {
          accounts: list.totals.accounts,
          hotels: list.totals.hotels,
          central: list.totals.central ? 'yes' : 'no',
        })}
        actions={
          list.may.create ? (
            <>
              <Button variant="outline" onClick={() => openSheet('external')}>
                {tSystem('add-external-account')}
              </Button>
              <Button onClick={() => openSheet('user')}>
                <Plus aria-hidden />
                {tSystem('add-user')}
              </Button>
            </>
          ) : null
        }
      />
      <UsersTabs current="/settings/users" support={supportTab} />

      {query.filter === 'EXTERNAL' ? (
        <Alert tone="neutral" title={tSystem('external-accounts')}>
          {t('external-text')}
        </Alert>
      ) : null}
      {query.filter === 'DEACTIVATED' ? (
        <Alert tone="neutral" title={tSystem('deactivated-accounts')}>
          {t('deactivated-text')}
        </Alert>
      ) : null}
      {supportActive.map((account) => (
        <Alert key={account.id} tone="warning" title={tSystem('support-access-active')}>
          {t('support-active-text', {
            name: account.displayName,
            units: unitsOf(account),
            until: account.supportUntil ? formatDateTime(new Date(account.supportUntil)) : '—',
          })}
        </Alert>
      ))}

      <ListToolbar>
        <form
          role="search"
          className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]"
          onSubmit={(event) => {
            event.preventDefault();
            go({ q: search.trim() || undefined });
          }}
        >
          <Input
            type="search"
            aria-label={t('search-name-email')}
            placeholder={t('search-name-email')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            aria-label={t('filter-role')}
            className={selectClass}
            value={query.roleId ?? ''}
            onChange={(e) => go({ roleId: e.target.value || undefined })}
          >
            <option value="">{t('all-roles')}</option>
            {list.roles.map((role) => (
              <option key={role.id} value={role.id}>
                {roleName(role)}
              </option>
            ))}
          </select>
          <select
            aria-label={t('filter-unit')}
            className={selectClass}
            value={query.unitId ?? ''}
            onChange={(e) => go({ unitId: e.target.value || undefined })}
          >
            <option value="">{t('all-units')}</option>
            {list.units.map((unit) => (
              <option key={unit.id} value={unit.id}>
                {unit.shortName}
              </option>
            ))}
          </select>
          <select
            aria-label={t('filter-status')}
            className={selectClass}
            value={query.filter}
            onChange={(e) => go({ filter: e.target.value as Query['filter'] })}
          >
            <option value="ALL">{t('all-status')}</option>
            <option value="EXTERNAL">{tSystem('external-accounts')}</option>
            <option value="DEACTIVATED">{tSystem('deactivated-accounts')}</option>
            <option value="SUPPORT">{t('support-accounts')}</option>
          </select>
          <ViewButton
            listKey="accounts"
            unitId={unitId}
            current={{
              filters: { ...(query.filter !== 'ALL' ? { filter: query.filter } : {}), ...(query.roleId ? { roleId: query.roleId } : {}) },
              sort: query.sort ?? null,
              limit: query.limit,
              columns,
            }}
            currentViewId={query.view ?? null}
            columns={[
              { key: 'role', label: t('col-role') },
              { key: 'units', label: tSystem('units') },
              { key: 'signin', label: tSystem('signin') },
              { key: 'status', label: tCommon('status') },
              { key: 'lastSignIn', label: tSystem('last-signin') },
            ]}
            sorts={[
              { name: 'name', label: t('col-name') },
              { name: 'status', label: tCommon('status') },
              { name: 'lastSignIn', label: tSystem('last-signin') },
            ]}
            hrefFor={viewHref}
          />
          {/* U-9: the table's headings sort it; the phone's cards have none. */}
          <SortSelect
            className="md:hidden"
            sort={list.sort}
            columns={[
              { name: 'name', label: t('col-name') },
              { name: 'status', label: tCommon('status') },
              { name: 'lastSignIn', label: tSystem('last-signin') },
            ]}
            onChange={(sort) => go({ sort })}
          />
        </form>
      </ListToolbar>

      <Panel>
        {list.accounts.length === 0 ? (
          <ListEmpty
            icon={filtered ? SearchX : Users}
            title={t('no-accounts')}
            action={
              filtered ? (
                <Button variant="outline" size="small" onClick={resetFilters}>
                  {tCommon('reset-filters')}
                </Button>
              ) : undefined
            }
          />
        ) : null}
        <table className={cn('hidden w-full text-sm', list.accounts.length > 0 && 'md:table')}>
          <thead className={stickyHeadClass}>
            <tr>
              <SortHeading name="name" sort={list.sort} href={(sort) => urlOf({ sort })}>
                {t('col-name')}
              </SortHeading>
              {order.map((key) =>
                key === 'status' ? (
                  <SortHeading key={key} name="status" sort={list.sort} href={(sort) => urlOf({ sort })}>
                    {tCommon('status')}
                  </SortHeading>
                ) : key === 'lastSignIn' ? (
                  <SortHeading key={key} name="lastSignIn" sort={list.sort} href={(sort) => urlOf({ sort })}>
                    {tSystem('last-signin')}
                  </SortHeading>
                ) : (
                  <th key={key} className="px-3 py-2 text-start font-medium">
                    {key === 'role' ? t('col-role') : key === 'units' ? tSystem('units') : tSystem('signin')}
                  </th>
                ),
              )}
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {list.accounts.map((account) => (
              <ClickableRow key={account.id} href={`/settings/users/${account.id}/rights`}>
                <td className="px-3 py-3">
                  <Link href={`/settings/users/${account.id}/rights`} className="font-medium text-fg-brand hover:underline">
                    {account.displayName}
                  </Link>
                  {account.organisationName ? <p className="text-xs text-fg-muted">{account.organisationName}</p> : null}
                </td>
                {order.map((key) =>
                  key === 'status' ? (
                    <td key={key} className="px-3 py-3">
                      <Badge tone={BADGE[account.badge]}>{badgeOf(account)}</Badge>
                    </td>
                  ) : (
                    <td key={key} className="px-3 py-3 text-fg-muted">
                      {textOf(account, key)}
                    </td>
                  ),
                )}
                <RowArrow />
              </ClickableRow>
            ))}
          </tbody>
        </table>
        <ul className="flex flex-col gap-2 empty:hidden md:hidden">
          {list.accounts.map((account) => (
            <li key={account.id}>
              <Link
                href={`/settings/users/${account.id}/rights`}
                className="flex items-center gap-3 rounded-md border border-border px-4 py-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{account.displayName}</p>
                  {/* COM-19: on the phone the column order sets the lines of the card; hidden columns are missing. */}
                  <p className="truncate text-xs text-fg-muted">
                    {order
                      .filter((key) => key !== 'status')
                      .map((key) => textOf(account, key))
                      .join(' · ')}
                  </p>
                </div>
                {order.includes('status') ? <Badge tone={BADGE[account.badge]}>{badgeOf(account)}</Badge> : null}
                <ChevronRight aria-hidden className="size-4 text-fg-muted rtl:rotate-180" />
              </Link>
            </li>
          ))}
        </ul>
        <Pagination page={page} limit={limit} total={total} hrefFor={(p, l) => urlOf({ page: p, limit: l })} />
      </Panel>

      <p className="text-xs text-fg-muted">{tSystem('nobody-sees-passwords-not-even')}</p>

      <Sheet
        open={sheet === 'external'}
        onClose={closeSheet}
        title={tSystem('add-external-account')}
        subtitle={t('external-subtitle')}
        closeLabel={t('close')}
        onSubmit={createExternal}
        footer={
          <>
            <Button variant="outline" onClick={closeSheet}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {t('create-account')}
            </Button>
          </>
        }
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{`${tNav('workspace')} *`}</legend>
          {(['PAYROLL_OFFICE', 'TAX_OFFICE'] as const).map((kind) => (
            <label key={kind} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="workspace"
                className="size-4 accent-[var(--color-primary)]"
                checked={external.kind === kind}
                onChange={() => setExternal({ ...external, kind })}
              />
              {tSystem(kind === 'PAYROLL_OFFICE' ? 'payroll-office' : 'tax-office')}
            </label>
          ))}
        </fieldset>
        <Field label={`${tSystem('office')} *`} htmlFor="ext-office" error={errors.fields.office}>
          <Input
            id="ext-office"
            value={external.office}
            invalid={Boolean(errors.fields.office)}
            onChange={(e) => setExternal({ ...external, office: e.target.value })}
          />
        </Field>
        <Field label={`${t('field-first-name')} *`} htmlFor="ext-first" error={errors.fields.firstName}>
          <Input
            id="ext-first"
            autoComplete="off"
            value={external.firstName}
            invalid={Boolean(errors.fields.firstName)}
            onChange={(e) => setExternal({ ...external, firstName: e.target.value })}
          />
        </Field>
        <Field label={`${t('field-last-name')} *`} htmlFor="ext-last" error={errors.fields.lastName}>
          <Input
            id="ext-last"
            autoComplete="off"
            value={external.lastName}
            invalid={Boolean(errors.fields.lastName)}
            onChange={(e) => setExternal({ ...external, lastName: e.target.value })}
          />
        </Field>
        <Field label={`${t('field-email')} *`} htmlFor="ext-email" error={errors.fields.email} hint={t('email-hint')}>
          <Input
            id="ext-email"
            type="email"
            autoComplete="off"
            value={external.email}
            invalid={Boolean(errors.fields.email)}
            onChange={(e) => setExternal({ ...external, email: e.target.value })}
          />
        </Field>
        {unitChecks(external.units, (units) => setExternal({ ...external, units }), errors.fields.units ?? errors.fields.assignments)}
        <p className="text-xs text-fg-muted">{tSystem('external-accounts-see-only-their')}</p>
      </Sheet>

      <Sheet
        open={sheet === 'user'}
        onClose={closeSheet}
        title={tSystem('add-user')}
        subtitle={t('user-subtitle')}
        closeLabel={t('close')}
        onSubmit={createUser}
        footer={
          <>
            <Button variant="outline" onClick={closeSheet}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {t('create-account')}
            </Button>
          </>
        }
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        <Field label={`${t('field-kind')} *`} htmlFor="user-kind">
          <select
            id="user-kind"
            className={selectClass}
            value={user.kind}
            onChange={(e) => setUser({ ...user, kind: e.target.value as InternalKind, roleId: '', reach: 'UNITS' })}
          >
            <option value="INTERNAL">{t('kind-internal')}</option>
            <option value="OWNER_INVESTOR">{t('kind-owner-investor')}</option>
            <option value="SUPPORT">{t('kind-support')}</option>
          </select>
        </Field>
        <Field label={`${t('field-first-name')} *`} htmlFor="user-first" error={errors.fields.firstName}>
          <Input
            id="user-first"
            autoComplete="off"
            value={user.firstName}
            invalid={Boolean(errors.fields.firstName)}
            onChange={(e) => setUser({ ...user, firstName: e.target.value })}
          />
        </Field>
        <Field label={`${t('field-last-name')} *`} htmlFor="user-last" error={errors.fields.lastName}>
          <Input
            id="user-last"
            autoComplete="off"
            value={user.lastName}
            invalid={Boolean(errors.fields.lastName)}
            onChange={(e) => setUser({ ...user, lastName: e.target.value })}
          />
        </Field>
        <Field label={`${t('field-email')} *`} htmlFor="user-email" error={errors.fields.email} hint={t('email-hint')}>
          <Input
            id="user-email"
            type="email"
            autoComplete="off"
            value={user.email}
            invalid={Boolean(errors.fields.email)}
            onChange={(e) => setUser({ ...user, email: e.target.value })}
          />
        </Field>
        {user.kind === 'SUPPORT' ? (
          <p className="text-sm text-fg-muted">{t('support-hint')}</p>
        ) : (
          <>
            <Field label={`${t('field-first-role')} *`} htmlFor="user-role" error={errors.fields.roleId}>
              <select
                id="user-role"
                className={selectClass}
                value={user.roleId}
                onChange={(e) => setUser({ ...user, roleId: e.target.value, reach: 'UNITS' })}
              >
                <option value="">{t('choose')}</option>
                {rolesFor(user.kind).map((role) => (
                  <option key={role.id} value={role.id}>
                    {roleName(role)}
                  </option>
                ))}
              </select>
            </Field>
            {chosenRole?.allowsGroupScopes && list.may.allHotels ? (
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-sm font-medium">{t('field-reach')}</legend>
                {(['UNITS', 'ALL_HOTELS', 'GROUP_WIDE'] as const).map((reach) => (
                  <label key={reach} className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="reach"
                      className="size-4 accent-[var(--color-primary)]"
                      checked={user.reach === reach}
                      onChange={() => setUser({ ...user, reach })}
                    />
                    {reach === 'UNITS'
                      ? tSystem('selected-hotels')
                      : reach === 'ALL_HOTELS'
                        ? tSystem('all-current-and-future-hotels')
                        : t('reach-group')}
                  </label>
                ))}
              </fieldset>
            ) : null}
            {user.reach === 'UNITS' ? (
              unitChecks(user.units, (units) => setUser({ ...user, units }), errors.fields.units)
            ) : (
              <Field label={`${t('field-reason')} *`} htmlFor="user-reason" error={errors.fields.reason}>
                <Input
                  id="user-reason"
                  value={user.reason}
                  invalid={Boolean(errors.fields.reason)}
                  onChange={(e) => setUser({ ...user, reason: e.target.value })}
                />
              </Field>
            )}
          </>
        )}
        <p className="text-xs text-fg-muted">{t('create-user-note')}</p>
      </Sheet>
      {stepUpDialog}
    </div>
  );
}
