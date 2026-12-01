'use client';
// ADM-19 Employees. States: base, multi-hotel (several hotels in the last column), deactivated
// ("show deactivated"), exit scheduled, new employee. The filters live in the address, so a filtered
// list can be linked and reloaded. Build step 3: the working-time model of today as a column.
import type { EmployeeList, EmployeeRow } from '@elisapart/core';
import { ChevronRight, Contact, Plus, SearchX } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { ClickableRow, RowArrow } from '@/components/admin/clickable-row';
import { Badge, type BadgeTone } from '@/components/admin/badge';
import { checkClass, noErrors, selectClass, SheetFooter } from '@/components/admin/form';
import { ListEmpty } from '@/components/admin/list-empty';
import { ListToolbar, stickyHeadClass } from '@/components/admin/list-toolbar';
import { PageHeader } from '@/components/admin/page-header';
import { Pagination } from '@/components/admin/pagination';
import { Panel } from '@/components/admin/panel';
import { SectionTabs } from '@/components/admin/section-tabs';
import { SortHeading, SortSelect } from '@/components/admin/sort';
import { ValuePickerField } from '@/components/masterdata/value-picker';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-field';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import type { FormErrors, Say } from '@/lib/admin-errors';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { todayInBerlin } from '@/lib/format';
import { hrErrors } from '@/lib/hr-errors';
import { newId } from '@/lib/ids';
import { setPaging } from '@/lib/paging';
import { useUnitDepartments } from './use-unit-departments';
import { ViewButton } from '@/components/views/views-sheet';
import type { ViewSettings } from '@elisapart/core';

/** The columns after the name (COM-19: ordered and hidden by a saved view). */
const EMPLOYEE_COLUMNS = ['department', 'function', 'model', 'status', 'hotels'] as const;
type EmployeeColumn = (typeof EMPLOYEE_COLUMNS)[number];

interface Query {
  departmentId?: string;
  workingTimeModelId?: string;
  status?: EmployeeRow['status'];
  showDeactivated: boolean;
  q?: string;
  sort?: string;
  page: number;
  limit: number;
  /** The saved view shown (slice 2f), and the columns as the address carries them. */
  view?: string;
  columns?: string;
}

interface Hotel {
  id: string;
  shortName: string;
}

export const STATUS_TONE: Record<EmployeeRow['status'], BadgeTone> = {
  ACTIVE: 'success',
  ONBOARDING: 'info',
  EXIT_SCHEDULED: 'warning',
  DEACTIVATED: 'neutral',
};

/** The label of an employee status; shared with the record screen. */
export function useStatusLabel() {
  const t = useTranslations('employees');
  return (status: EmployeeRow['status']) =>
    status === 'ACTIVE'
      ? t('status-active')
      : status === 'ONBOARDING'
        ? t('status-onboarding')
        : status === 'EXIT_SCHEDULED'
          ? t('exit-scheduled')
          : t('deactivated');
}

export function EmployeesTabs({ current }: { current: 'employees' | 'departments' }) {
  const tCommon = useTranslations('common');
  const tPickers = useTranslations('pickers');
  const tabs = [
    { href: '/admin/employees', label: tCommon('employees') },
    { href: '/admin/employees?tab=departments', label: tPickers('departments') },
  ];
  return <SectionTabs label={tCommon('employees')} tabs={tabs} current={tabs[current === 'employees' ? 0 : 1]?.href ?? ''} />;
}

const blank = (number: string, unitId: string) => ({
  employeeNumber: number,
  firstName: '',
  lastName: '',
  email: '',
  phone: '',
  entryDate: todayInBerlin(),
  unitId,
  unitDepartmentId: '',
  // E-10: the function is picked from the list `employee-function`; the name is kept for the field.
  functionValueId: '',
  functionName: '',
});

export function EmployeesList({
  list,
  query,
  hotel,
  units,
  columns: savedColumns = null,
}: {
  list: EmployeeList;
  query: Query;
  hotel: Hotel | null;
  units: { id: string; shortName: string; type: string }[];
  columns?: { key: string; shown: boolean }[] | null;
}) {
  const t = useTranslations('employees');
  const tCommon = useTranslations('common');
  const tUsers = useTranslations('users');
  const tPick = useTranslations('pickers');
  const locale = useLocale();
  const router = useRouter();
  const statusLabel = useStatusLabel();
  const say: Say = (key, values) => t(key as never, values as never);
  const shared: Say = (key, values) => tUsers(key as never, values as never);
  const [search, setSearch] = useState(query.q ?? '');
  const [open, setOpen] = useState(false);
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(() => blank(list.suggestedNumber ?? '', hotel?.id ?? units[0]?.id ?? ''));

  const { total, page, limit } = list.pagination;

  function urlOf(change: Partial<Query>) {
    const next = { ...query, page: 1, ...change };
    const params = new URLSearchParams();
    if (next.departmentId) params.set('departmentId', next.departmentId);
    if (next.workingTimeModelId) params.set('workingTimeModelId', next.workingTimeModelId);
    if (next.status) params.set('status', next.status);
    if (next.showDeactivated) params.set('showDeactivated', 'true');
    if (next.q) params.set('q', next.q);
    if (next.sort && next.sort !== 'name') params.set('sort', next.sort);
    if (next.columns) params.set('columns', next.columns);
    if (next.view) params.set('view', next.view);
    const suffix = setPaging(params, next.page, next.limit).toString();
    return suffix ? `/admin/employees?${suffix}` : '/admin/employees';
  }
  /** A saved view as this list's address (SV-4). */
  const viewHref = (settings: ViewSettings, viewId: string | null) =>
    urlOf({
      departmentId: settings.filters.departmentId,
      workingTimeModelId: settings.filters.workingTimeModelId,
      status: settings.filters.status as Query['status'],
      showDeactivated: settings.filters.showDeactivated === 'true',
      q: undefined,
      sort: settings.sort ?? undefined,
      limit: settings.limit ?? 25,
      columns: settings.columns ? settings.columns.map((column) => `${column.shown ? '' : '-'}${column.key}`).join(',') : undefined,
      view: viewId ?? undefined,
    });
  // A view saved before a column existed (the model came with step 3) gets the new column at the end, shown,
  // so saving it again keeps every column of the list once.
  const columns = savedColumns
    ? [...savedColumns, ...EMPLOYEE_COLUMNS.filter((key) => !savedColumns.some((c) => c.key === key)).map((key) => ({ key, shown: true }))]
    : null;
  const order = (columns ?? EMPLOYEE_COLUMNS.map((key) => ({ key, shown: true })))
    .filter((column) => column.shown)
    .map((column) => column.key as EmployeeColumn);
  const go = (change: Partial<Query>) => router.push(urlOf(change));
  const filtered = Boolean(query.q || query.departmentId || query.workingTimeModelId || query.status || query.showDeactivated);
  const resetFilters = () => {
    setSearch('');
    go({ q: undefined, departmentId: undefined, workingTimeModelId: undefined, status: undefined, showDeactivated: false });
  };

  // The departments the chosen hotel has, for the "new employee" form.
  const departments = useUnitDepartments(open ? form.unitId : '');
  const unitDepartmentId = departments?.some((d) => d.id === form.unitDepartmentId) ? form.unitDepartmentId : (departments?.[0]?.id ?? '');

  // UI rule U-8: the form starts fresh each time, in the hotel chosen in the top bar (the list stays
  // mounted when the hotel changes, so the values are set on opening, not once).
  function openForm() {
    setForm(blank(list.suggestedNumber ?? '', hotel?.id ?? units[0]?.id ?? ''));
    setErrors(noErrors);
    setOpen(true);
  }

  function close() {
    setOpen(false);
    setErrors(noErrors);
    setBusy(false);
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    // The function's name is for the field only; its id is what is sent.
    const values: Record<string, string> = { ...form, unitDepartmentId };
    delete values.functionName;
    for (const [name, value] of Object.entries(values)) if (!value.trim()) fields[name] = tUsers('required');
    if (form.email.trim() && !/^\S+@\S+\.\S+$/.test(form.email.trim())) fields.email = tUsers('email-invalid');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    setBusy(true);
    const id = newId();
    try {
      await api(`/admin/employees/${id}`, { method: 'PUT', body: values });
      router.push(`/admin/employees/${id}`);
    } catch (error) {
      setErrors(hrErrors(error, say, shared));
      setBusy(false);
    }
  }

  // Decision 17 (E-19): a person who also works in hotels the reader does not see reads "in n hotels".
  const hotelsOf = (row: EmployeeRow) =>
    row.hotelCount > row.hotels.length ? t('in-hotels', { count: row.hotelCount }) : row.hotels.map((h) => h.shortName).join(', ') || '—';
  const cellOf = (key: Exclude<EmployeeColumn, 'status'>, row: EmployeeRow) =>
    key === 'department'
      ? (row.departmentName ?? '—')
      : key === 'function'
        ? (row.functionTitle ?? '—')
        : key === 'model'
          ? (locale === 'en' && row.workingTimeModelEn) || row.workingTimeModel || '—'
          : hotelsOf(row);
  const text = (name: keyof typeof form, label: string, type = 'text') => (
    <Field label={`${label} *`} htmlFor={`emp-${name}`} error={errors.fields[name]}>
      {type === 'date' ? (
        <DateField
          id={`emp-${name}`}
          value={form[name]}
          invalid={Boolean(errors.fields[name])}
          onChange={(value) => setForm({ ...form, [name]: value })}
        />
      ) : (
        <Input
          id={`emp-${name}`}
          type={type}
          value={form[name]}
          invalid={Boolean(errors.fields[name])}
          onChange={(e) => setForm({ ...form, [name]: e.target.value })}
        />
      )}
    </Field>
  );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={tCommon('employees')}
        subtitle={t('subtitle', {
          active: list.counts.active,
          leaving: list.counts.exitScheduled,
          hotel: hotel?.shortName ?? t('all-hotels'),
        })}
        actions={
          list.may.create ? (
            <Button onClick={openForm}>
              <Plus aria-hidden />
              {t('new-employee')}
            </Button>
          ) : null
        }
      />
      <EmployeesTabs current="employees" />

      <ListToolbar>
        <form
          role="search"
          className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto_auto] md:items-center"
          onSubmit={(event) => {
            event.preventDefault();
            go({ q: search.trim() || undefined });
          }}
        >
          <Input
            type="search"
            aria-label={t('search-name-or-number')}
            placeholder={t('search-name-or-number')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            aria-label={t('filter-department')}
            className={selectClass}
            value={query.departmentId ?? ''}
            onChange={(e) => go({ departmentId: e.target.value || undefined })}
          >
            <option value="">{tCommon('all-departments')}</option>
            {list.departments.map((department) => (
              <option key={department.id} value={department.id}>
                {department.name}
              </option>
            ))}
          </select>
          {list.models.length > 0 ? (
            <select
              aria-label={t('filter-model')}
              className={selectClass}
              value={query.workingTimeModelId ?? ''}
              onChange={(e) => go({ workingTimeModelId: e.target.value || undefined })}
            >
              <option value="">{t('all-models')}</option>
              {list.models.map((model) => (
                <option key={model.id} value={model.id}>
                  {locale === 'en' && model.labelEn ? model.labelEn : model.label}
                </option>
              ))}
            </select>
          ) : null}
          <select
            aria-label={t('filter-status')}
            className={selectClass}
            value={query.status ?? ''}
            onChange={(e) => go({ status: (e.target.value || undefined) as Query['status'] })}
          >
            <option value="">{t('all-statuses')}</option>
            <option value="ACTIVE">{t('status-active')}</option>
            <option value="EXIT_SCHEDULED">{t('exit-scheduled')}</option>
            <option value="DEACTIVATED">{t('deactivated')}</option>
          </select>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className={checkClass}
              checked={query.showDeactivated}
              onChange={(e) => go({ showDeactivated: e.target.checked })}
            />
            {t('show-deactivated')}
          </label>
          <ViewButton
            listKey="employees"
            unitId={hotel?.id ?? null}
            current={{
              filters: {
                ...(query.status ? { status: query.status } : {}),
                ...(query.departmentId ? { departmentId: query.departmentId } : {}),
                ...(query.showDeactivated ? { showDeactivated: 'true' } : {}),
              },
              sort: query.sort ?? null,
              limit: query.limit,
              columns,
            }}
            currentViewId={query.view ?? null}
            columns={[
              { key: 'department', label: t('department') },
              { key: 'function', label: t('function') },
              { key: 'model', label: t('column-model') },
              { key: 'status', label: tCommon('status') },
              { key: 'hotels', label: t('hotels') },
            ]}
            sorts={[
              { name: 'name', label: tCommon('name') },
              { name: 'number', label: t('employee-number') },
              { name: 'status', label: tCommon('status') },
            ]}
            hrefFor={viewHref}
          />
          {/* U-9: the table's headings sort it; the phone's cards have none. */}
          <SortSelect
            className="md:hidden"
            sort={list.sort}
            columns={[
              { name: 'name', label: tCommon('name') },
              { name: 'number', label: t('employee-number') },
              { name: 'status', label: tCommon('status') },
            ]}
            onChange={(sort) => go({ sort })}
          />
        </form>
      </ListToolbar>

      <Panel>
        {list.items.length === 0 ? (
          <ListEmpty
            icon={filtered ? SearchX : Contact}
            title={t('none-found')}
            action={
              filtered ? (
                <Button variant="outline" size="small" onClick={resetFilters}>
                  {tCommon('reset-filters')}
                </Button>
              ) : undefined
            }
          />
        ) : null}
        <table className={cn('hidden w-full text-sm', list.items.length > 0 && 'md:table')}>
          <thead className={stickyHeadClass}>
            <tr>
              <SortHeading
                name="name"
                sort={list.sort}
                href={(sort) => urlOf({ sort })}
                also={{ name: 'number', label: t('number-short') }}
              >
                {t('employee')}
              </SortHeading>
              {order.map((key) =>
                key === 'status' ? (
                  <SortHeading key={key} name="status" sort={list.sort} href={(sort) => urlOf({ sort })}>
                    {tCommon('status')}
                  </SortHeading>
                ) : (
                  <th key={key} className="px-3 py-2 text-start font-medium">
                    {key === 'department'
                      ? t('department')
                      : key === 'function'
                        ? t('function')
                        : key === 'model'
                          ? t('column-model')
                          : t('hotels')}
                  </th>
                ),
              )}
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {list.items.map((row) => (
              <ClickableRow key={row.id} href={`/admin/employees/${row.id}`}>
                <td className="px-3 py-3">
                  <Link href={`/admin/employees/${row.id}`} className="font-medium text-fg-brand hover:underline">
                    {row.firstName} {row.lastName}
                  </Link>
                  <span className="text-fg-muted"> · {row.employeeNumber}</span>
                </td>
                {order.map((key) =>
                  key === 'status' ? (
                    <td key={key} className="px-3 py-3">
                      <Badge tone={STATUS_TONE[row.status]}>{statusLabel(row.status)}</Badge>
                    </td>
                  ) : (
                    <td key={key} className="px-3 py-3 text-fg-muted">
                      {cellOf(key, row)}
                    </td>
                  ),
                )}
                <RowArrow />
              </ClickableRow>
            ))}
          </tbody>
        </table>
        <ul className="flex flex-col gap-2 empty:hidden md:hidden">
          {list.items.map((row) => (
            <li key={row.id}>
              <Link href={`/admin/employees/${row.id}`} className="flex items-center gap-3 rounded-md border border-border px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">
                    {row.firstName} {row.lastName} <span className="font-normal text-fg-muted">· {row.employeeNumber}</span>
                  </p>
                  {/* COM-19: on the phone the column order sets the lines of the card; hidden columns are missing. */}
                  <p className="truncate text-xs text-fg-muted">
                    {order
                      .filter((key) => key !== 'status')
                      .map((key) => cellOf(key, row))
                      .join(' · ')}
                  </p>
                </div>
                {order.includes('status') ? <Badge tone={STATUS_TONE[row.status]}>{statusLabel(row.status)}</Badge> : null}
                <ChevronRight aria-hidden className="size-4 text-fg-muted rtl:rotate-180" />
              </Link>
            </li>
          ))}
        </ul>
        <Pagination page={page} limit={limit} total={total} hrefFor={(p, l) => urlOf({ page: p, limit: l })} />
      </Panel>
      <p className="text-xs text-fg-muted">{t('one-account-per-person-for')}</p>

      <Sheet
        open={open}
        onClose={close}
        title={t('new-employee')}
        subtitle={t('new-subtitle')}
        closeLabel={tUsers('close')}
        onSubmit={create}
        footer={<SheetFooter onClose={close} busy={busy || departments?.length === 0} label={t('create')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        {text('firstName', t('first-name'))}
        {text('lastName', t('last-name'))}
        {text('employeeNumber', t('number'))}
        {text('email', t('email'), 'email')}
        {text('phone', t('phone'), 'tel')}
        {text('entryDate', t('entry-date'), 'date')}
        {units.length > 1 ? (
          <Field label={`${t('home-hotel')} *`} htmlFor="emp-unitId" error={errors.fields.unitId}>
            <select
              id="emp-unitId"
              className={selectClass}
              value={form.unitId}
              onChange={(e) => setForm({ ...form, unitId: e.target.value, functionValueId: '', functionName: '' })}
            >
              {units.map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.shortName}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        {departments?.length === 0 ? (
          <Alert tone="warning" title={t('no-departments-in-hotel')} />
        ) : (
          <Field label={`${t('department')} *`} htmlFor="emp-unitDepartmentId" error={errors.fields.unitDepartmentId}>
            <select
              id="emp-unitDepartmentId"
              className={selectClass}
              value={unitDepartmentId}
              disabled={departments === null}
              onChange={(e) => setForm({ ...form, unitDepartmentId: e.target.value })}
            >
              {(departments ?? []).map((department) => (
                <option key={department.id} value={department.id}>
                  {department.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label={`${t('function')} *`} htmlFor="emp-function" error={errors.fields.functionValueId}>
          <ValuePickerField
            id="emp-function"
            listKey="employee-function"
            unitId={form.unitId}
            title={tPick('choose-function')}
            value={form.functionValueId ? { id: form.functionValueId, label: form.functionName } : null}
            invalid={Boolean(errors.fields.functionValueId)}
            onChange={(item) => setForm({ ...form, functionValueId: item?.id ?? '', functionName: item?.label ?? '' })}
          />
        </Field>
      </Sheet>
    </div>
  );
}
