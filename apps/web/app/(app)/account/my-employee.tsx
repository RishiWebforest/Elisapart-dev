'use client';
// COM-20 My profile, the employee cards (build step 3, part 1; E-16): the person's own master data and
// working conditions read only; phone and address they change themselves; their salary after "Show"
// (logged, OQ-35); bank details: the last four characters, the full details after "Show", and a change of
// their own from today, marked for payroll. Every own change is told to the hotel management.
import type { BankDetails, EmployeeDetail } from '@elisapart/core';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { noErrors, SheetFooter } from '@/components/admin/form';
import { FieldRow, Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import type { FormErrors, Say } from '@/lib/admin-errors';
import { api } from '@/lib/api';
import { formatDay, formatDays, formatEuro, formatHours } from '@/lib/format';
import { hrErrors } from '@/lib/hr-errors';
import { newId } from '@/lib/ids';

const contactOf = (e: EmployeeDetail) => ({
  phone: e.phone,
  addressStreet: e.addressStreet ?? '',
  addressPostalCode: e.addressPostalCode ?? '',
  addressCity: e.addressCity ?? '',
});

export function MyEmployee({ employee }: { employee: EmployeeDetail }) {
  const t = useTranslations('myemployee');
  const tEmployees = useTranslations('employees');
  const tUsers = useTranslations('users');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const say: Say = (key, values) => tEmployees(key as never, values as never);
  const shared: Say = (key, values) => tUsers(key as never, values as never);
  const [contact, setContact] = useState(() => contactOf(employee));
  const [contactErrors, setContactErrors] = useState<FormErrors>(noErrors);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  type Shown = { effectiveFrom: string; monthlyGrossCents: number } | null;
  const [salary, setSalary] = useState<{ current: Shown; next?: Shown } | null>(null);
  const [bank, setBank] = useState<BankDetails | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [bankForm, setBankForm] = useState({ accountHolder: '', iban: '', bic: '', bankName: '' });
  const [bankErrors, setBankErrors] = useState<FormErrors>(noErrors);
  const [requestId, setRequestId] = useState('');

  const today = employee.terms.find((row) => row.period === 'CURRENT') ?? employee.terms.find((row) => row.period === 'FUTURE');
  const home = employee.assignments.find((a) => a.isHome && a.period !== 'ENDED') ?? employee.assignments.find((a) => a.period !== 'ENDED');
  const changed = JSON.stringify(contact) !== JSON.stringify(contactOf(employee));

  async function saveContact(event: FormEvent) {
    event.preventDefault();
    if (!contact.phone.trim()) return setContactErrors({ fields: { phone: tUsers('required') } });
    setBusy(true);
    setSaved(false);
    setContactErrors(noErrors);
    try {
      await api('/account/employee', {
        method: 'PUT',
        body: {
          version: employee.version,
          phone: contact.phone,
          addressStreet: contact.addressStreet || null,
          addressPostalCode: contact.addressPostalCode || null,
          addressCity: contact.addressCity || null,
          addressCountry: employee.addressCountry,
        },
      });
      setSaved(true);
      router.refresh();
    } catch (error) {
      setContactErrors(hrErrors(error, say, shared));
    } finally {
      setBusy(false);
    }
  }

  async function reveal(what: 'salary' | 'bank') {
    setProblem(null);
    try {
      if (what === 'salary') setSalary(await api('/account/employee/salary'));
      else setBank(await api<BankDetails | null>('/account/employee/bank'));
    } catch {
      setProblem(tUsers('error'));
    }
  }

  function openBank() {
    setBankForm({ accountHolder: `${employee.firstName} ${employee.lastName}`, iban: '', bic: '', bankName: '' });
    setBankErrors(noErrors);
    setRequestId(newId());
    setSheet(true);
  }

  async function saveBank(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    if (!bankForm.accountHolder.trim()) fields.accountHolder = tUsers('required');
    if (!bankForm.iban.trim()) fields.iban = tUsers('required');
    if (Object.keys(fields).length > 0) return setBankErrors({ fields });
    setBusy(true);
    try {
      await api(`/account/employee/bank/${requestId}`, {
        method: 'PUT',
        body: {
          accountHolder: bankForm.accountHolder,
          iban: bankForm.iban,
          bic: bankForm.bic.trim() || null,
          bankName: bankForm.bankName.trim() || null,
        },
      });
      setSheet(false);
      setBank(null);
      setSaved(true);
      router.refresh();
    } catch (error) {
      setBankErrors(hrErrors(error, say, shared));
    } finally {
      setBusy(false);
    }
  }

  const input = (id: string, label: string, value: string, onChange: (v: string) => void, error?: string, required = false) => (
    <Field label={required ? `${label} *` : label} htmlFor={id} error={error}>
      <Input id={id} value={value} invalid={Boolean(error)} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );

  return (
    <>
      {saved ? <Alert tone="success" title={t('saved')} /> : null}
      {problem ? <Alert tone="danger" title={problem} /> : null}
      <Panel title={t('employment')}>
        <p className="text-sm text-fg-muted">{t('read-only')}</p>
        <dl className="divide-y divide-border">
          <FieldRow label={t('number')}>{employee.employeeNumber}</FieldRow>
          <FieldRow label={t('entry')}>{formatDay(employee.entryDate)}</FieldRow>
          {employee.exitDate ? <FieldRow label={t('exit')}>{formatDay(employee.exitDate)}</FieldRow> : null}
          {home ? (
            <FieldRow label={t('hotel')}>
              {home.unitName} · {home.departmentName} · {home.functionTitle}
            </FieldRow>
          ) : null}
          {today ? (
            <>
              <FieldRow label={t('model')}>{(locale === 'en' && today.workingTimeModelEn) || today.workingTimeModel}</FieldRow>
              <FieldRow label={t('hours-leave')}>
                {t('hours-leave-value', {
                  hours: formatHours(today.weeklyMinutes),
                  days: formatDays(today.workdaysPerWeek),
                  leave: formatDays(today.annualLeaveDays),
                })}
              </FieldRow>
              {today.jobTicket || today.jobBike ? (
                <FieldRow label={t('extras')}>
                  {[today.jobTicket ? t('job-ticket') : null, today.jobBike ? t('job-bike') : null].filter(Boolean).join(' · ')}
                </FieldRow>
              ) : null}
            </>
          ) : null}
        </dl>
      </Panel>

      <Panel title={t('contact')}>
        <form className="flex flex-col gap-4" onSubmit={saveContact} noValidate>
          <p className="text-sm text-fg-muted">{t('contact-note')}</p>
          {contactErrors.form ? <Alert tone="danger" title={contactErrors.form} /> : null}
          {input('my-phone', t('phone'), contact.phone, (v) => setContact({ ...contact, phone: v }), contactErrors.fields.phone, true)}
          {input(
            'my-street',
            t('street'),
            contact.addressStreet,
            (v) => setContact({ ...contact, addressStreet: v }),
            contactErrors.fields.addressStreet,
          )}
          <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
            {input(
              'my-postal',
              t('postal-code'),
              contact.addressPostalCode,
              (v) => setContact({ ...contact, addressPostalCode: v }),
              contactErrors.fields.addressPostalCode,
            )}
            {input(
              'my-city',
              t('city'),
              contact.addressCity,
              (v) => setContact({ ...contact, addressCity: v }),
              contactErrors.fields.addressCity,
            )}
          </div>
          <div>
            <Button type="submit" disabled={busy || !changed}>
              {tCommon('save')}
            </Button>
          </div>
        </form>
      </Panel>

      <Panel title={t('pay')}>
        <dl className="divide-y divide-border">
          <FieldRow label={t('salary')}>
            <span data-my-salary>
              {salary ? (
                salary.current ? (
                  t('salary-from', { amount: formatEuro(salary.current.monthlyGrossCents), date: formatDay(salary.current.effectiveFrom) })
                ) : salary.next ? (
                  // F-33: a salary that starts later reads "from DD.MM.YYYY", not "not entered".
                  t('salary-from', { amount: formatEuro(salary.next.monthlyGrossCents), date: formatDay(salary.next.effectiveFrom) })
                ) : (
                  t('not-entered')
                )
              ) : employee.salary.entered ? (
                <Button variant="link" size="inline" onClick={() => void reveal('salary')}>
                  {t('show')}
                </Button>
              ) : (
                t('not-entered')
              )}
            </span>
          </FieldRow>
          <FieldRow label={t('bank')}>
            <span data-my-bank>
              {bank ? (
                <>
                  <span className="block font-mono">{bank.iban}</span>
                  <span className="block text-xs text-fg-muted">
                    {[bank.accountHolder, bank.bic, bank.bankName].filter(Boolean).join(' · ')}
                  </span>
                </>
              ) : employee.bank ? (
                <>
                  {employee.bank.last4 ? t('iban-ending', { last4: employee.bank.last4 }) : t('not-entered')}{' '}
                  <Button variant="link" size="inline" onClick={() => void reveal('bank')}>
                    {t('show')}
                  </Button>
                </>
              ) : (
                t('not-entered')
              )}
            </span>
          </FieldRow>
        </dl>
        <div>
          <Button variant="outline" size="small" onClick={openBank}>
            {t('change-bank')}
          </Button>
        </div>
      </Panel>

      <Sheet
        open={sheet}
        onClose={() => setSheet(false)}
        title={t('change-bank')}
        subtitle={t('bank-note')}
        closeLabel={tUsers('close')}
        onSubmit={saveBank}
        footer={<SheetFooter onClose={() => setSheet(false)} busy={busy} label={tCommon('save')} />}
      >
        {bankErrors.form ? <Alert tone="danger" title={bankErrors.form} /> : null}
        {input(
          'my-holder',
          t('holder'),
          bankForm.accountHolder,
          (v) => setBankForm({ ...bankForm, accountHolder: v }),
          bankErrors.fields.accountHolder,
          true,
        )}
        {input('my-iban', 'IBAN', bankForm.iban, (v) => setBankForm({ ...bankForm, iban: v }), bankErrors.fields.iban, true)}
        {input('my-bic', 'BIC', bankForm.bic, (v) => setBankForm({ ...bankForm, bic: v }), bankErrors.fields.bic)}
        {input(
          'my-bank-name',
          t('bank-name'),
          bankForm.bankName,
          (v) => setBankForm({ ...bankForm, bankName: v }),
          bankErrors.fields.bankName,
        )}
      </Sheet>
    </>
  );
}
