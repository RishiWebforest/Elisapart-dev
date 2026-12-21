'use client';
// SA-15 Retention (slice 2f; RT-1 to RT-6, decisions D-9 to D-11, D-13). The categories with their period,
// what happens afterwards, the minimum, a change planned from a later day, and how many records are due
// or on hold; "Edit" a period from a day. Holds: listed, set (categories, hotel or all, period, reason,
// until lifted or a date) and lifted with a reason. The records whose period has ended, with "Keep
// longer". Nothing is deleted or anonymised yet: that comes with step 3 (D-13), as the page says.
import type { DueRow, HoldView, RetentionCategoryView, RetentionOverview } from '@elisapart/core';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge } from '@/components/admin/badge';
import { checkClass, Choices, noErrors, selectClass, SheetFooter, textareaClass } from '@/components/admin/form';
import { ListEmpty } from '@/components/admin/list-empty';
import { PageHeader } from '@/components/admin/page-header';
import { Pagination } from '@/components/admin/pagination';
import { Panel } from '@/components/admin/panel';
import { RulesTabs } from '@/components/admin/rules-tabs';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-field';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import type { FormErrors } from '@/lib/admin-errors';
import { api, ApiError } from '@/lib/api';
import { formatDate, formatDay, todayInBerlin } from '@/lib/format';
import { newId } from '@/lib/ids';
import { setPaging } from '@/lib/paging';
import { textIn } from '@/lib/text-in';

type OpenSheet =
  | { kind: 'period'; category: RetentionCategoryView }
  | { kind: 'hold' }
  | { kind: 'lift'; hold: HoldView }
  | { kind: 'keep'; row: DueRow }
  | null;

export function RetentionPage({
  overview,
  due,
  state,
  viewing,
  time = false,
  contact = null,
}: {
  overview: RetentionOverview;
  due: { items: DueRow[]; pagination: { page: number; limit: number; total: number } };
  state: string | null;
  viewing: boolean;
  /** SA-20's tab (step 6, part 4): the person holds time.standards_central. */
  time?: boolean;
  /** Slice 2g (DP-1): the privacy contact shown on My data & privacy; null for who may not set it. */
  contact?: { name: string; email: string } | null;
}) {
  const t = useTranslations('retention');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    years: '',
    from: todayInBerlin(),
    reason: '',
    until: '',
    untilDate: false,
    unit: '',
    yearFrom: '',
    yearTo: '',
    categories: [] as string[],
  });
  const label = (key: string) => {
    const category = overview.categories.find((entry) => entry.key === key);
    return category ? textIn(category.label, locale) : key;
  };
  const year = Number(todayInBerlin().slice(0, 4));

  const open = (next: NonNullable<OpenSheet>) => {
    setErrors(noErrors);
    setBusy(false);
    setForm({
      years: next.kind === 'period' ? String(next.category.next?.years ?? next.category.years) : '',
      from: todayInBerlin(),
      reason: '',
      until: '',
      untilDate: false,
      unit: '',
      yearFrom: String(year),
      yearTo: String(year),
      categories: [],
    });
    setSheet(next);
  };
  const close = () => setSheet(null);

  async function send(path: string, method: string, body: unknown) {
    setBusy(true);
    setErrors(noErrors);
    try {
      await api(path, { method, body });
      close();
      router.refresh();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'RETENTION_BELOW_MINIMUM')
        setErrors({ fields: { years: t('error-minimum', { years: error.details[0]?.code ?? '' }) } });
      else if (error instanceof ApiError && error.code === 'VALIDATION_ERROR')
        setErrors({
          fields: Object.fromEntries(error.details.map((detail) => [detail.field?.replace(/^body\./, '') ?? 'form', t('error-field')])),
        });
      else if (error instanceof ApiError && error.code === 'VERSION_CONFLICT') setErrors({ form: t('error-conflict'), fields: {} });
      else setErrors({ form: t('error'), fields: {} });
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!sheet) return;
    if (sheet.kind === 'period') {
      void send(`/retention/periods/${sheet.category.key}`, 'PUT', { years: Number(form.years), effectiveFrom: form.from });
    } else if (sheet.kind === 'hold') {
      const fields: Record<string, string> = {};
      if (form.categories.length === 0) fields.categories = t('required');
      if (!form.reason.trim()) fields.reason = t('required');
      if (form.untilDate && !form.until) fields.until = t('required');
      if (Object.keys(fields).length > 0) return setErrors({ fields });
      void send(`/legal-holds/${newId()}`, 'PUT', {
        unitId: form.unit || null,
        categories: form.categories,
        periodFrom: `${form.yearFrom}-01-01`,
        periodTo: `${form.yearTo}-12-31`,
        reason: form.reason.trim(),
        until: form.untilDate ? form.until : null,
      });
    } else if (sheet.kind === 'lift') {
      if (!form.reason.trim()) return setErrors({ fields: { reason: t('required') } });
      void send(`/legal-holds/${sheet.hold.id}/lift`, 'POST', { version: sheet.hold.version, reason: form.reason.trim() });
    } else {
      const fields: Record<string, string> = {};
      if (!form.reason.trim()) fields.reason = t('required');
      if (!form.until) fields.until = t('required');
      if (Object.keys(fields).length > 0) return setErrors({ fields });
      void send(`/retention/due/${sheet.row.id}/keep`, 'POST', {
        version: sheet.row.version,
        reason: form.reason.trim(),
        until: form.until,
      });
    }
  }

  const totalDue = overview.categories.reduce((sum, category) => sum + category.due, 0);
  const activeHolds = overview.holds.filter((hold) => hold.active);
  const stateLabel = (value: DueRow['state']) =>
    value === 'DUE' ? t('state-due') : value === 'ON_HOLD' ? t('state-on-hold') : value === 'KEPT' ? t('state-kept') : value;
  const stateHref = (value: string | null, page = 1, limit = due.pagination.limit) => {
    const params = new URLSearchParams();
    if (value) params.set('state', value);
    const suffix = setPaging(params, page, limit).toString();
    return suffix ? `/settings/retention?${suffix}` : '/settings/retention';
  };
  const sheetTitle =
    sheet?.kind === 'period'
      ? t('edit-title')
      : sheet?.kind === 'hold'
        ? t('hold-title')
        : sheet?.kind === 'lift'
          ? t('lift-title')
          : t('keep-title');

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          viewing ? null : (
            <Button variant="outline" onClick={() => open({ kind: 'hold' })}>
              {t('set-hold')}
            </Button>
          )
        }
      />
      <RulesTabs current="/settings/retention" retention time={time} />
      <Alert tone="neutral" title={t('nothing-deleted')}>
        {t('nothing-deleted-text')}
      </Alert>
      {totalDue > 0 ? (
        <Alert tone="warning" title={t('due-banner', { count: totalDue })}>
          {t('due-banner-text')}
        </Alert>
      ) : null}

      {contact ? <PrivacyContact contact={contact} viewing={viewing} /> : null}

      <Panel title={t('categories')}>
        {/* U-3 exception: a short table of the ten categories, never longer than the screen. */}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-start text-fg-muted">
                <th className="px-3 py-2 text-start font-medium">{t('category')}</th>
                <th className="px-3 py-2 text-start font-medium">{t('period')}</th>
                <th className="px-3 py-2 text-start font-medium">{t('afterwards')}</th>
                <th className="px-3 py-2 text-start font-medium">{t('minimum')}</th>
                <th className="px-3 py-2 text-start font-medium">{t('due')}</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {overview.categories.map((category) => (
                <tr key={category.key} data-category={category.key} className="border-t border-border">
                  <td className="px-3 py-3 font-medium">{textIn(category.label, locale)}</td>
                  <td className="px-3 py-3">
                    {t('years', { count: category.years })}
                    {category.next ? (
                      <span className="block text-xs text-fg-muted">
                        {t('next', { count: category.next.years, date: formatDate(new Date(category.next.from)) })}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-3 py-3">{category.action === 'DELETE' ? t('action-delete') : t('action-anonymise')}</td>
                  <td className="px-3 py-3 text-fg-muted">{t('years', { count: category.minimumYears })}</td>
                  <td className="px-3 py-3">
                    {category.due > 0 ? <Badge tone="warning">{t('due-count', { count: category.due })}</Badge> : null}
                    {category.onHold > 0 ? <Badge tone="neutral">{t('on-hold-count', { count: category.onHold })}</Badge> : null}
                    {category.due === 0 && category.onHold === 0 ? <span className="text-fg-muted">0</span> : null}
                  </td>
                  <td className="px-3 py-3">
                    {viewing ? null : (
                      <Button variant="ghost" size="small" onClick={() => open({ kind: 'period', category })}>
                        {t('edit')}
                        <span className="sr-only">: {textIn(category.label, locale)}</span>
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-fg-muted">{t('footnote')}</p>
      </Panel>

      <Panel title={t('holds')}>
        {overview.holds.length === 0 ? <p className="text-sm text-fg-muted">{t('no-holds')}</p> : null}
        <ul className="flex flex-col gap-2 empty:hidden">
          {overview.holds.map((hold) => (
            <li
              key={hold.id}
              data-hold={hold.id}
              className="flex flex-wrap items-start gap-3 rounded-md border border-border px-4 py-3 text-sm"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {hold.categories.map(label).join(', ')} · {hold.unit?.shortName ?? t('all-hotels')} · {formatDay(hold.periodFrom)}–
                  {formatDay(hold.periodTo)}
                </p>
                <p className="text-fg-muted">{t('hold-reason', { reason: hold.reason })}</p>
                <p className="text-xs text-fg-muted">
                  {t('hold-set', { name: hold.setBy, date: formatDate(new Date(hold.setAt)) })}
                  {hold.until ? ` · ${t('hold-until', { date: formatDay(hold.until) })}` : ` · ${t('hold-until-lifted')}`}
                </p>
                {hold.lifted ? (
                  <p className="text-xs text-fg-muted">
                    {t('hold-lifted', { name: hold.lifted.by, date: formatDate(new Date(hold.lifted.at)), reason: hold.lifted.reason })}
                  </p>
                ) : null}
              </div>
              <Badge tone={hold.active ? 'warning' : 'neutral'}>{hold.active ? t('hold-active') : t('hold-ended')}</Badge>
              {hold.active && !viewing ? (
                <Button variant="outline" size="small" onClick={() => open({ kind: 'lift', hold })}>
                  {t('lift')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {activeHolds.length > 0 ? <p className="text-xs text-fg-muted">{t('holds-note')}</p> : null}
      </Panel>

      <Panel title={t('due-list')}>
        <div role="group" aria-label={t('state')} className="flex flex-wrap gap-2">
          {[null, 'DUE', 'ON_HOLD', 'KEPT'].map((value) => (
            <Link
              key={value ?? 'all'}
              href={stateHref(value)}
              aria-current={value === state ? 'page' : undefined}
              className="rounded-full border border-border-control px-3 py-1 text-sm aria-[current=page]:border-secondary aria-[current=page]:bg-secondary aria-[current=page]:text-fg-on-brand"
            >
              {value ? stateLabel(value as DueRow['state']) : t('state-all')}
            </Link>
          ))}
        </div>
        {due.items.length === 0 ? (
          <ListEmpty
            title={t('nothing-due')}
            text={overview.lastFound ? t('last-scan', { date: formatDate(new Date(overview.lastFound)) }) : t('no-scan-yet')}
          />
        ) : null}
        <ul className="flex flex-col gap-2 empty:hidden">
          {due.items.map((row) => (
            <li
              key={row.id}
              data-due={row.recordId}
              className="flex flex-wrap items-center gap-3 rounded-md border border-border px-4 py-3 text-sm"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium">{row.label}</p>
                <p className="text-xs text-fg-muted">
                  {label(row.category)} · {row.unit ?? t('all-hotels')} · {t('closed-on', { date: formatDay(row.anchorOn) })} ·{' '}
                  {t('due-on', { date: formatDay(row.dueOn) })}
                </p>
                {row.hold ? <p className="text-xs text-fg-muted">{t('held-by', { reason: row.hold })}</p> : null}
                {row.keptUntil ? (
                  <p className="text-xs text-fg-muted">{t('kept', { date: formatDay(row.keptUntil), reason: row.keptReason ?? '' })}</p>
                ) : null}
              </div>
              <Badge tone={row.state === 'DUE' ? 'warning' : 'neutral'}>{stateLabel(row.state)}</Badge>
              {row.state === 'DUE' && !viewing ? (
                <Button variant="outline" size="small" onClick={() => open({ kind: 'keep', row })}>
                  {t('keep')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        <Pagination
          page={due.pagination.page}
          limit={due.pagination.limit}
          total={due.pagination.total}
          hrefFor={(p, l) => stateHref(state, p, l)}
        />
      </Panel>

      <Sheet
        open={sheet !== null}
        onClose={close}
        title={sheetTitle}
        closeLabel={tCommon('close')}
        onSubmit={submit}
        footer={<SheetFooter onClose={close} busy={busy} label={sheet?.kind === 'lift' ? t('lift') : tCommon('save')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        {sheet?.kind === 'period' ? (
          <>
            <p className="text-sm font-medium">{textIn(sheet.category.label, locale)}</p>
            <Field
              label={`${t('period')} *`}
              htmlFor="retention-years"
              error={errors.fields.years}
              hint={t('minimum-hint', { count: sheet.category.minimumYears })}
            >
              <Input
                id="retention-years"
                type="number"
                inputMode="numeric"
                min={sheet.category.minimumYears}
                max={30}
                value={form.years}
                onChange={(e) => setForm({ ...form, years: e.target.value })}
              />
            </Field>
            <Field label={`${t('effective-from')} *`} htmlFor="retention-from" error={errors.fields.effectiveFrom}>
              <DateField id="retention-from" value={form.from} onChange={(from) => setForm({ ...form, from })} />
            </Field>
            <p className="text-xs text-fg-muted">{t('edit-note')}</p>
          </>
        ) : null}
        {sheet?.kind === 'hold' ? (
          <>
            <Choices legend={`${t('categories')} *`} error={errors.fields.categories}>
              {overview.categories.map((category) => (
                <label key={category.key} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className={checkClass}
                    checked={form.categories.includes(category.key)}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        categories: e.target.checked
                          ? [...form.categories, category.key]
                          : form.categories.filter((key) => key !== category.key),
                      })
                    }
                  />
                  {textIn(category.label, locale)}
                </label>
              ))}
            </Choices>
            <Field label={`${t('hotel')} *`} htmlFor="hold-unit">
              <select id="hold-unit" className={selectClass} value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })}>
                <option value="">{t('all-hotels')}</option>
                {overview.units.map((unit) => (
                  <option key={unit.id} value={unit.id}>
                    {unit.shortName}
                  </option>
                ))}
              </select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('year-from')} htmlFor="hold-from">
                <Input
                  id="hold-from"
                  type="number"
                  inputMode="numeric"
                  min={2000}
                  max={2100}
                  value={form.yearFrom}
                  onChange={(e) => setForm({ ...form, yearFrom: e.target.value })}
                />
              </Field>
              <Field label={t('year-to')} htmlFor="hold-to" error={errors.fields.periodTo}>
                <Input
                  id="hold-to"
                  type="number"
                  inputMode="numeric"
                  min={2000}
                  max={2100}
                  value={form.yearTo}
                  onChange={(e) => setForm({ ...form, yearTo: e.target.value })}
                />
              </Field>
            </div>
            <Field label={`${t('reason')} *`} htmlFor="hold-reason" error={errors.fields.reason}>
              <textarea
                id="hold-reason"
                rows={2}
                maxLength={500}
                className={textareaClass}
                value={form.reason}
                onChange={(e) => setForm({ ...form, reason: e.target.value })}
              />
            </Field>
            <Choices legend={t('duration')}>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="hold-duration"
                  className={checkClass}
                  checked={!form.untilDate}
                  onChange={() => setForm({ ...form, untilDate: false })}
                />
                {t('until-lifted')}
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="hold-duration"
                  className={checkClass}
                  checked={form.untilDate}
                  onChange={() => setForm({ ...form, untilDate: true })}
                />
                {t('until-date')}
              </label>
            </Choices>
            {form.untilDate ? (
              <Field label={`${t('until')} *`} htmlFor="hold-until" error={errors.fields.until}>
                <DateField id="hold-until" value={form.until} onChange={(until) => setForm({ ...form, until })} />
              </Field>
            ) : null}
            <p className="text-xs text-fg-muted">{t('hold-note')}</p>
          </>
        ) : null}
        {sheet?.kind === 'lift' || sheet?.kind === 'keep' ? (
          <>
            <p className="text-sm">{sheet.kind === 'lift' ? t('lift-text') : sheet.row.label}</p>
            {sheet.kind === 'keep' ? (
              <Field label={`${t('until')} *`} htmlFor="keep-until" error={errors.fields.until}>
                <DateField id="keep-until" value={form.until} onChange={(until) => setForm({ ...form, until })} />
              </Field>
            ) : null}
            <Field label={`${t('reason')} *`} htmlFor="retention-reason" error={errors.fields.reason}>
              <textarea
                id="retention-reason"
                rows={2}
                maxLength={500}
                className={textareaClass}
                value={form.reason}
                onChange={(e) => setForm({ ...form, reason: e.target.value })}
              />
            </Field>
          </>
        ) : null}
      </Sheet>
    </div>
  );
}

/** Slice 2g (DP-1): who people contact about privacy; shown on My data & privacy. */
function PrivacyContact({ contact, viewing }: { contact: { name: string; email: string }; viewing: boolean }) {
  const t = useTranslations('privacy');
  const router = useRouter();
  const [form, setForm] = useState(contact);
  const [state, setState] = useState<'idle' | 'saved' | 'invalid' | 'error'>('idle');
  async function save(event: FormEvent) {
    event.preventDefault();
    try {
      await api('/settings/privacy-contact', { method: 'PUT', body: { name: form.name.trim(), email: form.email.trim() } });
      setState('saved');
      router.refresh();
    } catch (error) {
      setState(error instanceof ApiError && error.code === 'VALIDATION_ERROR' ? 'invalid' : 'error');
    }
  }
  return (
    <Panel title={t('contact-card')}>
      <form className="flex flex-col gap-3" onSubmit={(event) => void save(event)} noValidate>
        <p className="text-sm text-fg-muted">{t('contact-card-note')}</p>
        {state === 'saved' ? <Alert tone="success" title={t('contact-saved')} /> : null}
        {state === 'invalid' ? <Alert tone="danger" title={t('contact-invalid')} /> : null}
        {state === 'error' ? <Alert tone="danger" title={t('error-admin')} /> : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('contact-name')} htmlFor="privacy-contact-name">
            <Input
              id="privacy-contact-name"
              value={form.name}
              maxLength={120}
              disabled={viewing}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </Field>
          <Field label={t('contact-email')} htmlFor="privacy-contact-email">
            <Input
              id="privacy-contact-email"
              type="email"
              value={form.email}
              maxLength={254}
              disabled={viewing}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </Field>
        </div>
        {viewing ? null : (
          <div>
            <Button type="submit" variant="outline">
              {t('contact-save')}
            </Button>
          </div>
        )}
      </form>
    </Panel>
  );
}
