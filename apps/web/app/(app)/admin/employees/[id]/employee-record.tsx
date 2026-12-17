'use client';
// ADM-20 Employee record. States: base, exit scheduled, effective-dated future change, several
// hotels, edit master data, change department or function from a date, add hotel, end assignment,
// set or cancel exit, link account. Build step 3, part 1: working conditions, salary, bank details,
// changes made by the employee and the departments the person heads (`employee-conditions.tsx`).
import type {
  EmployeeAssignment,
  EmployeeDetail,
  LinkableAccount,
  Offboarding,
  Onboarding,
  PersonnelFile,
  PinCard,
  RepresentationPage,
} from '@elisapart/core';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge } from '@/components/admin/badge';
import { noErrors, selectClass, SheetFooter } from '@/components/admin/form';
import { PageHeader } from '@/components/admin/page-header';
import { SectionTabs } from '@/components/admin/section-tabs';
import { PersonnelDocuments } from '@/components/personnel/personnel-documents';
import { HistoryButton } from '@/components/history/history-panel';
import { FieldRow, Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-field';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { PickerField } from '@/components/ui/picker';
import { AssignPin } from '@/components/time/assign-pin';
import { ValuePickerField } from '@/components/masterdata/value-picker';
import type { FormErrors, Say } from '@/lib/admin-errors';
import { api, apiPage } from '@/lib/api';
import { dayBefore, formatDate, formatDay, todayInBerlin } from '@/lib/format';
import { hrErrors } from '@/lib/hr-errors';
import { newId } from '@/lib/ids';
import { STATUS_TONE, useStatusLabel } from '../employees-list';
import { useUnitDepartments } from '../use-unit-departments';
import { EmployeeConditions } from './employee-conditions';
import { OffboardingTab, OnboardingTab } from './employee-lifecycle';
import { RepresentationTab } from './employee-representation';

type SheetKind =
  | { kind: 'edit' }
  | { kind: 'change'; row: EmployeeAssignment }
  | { kind: 'add-hotel' }
  | { kind: 'end'; row: EmployeeAssignment }
  | { kind: 'exit' }
  | { kind: 'link' };

const masterOf = (e: EmployeeDetail) => ({
  employeeNumber: e.employeeNumber,
  firstName: e.firstName,
  lastName: e.lastName,
  email: e.email,
  phone: e.phone,
  addressStreet: e.addressStreet ?? '',
  addressPostalCode: e.addressPostalCode ?? '',
  addressCity: e.addressCity ?? '',
  entryDate: e.entryDate,
});

export function EmployeeRecord({
  employee,
  units,
  file,
  onboarding,
  offboarding,
  representation,
  pin,
}: {
  employee: EmployeeDetail;
  units: { id: string; shortName: string }[];
  /** Step 3, part 2: the personnel file, when its tab is open (ADM-21). */
  file?: PersonnelFile | null;
  /** Step 3, part 3: onboarding (ADM-22) and offboarding (ADM-23), when their tab is open. */
  onboarding?: Onboarding | null;
  offboarding?: Offboarding | null;
  /** ADM-24, when its tab is open. */
  representation?: RepresentationPage | null;
  /** Build step 6 (T-3): the clock-in PIN card; null when the reader gives no PINs in the person's hotels. */
  pin?: PinCard | null;
}) {
  const t = useTranslations('employeerecord');
  const tEmployees = useTranslations('employees');
  const tCommon = useTranslations('common');
  const tUsers = useTranslations('users');
  const router = useRouter();
  const statusLabel = useStatusLabel();
  const say: Say = (key, values) => tEmployees(key as never, values as never);
  const shared: Say = (key, values) => tUsers(key as never, values as never);
  const [sheet, setSheet] = useState<SheetKind | null>(null);
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [master, setMaster] = useState(() => masterOf(employee));
  // E-10: the function is a value of the list `employee-function`; its name is kept for the field.
  const [assignment, setAssignment] = useState({
    unitId: '',
    unitDepartmentId: '',
    functionValueId: '',
    functionName: '',
    date: todayInBerlin(),
  });
  const [exitDate, setExitDate] = useState(employee.exitDate ?? '');
  const [account, setAccount] = useState<{ id: string; label: string } | null>(null);
  const tPick = useTranslations('pickers');

  const name = `${employee.firstName} ${employee.lastName}`;
  const shown = employee.assignments.filter((a) => a.period !== 'ENDED');
  const home =
    shown.find((a) => a.isHome && a.period === 'CURRENT') ?? shown.find((a) => a.isHome) ?? shown[0] ?? employee.assignments.at(-1);
  const freeUnits = units.filter((unit) => !shown.some((a) => a.unitId === unit.id));
  const unitForDepartments = sheet?.kind === 'change' ? sheet.row.unitId : sheet?.kind === 'add-hotel' ? assignment.unitId : '';

  // The departments the hotel in the open sheet has.
  const departments = useUnitDepartments(unitForDepartments);
  const unitDepartmentId = departments?.some((d) => d.id === assignment.unitDepartmentId)
    ? assignment.unitDepartmentId
    : (departments?.[0]?.id ?? '');

  function open(next: SheetKind) {
    setErrors(noErrors);
    setBusy(false);
    setProblem(null);
    if (next.kind === 'edit') setMaster(masterOf(employee));
    if (next.kind === 'change') {
      const start = next.row.effectiveFrom > todayInBerlin() ? next.row.effectiveFrom : todayInBerlin();
      setAssignment({
        unitId: next.row.unitId,
        unitDepartmentId: next.row.unitDepartmentId,
        functionValueId: next.row.functionValueId,
        functionName: next.row.functionTitle,
        date: start,
      });
    }
    if (next.kind === 'add-hotel')
      setAssignment({ unitId: freeUnits[0]?.id ?? '', unitDepartmentId: '', functionValueId: '', functionName: '', date: todayInBerlin() });
    if (next.kind === 'end') setAssignment((a) => ({ ...a, date: todayInBerlin() }));
    if (next.kind === 'exit') setExitDate(employee.exitDate ?? '');
    if (next.kind === 'link') setAccount(null);
    setSheet(next);
  }

  function close() {
    setSheet(null);
    setErrors(noErrors);
    setBusy(false);
  }

  /** Sends a change; on success the sheet closes and the page shows the new state. */
  async function send(path: string, method: string, body: unknown, inSheet = true) {
    setBusy(true);
    setProblem(null);
    try {
      const result = await api<{ gone?: boolean } | null>(path, { method, body });
      close();
      // The change ended this hotel's assignment as of today or earlier: the record is no longer ours to see.
      if (result?.gone) router.push('/admin/employees');
      else router.refresh();
    } catch (error) {
      const mapped = hrErrors(error, say, shared);
      if (inSheet) setErrors(mapped);
      else setProblem(mapped.form ?? tUsers('error'));
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!sheet) return;
    const base = `/admin/employees/${employee.id}`;
    const fields: Record<string, string> = {};
    const need = (values: Record<string, string>) => {
      for (const [field, value] of Object.entries(values)) if (!value.trim()) fields[field] = tUsers('required');
      return Object.keys(fields).length === 0;
    };
    if (sheet.kind === 'edit') {
      const { addressStreet, addressPostalCode, addressCity, ...required } = master;
      if (!need(required)) return setErrors({ fields });
      void send(base, 'PATCH', {
        ...master,
        addressStreet: addressStreet || null,
        addressPostalCode: addressPostalCode || null,
        addressCity: addressCity || null,
        addressCountry: employee.addressCountry,
        version: employee.version,
      });
    } else if (sheet.kind === 'change') {
      if (!need({ unitDepartmentId, functionValueId: assignment.functionValueId, effectiveFrom: assignment.date }))
        return setErrors({ fields });
      void send(`${base}/assignments/${sheet.row.id}`, 'PATCH', {
        version: sheet.row.version,
        effectiveFrom: assignment.date,
        unitDepartmentId,
        functionValueId: assignment.functionValueId,
      });
    } else if (sheet.kind === 'add-hotel') {
      if (
        !need({
          unitId: assignment.unitId,
          unitDepartmentId,
          functionValueId: assignment.functionValueId,
          effectiveFrom: assignment.date,
        })
      )
        return setErrors({ fields });
      void send(`${base}/assignments/${newId()}`, 'PUT', {
        unitId: assignment.unitId,
        unitDepartmentId,
        functionValueId: assignment.functionValueId,
        effectiveFrom: assignment.date,
      });
    } else if (sheet.kind === 'end') {
      if (!need({ effectiveTo: assignment.date })) return setErrors({ fields });
      void send(`${base}/assignments/${sheet.row.id}/end`, 'POST', { version: sheet.row.version, effectiveTo: assignment.date });
    } else if (sheet.kind === 'exit') {
      if (!need({ exitDate })) return setErrors({ fields });
      void send(`${base}/exit`, 'POST', { version: employee.version, exitDate });
    } else {
      if (!need({ userId: account?.id ?? '' })) return setErrors({ fields });
      void send(`${base}/account`, 'PUT', { version: employee.version, userId: account?.id });
    }
  }

  const period = (row: EmployeeAssignment) =>
    [
      row.period === 'FUTURE' ? t('from-day', { date: formatDay(row.effectiveFrom) }) : null,
      // The end is stored as the first day without the assignment; people read its last day.
      row.effectiveTo ? t('until-day', { date: formatDay(dayBefore(row.effectiveTo)) }) : null,
    ]
      .filter(Boolean)
      .join(' · ');

  const input = (
    id: string,
    label: string,
    current: string,
    onChange: (next: string) => void,
    error?: string,
    type = 'text',
    required = true,
  ) => (
    <Field label={required ? `${label} *` : label} htmlFor={id} error={error}>
      {type === 'date' ? (
        <DateField id={id} value={current} invalid={Boolean(error)} onChange={onChange} />
      ) : (
        <Input id={id} type={type} value={current} invalid={Boolean(error)} onChange={(e) => onChange(e.target.value)} />
      )}
    </Field>
  );

  const departmentSelect = (
    <Field label={`${tEmployees('department')} *`} htmlFor="rec-department" error={errors.fields.unitDepartmentId}>
      <select
        id="rec-department"
        className={selectClass}
        value={unitDepartmentId}
        disabled={departments === null}
        onChange={(e) => setAssignment({ ...assignment, unitDepartmentId: e.target.value })}
      >
        {(departments ?? []).map((department) => (
          <option key={department.id} value={department.id}>
            {department.name}
          </option>
        ))}
      </select>
    </Field>
  );

  const titles: Record<SheetKind['kind'], [string, string | undefined, string]> = {
    edit: [t('edit-master-data'), undefined, tCommon('save')],
    change: [t('change-assignment'), t('change-assignment-subtitle'), tCommon('save')],
    'add-hotel': [t('add-hotel'), t('add-hotel-subtitle'), t('add-hotel')],
    end: [
      t('end-assignment'),
      sheet?.kind === 'end' ? t('end-assignment-subtitle', { hotel: sheet.row.unitShortName }) : undefined,
      t('end-assignment'),
    ],
    exit: [employee.exitDate ? t('change-exit') : t('set-exit'), t('exit-subtitle'), tCommon('save')],
    link: [t('link-account'), t('link-subtitle'), t('link-account')],
  };
  const [title, subtitle, action] = sheet ? titles[sheet.kind] : ['', undefined, ''];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        crumbs={[{ label: tCommon('employees'), href: '/admin/employees' }, { label: name }]}
        crumbsLabel={tCommon('employees')}
        title={name}
        subtitle={t('subtitle', { department: home?.departmentName ?? '—', number: employee.employeeNumber })}
        actions={
          <>
            {employee.may.edit ? <Button onClick={() => open({ kind: 'edit' })}>{t('edit')}</Button> : null}
            {employee.may.exit && employee.status !== 'DEACTIVATED' ? (
              <Button variant="outline" onClick={() => open({ kind: 'exit' })}>
                {employee.exitDate ? t('change-exit') : t('set-exit')}
              </Button>
            ) : null}
            <HistoryButton type="Employee" id={employee.id} />
          </>
        }
      />
      {problem ? <Alert tone="danger" title={problem} /> : null}
      {employee.status === 'EXIT_SCHEDULED' && employee.exitDate ? (
        <Alert tone="warning" title={t('exit-banner', { date: formatDay(employee.exitDate) })}>
          {employee.may.exit ? (
            <Button
              variant="link"
              size="inline"
              disabled={busy}
              onClick={() => void send(`/admin/employees/${employee.id}/exit/cancel`, 'POST', { version: employee.version }, false)}
            >
              {t('cancel-exit')}
            </Button>
          ) : null}
        </Alert>
      ) : null}

      {/* The tabs of the drawing (the day account and the conversations come with their steps). */}
      <SectionTabs
        label={name}
        tabs={[
          { href: `/admin/employees/${employee.id}`, label: t('tab-data') },
          ...(employee.may.personnelFile ? [{ href: `/admin/employees/${employee.id}?tab=file`, label: t('tab-file') }] : []),
          { href: `/admin/employees/${employee.id}?tab=onboarding`, label: t('tab-onboarding') },
          { href: `/admin/employees/${employee.id}?tab=offboarding`, label: t('tab-offboarding') },
          ...(employee.may.representation
            ? [{ href: `/admin/employees/${employee.id}?tab=representation`, label: t('tab-representation') }]
            : []),
        ]}
        current={`/admin/employees/${employee.id}${
          file
            ? '?tab=file'
            : onboarding
              ? '?tab=onboarding'
              : offboarding
                ? '?tab=offboarding'
                : representation
                  ? '?tab=representation'
                  : ''
        }`}
      />
      {representation ? <RepresentationTab data={representation} /> : null}
      {onboarding ? <OnboardingTab data={onboarding} /> : null}
      {offboarding ? <OffboardingTab data={offboarding} /> : null}
      {file ? (
        <PersonnelDocuments
          mode={{ kind: 'admin', employeeId: employee.id }}
          documents={file.documents}
          types={file.types}
          may={file.may}
          hiddenInternal={file.hiddenInternal}
          onChanged={() => router.refresh()}
        />
      ) : null}
      <div
        className={file || onboarding || offboarding || representation ? 'hidden' : 'grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]'}
      >
        <div className="flex flex-col gap-6">
          <Panel title={t('person')} actions={<Badge tone={STATUS_TONE[employee.status]}>{statusLabel(employee.status)}</Badge>}>
            <dl className="divide-y divide-border">
              <FieldRow label={t('name')}>{name}</FieldRow>
              <FieldRow label={t('number')}>{employee.employeeNumber}</FieldRow>
              <FieldRow label={t('email')}>{employee.email}</FieldRow>
              <FieldRow label={t('phone')}>{employee.phone}</FieldRow>
              <FieldRow label={t('address')}>
                {[employee.addressStreet, [employee.addressPostalCode, employee.addressCity].filter(Boolean).join(' ')]
                  .filter(Boolean)
                  .join(', ') || '—'}
              </FieldRow>
            </dl>
          </Panel>

          <Panel
            title={t('employment')}
            actions={
              employee.may.addHotel && freeUnits.length > 0 && employee.status !== 'DEACTIVATED' ? (
                <Button variant="outline" size="small" onClick={() => open({ kind: 'add-hotel' })}>
                  {t('add-hotel')}
                </Button>
              ) : null
            }
          >
            <dl className="divide-y divide-border">
              <FieldRow label={t('entry')}>{formatDay(employee.entryDate)}</FieldRow>
              {employee.exitDate ? <FieldRow label={t('exit')}>{formatDay(employee.exitDate)}</FieldRow> : null}
            </dl>
            <ul className="flex flex-col gap-2">
              {shown.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center gap-3 rounded-md border border-border px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                      {row.unitName}
                      {row.isHome ? <Badge tone="info">{t('home')}</Badge> : null}
                      {row.period === 'FUTURE' ? <Badge tone="warning">{t('planned')}</Badge> : null}
                    </p>
                    <p className="text-sm text-fg-muted">
                      {row.departmentName} · {row.functionTitle}
                    </p>
                    {period(row) ? <p className="text-xs text-fg-muted">{period(row)}</p> : null}
                  </div>
                  {row.mayEdit && !row.effectiveTo ? (
                    <Button variant="outline" size="small" onClick={() => open({ kind: 'change', row })}>
                      {tCommon('change')}
                    </Button>
                  ) : null}
                  {row.mayEdit && !row.isHome && !row.effectiveTo ? (
                    <Button variant="ghost" size="small" onClick={() => open({ kind: 'end', row })}>
                      {t('end-assignment')}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </Panel>
          {home ? <EmployeeConditions employee={employee} homeUnitId={home.unitId} /> : null}
        </div>

        <div className="flex flex-col gap-6">
          <Panel title={t('account')}>
            {employee.account ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-medium">{employee.account.displayName}</p>
                  <p className="text-xs text-fg-muted">
                    {t('account-status', {
                      status: tUsers(
                        `badge-${employee.account.status === 'INVITED' ? 'invited' : employee.account.status === 'ACTIVE' ? 'active' : 'deactivated'}`,
                      ),
                    })}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {employee.account.canOpen ? (
                    <Link
                      href={`/settings/users/${employee.account.userId}/rights`}
                      className="text-sm font-medium text-fg-brand hover:underline"
                    >
                      {t('open-rights')}
                    </Link>
                  ) : null}
                  {employee.may.linkAccount ? (
                    <Button
                      variant="ghost"
                      size="small"
                      disabled={busy}
                      onClick={() =>
                        void send(`/admin/employees/${employee.id}/account`, 'PUT', { version: employee.version, userId: null }, false)
                      }
                    >
                      {t('unlink-account')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : (
              <>
                <p className="text-sm text-fg-muted">{t('no-account')}</p>
                {employee.may.linkAccount ? (
                  <div>
                    <Button variant="outline" size="small" onClick={() => open({ kind: 'link' })}>
                      {t('link-account')}
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </Panel>
          {pin ? (
            <Panel title={t('clockin-pin')}>
              <div className="flex flex-wrap items-center justify-between gap-3" data-pin-card>
                <div>
                  <p className="text-sm font-medium">
                    {pin.active && pin.assignedAt ? t('pin-active-since', { date: formatDate(new Date(pin.assignedAt)) }) : t('no-pin')}
                  </p>
                  <p className="text-xs text-fg-muted">
                    {pin.active && pin.assignedBy ? t('pin-given-by', { name: pin.assignedBy }) : t('pin-hint')}
                  </p>
                </div>
                {pin.mayAssign ? (
                  <AssignPin employeeId={employee.id} name={name} active={pin.active} variant="outline" onDone={() => router.refresh()} />
                ) : null}
              </div>
            </Panel>
          ) : null}
        </div>
      </div>

      <Sheet
        open={sheet !== null}
        onClose={close}
        title={title}
        subtitle={subtitle}
        closeLabel={tUsers('close')}
        onSubmit={submit}
        footer={<SheetFooter onClose={close} busy={busy} label={action} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        {sheet?.kind === 'edit' ? (
          <>
            {input(
              'rec-first',
              tEmployees('first-name'),
              master.firstName,
              (v) => setMaster({ ...master, firstName: v }),
              errors.fields.firstName,
            )}
            {input(
              'rec-last',
              tEmployees('last-name'),
              master.lastName,
              (v) => setMaster({ ...master, lastName: v }),
              errors.fields.lastName,
            )}
            {input(
              'rec-number',
              t('number'),
              master.employeeNumber,
              (v) => setMaster({ ...master, employeeNumber: v }),
              errors.fields.employeeNumber,
            )}
            {input('rec-email', t('email'), master.email, (v) => setMaster({ ...master, email: v }), errors.fields.email, 'email')}
            {input('rec-phone', t('phone'), master.phone, (v) => setMaster({ ...master, phone: v }), errors.fields.phone, 'tel')}
            {input(
              'rec-street',
              t('street'),
              master.addressStreet,
              (v) => setMaster({ ...master, addressStreet: v }),
              errors.fields.addressStreet,
              'text',
              false,
            )}
            {input(
              'rec-postal',
              t('postal-code'),
              master.addressPostalCode,
              (v) => setMaster({ ...master, addressPostalCode: v }),
              errors.fields.addressPostalCode,
              'text',
              false,
            )}
            {input(
              'rec-city',
              t('city'),
              master.addressCity,
              (v) => setMaster({ ...master, addressCity: v }),
              errors.fields.addressCity,
              'text',
              false,
            )}
            {input(
              'rec-entry',
              t('entry'),
              master.entryDate,
              (v) => setMaster({ ...master, entryDate: v }),
              errors.fields.entryDate,
              'date',
            )}
          </>
        ) : null}
        {sheet?.kind === 'add-hotel' ? (
          <Field label={`${t('hotel')} *`} htmlFor="rec-unit" error={errors.fields.unitId}>
            <select
              id="rec-unit"
              className={selectClass}
              value={assignment.unitId}
              onChange={(e) => setAssignment({ ...assignment, unitId: e.target.value, functionValueId: '', functionName: '' })}
            >
              {freeUnits.map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.shortName}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        {sheet?.kind === 'change' || sheet?.kind === 'add-hotel' ? (
          <>
            {departments?.length === 0 ? <Alert tone="warning" title={tEmployees('no-departments-in-hotel')} /> : departmentSelect}
            <Field label={`${tEmployees('function')} *`} htmlFor="rec-function" error={errors.fields.functionValueId}>
              <ValuePickerField
                id="rec-function"
                listKey="employee-function"
                unitId={unitForDepartments}
                title={tPick('choose-function')}
                value={assignment.functionValueId ? { id: assignment.functionValueId, label: assignment.functionName } : null}
                invalid={Boolean(errors.fields.functionValueId)}
                onChange={(item) => setAssignment({ ...assignment, functionValueId: item?.id ?? '', functionName: item?.label ?? '' })}
              />
            </Field>
            {input(
              'rec-from',
              t('effective-from'),
              assignment.date,
              (v) => setAssignment({ ...assignment, date: v }),
              errors.fields.effectiveFrom,
              'date',
            )}
          </>
        ) : null}
        {sheet?.kind === 'end'
          ? input(
              'rec-to',
              t('last-day-plus-one'),
              assignment.date,
              (v) => setAssignment({ ...assignment, date: v }),
              errors.fields.effectiveTo,
              'date',
            )
          : null}
        {sheet?.kind === 'exit' ? input('rec-exit', t('exit-date'), exitDate, setExitDate, errors.fields.exitDate, 'date') : null}
        {sheet?.kind === 'link' ? (
          <Field label={`${t('account')} *`} htmlFor="rec-account" error={errors.fields.userId}>
            <PickerField
              id="rec-account"
              value={account}
              invalid={Boolean(errors.fields.userId)}
              title={tPick('choose-account')}
              searchLabel={tPick('search-name-email')}
              load={async (q, cursor) => {
                const params = new URLSearchParams();
                if (q) params.set('q', q);
                if (cursor) params.set('cursor', cursor);
                const page = await apiPage<LinkableAccount[]>(`/admin/employees/${employee.id}/linkable-accounts?${params.toString()}`);
                return {
                  items: page.data.map((found) => ({ id: found.userId, label: found.displayName, sub: found.email })),
                  nextCursor: page.meta.nextCursor ?? null,
                };
              }}
              onChange={(item) => setAccount(item ? { id: item.id, label: item.label } : null)}
            />
          </Field>
        ) : null}
      </Sheet>
    </div>
  );
}
