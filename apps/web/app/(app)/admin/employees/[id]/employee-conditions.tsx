'use client';
// ADM-20 Employee record, the parts of build step 3, part 1: working conditions by date (E-12, E-13),
// salary (E-14) and bank details (E-15) behind their rights, the changes the person made themselves and
// nobody has seen yet (E-16), and the departments the person heads (E-17). Every change is "from a day";
// the earlier value stays in the history.
import type { BankDetails, EmployeeDetail, OwnChangeView, TermsView } from '@elisapart/core';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge } from '@/components/admin/badge';
import { noErrors, SheetFooter } from '@/components/admin/form';
import { FieldRow, Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { Switch } from '@/components/admin/switch';
import { ValuePickerField } from '@/components/masterdata/value-picker';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-field';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import type { FormErrors, Say } from '@/lib/admin-errors';
import { api } from '@/lib/api';
import { dayBefore, formatDateTime, formatDay, formatDays, formatEuro, formatHours, parseAmount, todayInBerlin } from '@/lib/format';
import { hrErrors } from '@/lib/hr-errors';
import { newId } from '@/lib/ids';

type SheetKind = 'terms' | 'salary' | 'bank';

/** "38,5" → 2310 minutes; empty → null (the model's value). */
const minutesOf = (hours: string): number | null | undefined => {
  if (!hours.trim()) return null;
  const value = Number(hours.replace(',', '.'));
  return Number.isFinite(value) ? Math.round(value * 60) : undefined;
};
const numberOf = (text: string): number | null | undefined => {
  if (!text.trim()) return null;
  const value = Number(text.replace(',', '.'));
  return Number.isFinite(value) ? value : undefined;
};

export function EmployeeConditions({ employee, homeUnitId }: { employee: EmployeeDetail; homeUnitId: string }) {
  const t = useTranslations('employeerecord');
  const tEmployees = useTranslations('employees');
  const tUsers = useTranslations('users');
  const tPick = useTranslations('pickers');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const say: Say = (key, values) => tEmployees(key as never, values as never);
  const shared: Say = (key, values) => tUsers(key as never, values as never);
  const [sheet, setSheet] = useState<SheetKind | null>(null);
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [bank, setBank] = useState<BankDetails | null>(null);
  // One id per open sheet: sending twice stays one change (X-19).
  const [requestId, setRequestId] = useState('');

  const current = employee.terms.find((row) => row.period === 'CURRENT') ?? null;
  const next = employee.terms.find((row) => row.period === 'FUTURE') ?? null;
  const shownTerms = current ?? next ?? employee.terms.at(-1) ?? null;
  const earliest = employee.terms.length === 0 ? employee.entryDate : todayInBerlin();
  const [terms, setTerms] = useState({
    from: earliest,
    modelId: '',
    modelName: '',
    hours: '',
    days: '',
    leave: '',
    jobTicket: false,
    jobBike: false,
    reason: '',
  });
  const [salary, setSalary] = useState({ from: todayInBerlin(), amount: '', reason: '' });
  const [bankForm, setBankForm] = useState({ accountHolder: '', iban: '', bic: '', bankName: '', from: todayInBerlin() });
  const modelName = (row: TermsView) => (locale === 'en' && row.workingTimeModelEn) || row.workingTimeModel;

  function open(kind: SheetKind) {
    setErrors(noErrors);
    setBusy(false);
    setRequestId(newId());
    if (kind === 'terms') {
      const base = next ?? current;
      setTerms({
        from: employee.terms.length === 0 ? employee.entryDate : todayInBerlin(),
        modelId: base?.workingTimeModelId ?? '',
        modelName: base ? modelName(base) : '',
        // F-33: "change from a date" starts from the person's current values, so changing only the job
        // ticket keeps their hours, days and leave; a leave not set for the person keeps following the model.
        hours: base ? formatHours(base.weeklyMinutes) : '',
        days: base ? formatDays(base.workdaysPerWeek) : '',
        leave: base?.annualLeaveOverridden ? formatDays(base.annualLeaveDays) : '',
        jobTicket: base?.jobTicket ?? false,
        jobBike: base?.jobBike ?? false,
        reason: '',
      });
    }
    if (kind === 'salary') setSalary({ from: employee.salary.entered ? todayInBerlin() : employee.entryDate, amount: '', reason: '' });
    if (kind === 'bank')
      setBankForm({
        accountHolder: `${employee.firstName} ${employee.lastName}`,
        iban: '',
        bic: '',
        bankName: '',
        from: todayInBerlin(),
      });
    setSheet(kind);
  }

  function close() {
    setSheet(null);
    setErrors(noErrors);
    setBusy(false);
  }

  async function send(path: string, method: string, body: unknown, inSheet = true) {
    setBusy(true);
    setProblem(null);
    try {
      await api(path, { method, body });
      close();
      setBank(null);
      router.refresh();
    } catch (error) {
      const mapped = hrErrors(error, say, shared);
      if (inSheet) setErrors(mapped);
      else setProblem(mapped.form ?? tUsers('error'));
      setBusy(false);
    }
  }

  async function showBank() {
    setProblem(null);
    try {
      setBank(await api<BankDetails | null>(`/admin/employees/${employee.id}/bank`));
    } catch (error) {
      setProblem(hrErrors(error, say, shared).form ?? tUsers('error'));
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const base = `/admin/employees/${employee.id}`;
    const fields: Record<string, string> = {};
    const pastNeedsReason = (from: string, reason: string) => {
      if (from && from < todayInBerlin() && !reason.trim()) fields.reason = tEmployees('error-reason');
    };
    if (sheet === 'terms') {
      if (!terms.from) fields.effectiveFrom = tUsers('required');
      if (!terms.modelId) fields.workingTimeModelId = tUsers('required');
      const weeklyMinutes = minutesOf(terms.hours);
      const workdaysPerWeek = numberOf(terms.days);
      const annualLeaveDays = numberOf(terms.leave);
      if (weeklyMinutes === undefined) fields.weeklyMinutes = tUsers('not-valid');
      if (workdaysPerWeek === undefined) fields.workdaysPerWeek = tUsers('not-valid');
      if (annualLeaveDays === undefined) fields.annualLeaveDays = tUsers('not-valid');
      if (employee.terms.length > 0) pastNeedsReason(terms.from, terms.reason);
      if (Object.keys(fields).length > 0) return setErrors({ fields });
      void send(`${base}/terms/${requestId}`, 'PUT', {
        effectiveFrom: terms.from,
        workingTimeModelId: terms.modelId,
        weeklyMinutes,
        workdaysPerWeek,
        annualLeaveDays,
        jobTicket: terms.jobTicket,
        jobBike: terms.jobBike,
        reason: terms.reason.trim() || null,
      });
    } else if (sheet === 'salary') {
      const cents = parseAmount(salary.amount, locale);
      if (!salary.from) fields.effectiveFrom = tUsers('required');
      if (cents === undefined) fields.monthlyGrossCents = salary.amount.trim() ? tUsers('not-valid') : tUsers('required');
      if (employee.salary.entered) pastNeedsReason(salary.from, salary.reason);
      if (Object.keys(fields).length > 0) return setErrors({ fields });
      void send(`${base}/salary/${requestId}`, 'PUT', {
        effectiveFrom: salary.from,
        monthlyGrossCents: cents,
        reason: salary.reason.trim() || null,
      });
    } else if (sheet === 'bank') {
      if (!bankForm.accountHolder.trim()) fields.accountHolder = tUsers('required');
      if (!bankForm.iban.trim()) fields.iban = tUsers('required');
      if (Object.keys(fields).length > 0) return setErrors({ fields });
      void send(`${base}/bank/${requestId}`, 'PUT', {
        accountHolder: bankForm.accountHolder,
        iban: bankForm.iban,
        bic: bankForm.bic.trim() || null,
        bankName: bankForm.bankName.trim() || null,
        effectiveFrom: bankForm.from || null,
      });
    }
  }

  const text = (
    id: string,
    label: string,
    value: string,
    onChange: (v: string) => void,
    error?: string,
    hint?: string,
    required = false,
  ) => (
    <Field label={required ? `${label} *` : label} htmlFor={id} error={error} hint={hint}>
      <Input id={id} value={value} invalid={Boolean(error)} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
  const date = (id: string, label: string, value: string, onChange: (v: string) => void, error?: string) => (
    <Field label={`${label} *`} htmlFor={id} error={error}>
      <DateField id={id} value={value} invalid={Boolean(error)} onChange={onChange} />
    </Field>
  );
  const reasonField = (value: string, onChange: (v: string) => void) =>
    text('cond-reason', t('reason'), value, onChange, errors.fields.reason, t('reason-hint'));

  const termsLine = (row: TermsView) =>
    [
      t('hours-per-week', { hours: formatHours(row.weeklyMinutes) }),
      t('days-per-week', { days: formatDays(row.workdaysPerWeek) }),
      t('leave-days', { days: formatDays(row.annualLeaveDays) }) + (row.annualLeaveOverridden ? ` (${t('leave-own')})` : ''),
    ].join(' · ');
  const extras = (row: TermsView) =>
    [row.jobTicket ? t('job-ticket') : null, row.jobBike ? t('job-bike') : null].filter(Boolean).join(' · ') || t('no-extras');
  const ownChangeLabel = (change: OwnChangeView) =>
    change.field === 'PHONE' ? t('own-phone') : change.field === 'ADDRESS' ? t('own-address') : t('own-bank');
  const ownChangeValue = (change: OwnChangeView) => {
    const value = change.newValue;
    if (change.field === 'PHONE') return String(value.phone ?? '');
    if (change.field === 'ADDRESS')
      return [value.addressStreet, [value.addressPostalCode, value.addressCity].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    return t('iban-ending', { last4: String(value.last4 ?? '') });
  };

  const titles: Record<SheetKind, [string, string]> = {
    terms: [t('change-terms'), t('roster-day-account-and-vacation')],
    salary: [t('change-salary'), t('only-people-with-the-salary')],
    bank: [t('change-bank'), t('bank-subtitle')],
  };
  const [title, subtitle] = sheet ? titles[sheet] : ['', ''];

  return (
    <>
      {problem ? <Alert tone="danger" title={problem} /> : null}
      {employee.ownChanges.length > 0 ? (
        <Panel title={t('new-change-by-the-employee')}>
          <ul className="flex flex-col gap-2" data-own-changes>
            {employee.ownChanges.map((change) => (
              <li key={change.id} className="flex flex-wrap items-center gap-3 rounded-md border border-border px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {ownChangeLabel(change)}
                    {change.payrollRelevant ? <Badge tone="warning">{t('for-payroll')}</Badge> : null}
                  </p>
                  <p className="text-sm text-fg-muted">{ownChangeValue(change)}</p>
                  <p className="text-xs text-fg-muted">{formatDateTime(new Date(change.at))}</p>
                </div>
                {employee.may.edit ? (
                  <Button
                    variant="outline"
                    size="small"
                    disabled={busy}
                    onClick={() => void send(`/admin/employees/${employee.id}/own-changes/${change.id}/noticed`, 'POST', undefined, false)}
                  >
                    {t('mark-as-seen')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      <Panel
        title={t('working-time')}
        actions={
          employee.may.edit && employee.status !== 'DEACTIVATED' ? (
            <Button variant="outline" size="small" onClick={() => open('terms')}>
              {t('change-with-effective-date')}
            </Button>
          ) : null
        }
      >
        {shownTerms ? (
          <dl className="divide-y divide-border" data-terms>
            <FieldRow label={t('model')}>
              {modelName(shownTerms)}
              {shownTerms.period === 'FUTURE' ? (
                <span className="text-fg-muted"> · {t('from-day', { date: formatDay(shownTerms.effectiveFrom) })}</span>
              ) : null}
            </FieldRow>
            <FieldRow label={t('weekly-hours-leave')}>{termsLine(shownTerms)}</FieldRow>
            <FieldRow label={t('job-ticket-job-bike')}>{extras(shownTerms)}</FieldRow>
          </dl>
        ) : (
          <p className="text-sm text-fg-muted">{t('no-terms')}</p>
        )}
        {next && current ? (
          <Alert tone="info" title={t('scheduled-change')}>
            {t('scheduled-terms', { date: formatDay(next.effectiveFrom), model: modelName(next), line: termsLine(next) })}
          </Alert>
        ) : null}
        {employee.terms.length > 1 ? (
          <details className="text-sm">
            <summary className="cursor-pointer text-fg-muted">{t('earlier-terms', { count: employee.terms.length })}</summary>
            <ul className="mt-2 flex flex-col gap-1">
              {[...employee.terms].reverse().map((row) => (
                <li key={row.id}>
                  {formatDay(row.effectiveFrom)}
                  {row.effectiveTo ? ` – ${formatDay(dayBefore(row.effectiveTo))}` : ''}: {modelName(row)} · {termsLine(row)}
                  {row.changeNote ? <span className="text-fg-muted"> · {row.changeNote}</span> : null}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </Panel>

      <Panel title={t('pay-payment')}>
        <dl className="divide-y divide-border">
          <FieldRow label={t('salary-gross')}>
            <span data-salary>
              {employee.salary.current
                ? t('salary-from', {
                    amount: formatEuro(employee.salary.current.monthlyGrossCents),
                    date: formatDay(employee.salary.current.effectiveFrom),
                  })
                : employee.salary.hiddenText
                  ? employee.salary.hiddenText
                  : employee.salary.entered && !employee.salary.next
                    ? t('salary-entered')
                    : employee.salary.next
                      ? null
                      : t('not-entered')}
              {employee.salary.next ? (
                <span className="block text-xs text-fg-muted">
                  {t('salary-next', {
                    amount: formatEuro(employee.salary.next.monthlyGrossCents),
                    date: formatDay(employee.salary.next.effectiveFrom),
                  })}
                </span>
              ) : null}
            </span>
          </FieldRow>
          <FieldRow label={t('bank')}>
            <span data-bank>
              {bank ? (
                <>
                  <span className="block font-mono">{bank.iban}</span>
                  <span className="block text-xs text-fg-muted">
                    {[bank.accountHolder, bank.bic, bank.bankName].filter(Boolean).join(' · ')}
                  </span>
                </>
              ) : employee.bank ? (
                <>
                  {employee.bank.last4 ? t('iban-ending', { last4: employee.bank.last4 }) : t('not-entered')}
                  {employee.bank.holder ? <span className="block text-xs text-fg-muted">{employee.bank.holder}</span> : null}
                  {employee.bank.planned ? (
                    <span className="block text-xs text-fg-muted" data-bank-planned>
                      {t('bank-planned', { last4: employee.bank.planned.last4, date: formatDay(employee.bank.planned.effectiveFrom) })}
                    </span>
                  ) : null}
                  {employee.bank.replaced ? (
                    <span className="block text-xs text-fg-muted" data-bank-replaced>
                      {t('bank-replaced', { last4: employee.bank.replaced.last4, date: formatDay(employee.bank.replaced.effectiveFrom) })}
                    </span>
                  ) : null}
                </>
              ) : (
                t('not-entered')
              )}
            </span>
          </FieldRow>
        </dl>
        <div className="flex flex-wrap gap-2">
          {employee.may.editSalary && employee.status !== 'DEACTIVATED' ? (
            <Button variant="outline" size="small" onClick={() => open('salary')}>
              {t('change-salary')}
            </Button>
          ) : null}
          {employee.may.revealBank && employee.bank && !bank ? (
            <Button variant="ghost" size="small" onClick={() => void showBank()}>
              {t('show-bank')}
            </Button>
          ) : null}
          {employee.may.editBank && employee.status !== 'DEACTIVATED' ? (
            <Button variant="outline" size="small" onClick={() => open('bank')}>
              {t('change-bank')}
            </Button>
          ) : null}
        </div>
      </Panel>

      {employee.headships.length > 0 ? (
        <Panel title={t('heads')}>
          <ul className="flex flex-col gap-1 text-sm" data-headships>
            {employee.headships.map((row) => (
              <li key={row.id}>
                {row.departmentName} · {row.unitShortName}
                <span className="text-fg-muted">
                  {' '}
                  ·{' '}
                  {row.effectiveFrom > todayInBerlin()
                    ? t('from-day', { date: formatDay(row.effectiveFrom) })
                    : t('since-day', { date: formatDay(row.effectiveFrom) })}
                  {row.effectiveTo ? ` · ${t('until-day', { date: formatDay(dayBefore(row.effectiveTo)) })}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      <Sheet
        open={sheet !== null}
        onClose={close}
        title={title}
        subtitle={subtitle}
        closeLabel={tUsers('close')}
        onSubmit={submit}
        footer={<SheetFooter onClose={close} busy={busy} label={tCommon('save')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        {sheet === 'terms' ? (
          <>
            {date('cond-from', t('effective-from'), terms.from, (v) => setTerms({ ...terms, from: v }), errors.fields.effectiveFrom)}
            <Field label={`${t('model')} *`} htmlFor="cond-model" error={errors.fields.workingTimeModelId}>
              <ValuePickerField
                id="cond-model"
                listKey="working-time-model"
                unitId={homeUnitId}
                title={tPick('choose-working-time-model')}
                value={terms.modelId ? { id: terms.modelId, label: terms.modelName } : null}
                invalid={Boolean(errors.fields.workingTimeModelId)}
                onChange={(item) =>
                  // Another model brings its own values: the fields empty, the server copies the model's.
                  setTerms({
                    ...terms,
                    modelId: item?.id ?? '',
                    modelName: item?.label ?? '',
                    ...(item?.id !== terms.modelId ? { hours: '', days: '', leave: '' } : {}),
                  })
                }
              />
            </Field>
            {text(
              'cond-hours',
              t('field-weekly-hours'),
              terms.hours,
              (v) => setTerms({ ...terms, hours: v }),
              errors.fields.weeklyMinutes,
              t('model-value-hint'),
            )}
            {text(
              'cond-days',
              t('field-workdays'),
              terms.days,
              (v) => setTerms({ ...terms, days: v }),
              errors.fields.workdaysPerWeek,
              t('model-value-hint'),
            )}
            {text(
              'cond-leave',
              t('field-leave'),
              terms.leave,
              (v) => setTerms({ ...terms, leave: v }),
              errors.fields.annualLeaveDays,
              t('model-leave-hint'),
            )}
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium">{t('job-ticket')}</span>
              <Switch checked={terms.jobTicket} label={t('job-ticket')} onChange={(v) => setTerms({ ...terms, jobTicket: v })} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium">{t('job-bike')}</span>
              <Switch checked={terms.jobBike} label={t('job-bike')} onChange={(v) => setTerms({ ...terms, jobBike: v })} />
            </div>
            {employee.terms.length > 0 ? reasonField(terms.reason, (v) => setTerms({ ...terms, reason: v })) : null}
          </>
        ) : null}
        {sheet === 'salary' ? (
          <>
            {date('cond-from', t('effective-from'), salary.from, (v) => setSalary({ ...salary, from: v }), errors.fields.effectiveFrom)}
            {text(
              'cond-amount',
              t('field-salary'),
              salary.amount,
              (v) => setSalary({ ...salary, amount: v }),
              errors.fields.monthlyGrossCents,
              // F-15: the amount as it will be saved, before saving.
              parseAmount(salary.amount, locale) !== undefined
                ? t('salary-reads', { amount: formatEuro(parseAmount(salary.amount, locale) ?? 0) })
                : t('salary-hint'),
              true,
            )}
            {employee.salary.entered ? reasonField(salary.reason, (v) => setSalary({ ...salary, reason: v })) : null}
          </>
        ) : null}
        {sheet === 'bank' ? (
          <>
            {text(
              'cond-holder',
              t('field-holder'),
              bankForm.accountHolder,
              (v) => setBankForm({ ...bankForm, accountHolder: v }),
              errors.fields.accountHolder,
              undefined,
              true,
            )}
            {text('cond-iban', 'IBAN', bankForm.iban, (v) => setBankForm({ ...bankForm, iban: v }), errors.fields.iban, undefined, true)}
            {text('cond-bic', 'BIC', bankForm.bic, (v) => setBankForm({ ...bankForm, bic: v }), errors.fields.bic)}
            {text(
              'cond-bank-name',
              t('field-bank-name'),
              bankForm.bankName,
              (v) => setBankForm({ ...bankForm, bankName: v }),
              errors.fields.bankName,
            )}
            {date(
              'cond-from',
              t('effective-from'),
              bankForm.from,
              (v) => setBankForm({ ...bankForm, from: v }),
              errors.fields.effectiveFrom,
            )}
          </>
        ) : null}
      </Sheet>
    </>
  );
}
