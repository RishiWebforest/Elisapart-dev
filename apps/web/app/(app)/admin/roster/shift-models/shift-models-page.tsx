'use client';
// ADM-05 Shift models (build step 5, part 1; R-1, TIME-08, PLAT-64). Central models are used as they are
// (only who keeps the central lists changes them); a hotel adds its own, each counting as a central model in
// group reports. A model's name is its master value's; its times, colour, default department and free
// parameters are set here. A model without times cannot be chosen for a shift yet.
import type { ShiftColour, ShiftModelList, ShiftModelOption } from '@elisapart/core';
import { Clock, Lock, Plus, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge } from '@/components/admin/badge';
import { checkClass, noErrors, selectClass, SheetFooter } from '@/components/admin/form';
import { ListEmpty } from '@/components/admin/list-empty';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { ApplyDialog } from '@/components/roster/apply-dialog';
import { RosterTabs } from '@/components/roster/roster-tabs';
import { SHIFT_COLOUR_HEX } from '@/components/roster/shift-colour';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { TimeField } from '@/components/ui/date-field';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import type { FormErrors, Say } from '@/lib/admin-errors';
import { api, ApiError } from '@/lib/api';
import { hrErrors } from '@/lib/hr-errors';
import { newId } from '@/lib/ids';

const COLOURS = Object.keys(SHIFT_COLOUR_HEX) as ShiftColour[];

interface Form {
  label: string;
  labelEn: string;
  centralMappingId: string;
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
  colour: ShiftColour;
  defaultUnitDepartmentId: string;
  parameters: { name: string; value: string }[];
}

type SheetState = { mode: 'add' } | { mode: 'edit'; model: ShiftModelOption };

export function ShiftModelsPage({
  hotel,
  showInactive,
  list,
}: {
  hotel: { id: string; shortName: string } | null;
  showInactive: boolean;
  list: ShiftModelList | null;
}) {
  const t = useTranslations('shiftmodels');
  const tRoster = useTranslations('roster');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const tUsers = useTranslations('users');
  const tEmployees = useTranslations('employees');
  const locale = useLocale();
  const router = useRouter();
  const say: Say = (key, values) => tEmployees(key as never, values as never);
  const shared: Say = (key, values) => tUsers(key as never, values as never);
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  const [requestId, setRequestId] = useState('');
  // The new model's name is made once; a second press after a failed times step only sets the times.
  const [created, setCreated] = useState<string | null>(null);
  // Part 3: the model whose times go to the draft shifts (R-14).
  const [applying, setApplying] = useState<string | null>(null);

  const name = (model: ShiftModelOption) => (locale === 'en' && model.labelEn) || model.label;
  const models = list?.models ?? [];
  const central = models.filter((model) => !model.local && model.active);
  const mayChange = (model: ShiftModelOption) => Boolean(list && (model.local ? list.may.editLocal : list.may.editCentral));
  const department = (id: string | null) => list?.departments.find((row) => row.id === id)?.name ?? null;

  function open(next: SheetState) {
    setErrors(noErrors);
    setBusy(false);
    setRequestId(newId());
    setCreated(null);
    const model = next.mode === 'edit' ? next.model : null;
    setForm({
      label: '',
      labelEn: '',
      centralMappingId: central[0]?.id ?? '',
      startTime: model?.hasValues ? model.startTime : '',
      endTime: model?.hasValues ? model.endTime : '',
      endsNextDay: model?.endsNextDay ?? false,
      colour: model?.colour ?? 'blue',
      defaultUnitDepartmentId: model?.defaultUnitDepartmentId ?? '',
      parameters: Object.entries(model?.parameters ?? {}).map(([key, value]) => ({ name: key, value })),
    });
    setSheet(next);
  }

  const explain = (error: unknown): FormErrors => {
    if (error instanceof ApiError && (error.code === 'VALUE_NAME_TAKEN' || error.code === 'SYNONYM_OF_CENTRAL')) {
      return { fields: { label: t('name-taken') } };
    }
    if (error instanceof ApiError && error.code === 'VALIDATION_ERROR') {
      const fields: Record<string, string> = {};
      for (const detail of error.details) {
        const field = (detail.field ?? '').replace(/^body\./, '').split('.')[0] ?? '';
        if (field === 'endTime' && detail.code === 'before_start') fields.endTime = tRoster('end-must-be-after-start');
      }
      if (Object.keys(fields).length > 0) return { fields };
    }
    return hrErrors(error, say, shared);
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!hotel || !sheet || !form) return;
    const fields: Record<string, string> = {};
    if (sheet.mode === 'add' && !form.label.trim()) fields.label = tUsers('required');
    if (sheet.mode === 'add' && !form.centralMappingId) fields.centralMappingId = tUsers('required');
    if (!form.startTime) fields.startTime = tUsers('required');
    if (!form.endTime) fields.endTime = tUsers('required');
    if (form.startTime && form.endTime && !form.endsNextDay && form.endTime <= form.startTime) {
      fields.endTime = tRoster('end-must-be-after-start');
    }
    const named = form.parameters.filter((row) => row.name.trim());
    if (new Set(named.map((row) => row.name.trim())).size !== named.length) fields.parameters = t('parameter-twice');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    setBusy(true);
    setErrors(noErrors);
    try {
      let valueId = sheet.mode === 'edit' ? sheet.model.id : created;
      if (!valueId) {
        await api(`/master-values/${requestId}`, {
          method: 'PUT',
          body: {
            listKey: 'shift-model',
            label: form.label.trim(),
            labelEn: form.labelEn.trim() || null,
            unitId: hotel.id,
            centralMappingId: form.centralMappingId,
          },
        });
        valueId = requestId;
        setCreated(requestId);
      }
      await api(`/admin/shift-models/${valueId}`, {
        method: 'PUT',
        body: {
          startTime: form.startTime,
          endTime: form.endTime,
          endsNextDay: form.endsNextDay,
          colour: form.colour,
          defaultUnitDepartmentId: form.defaultUnitDepartmentId || null,
          parameters: Object.fromEntries(named.map((row) => [row.name.trim(), row.value.trim()])),
          version: sheet.mode === 'edit' ? sheet.model.version : 0,
        },
      });
      setSheet(null);
      router.refresh();
    } catch (error) {
      setErrors(explain(error));
    } finally {
      setBusy(false);
    }
  }

  const editing = sheet?.mode === 'edit' ? sheet.model : null;
  const readOnly = editing ? !mayChange(editing) : false;
  const local = sheet?.mode === 'add' || Boolean(editing?.local);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={tNav('roster-admin')}
        subtitle={hotel ? t('subtitle', { hotel: hotel.shortName }) : t('choose-hotel')}
        actions={
          hotel && list?.may.add && list.may.editLocal ? (
            <Button onClick={() => open({ mode: 'add' })} disabled={central.length === 0}>
              <Plus aria-hidden />
              {t('new-model')}
            </Button>
          ) : null
        }
      />
      <RosterTabs current="/admin/roster/shift-models" />
      {hotel && list ? (
        <>
          <p className="text-sm text-fg-muted">{t('central-models-are-usable-but')}</p>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className={checkClass}
              checked={showInactive}
              onChange={(e) => router.push(`/admin/roster/shift-models${e.target.checked ? '?inactive=1' : ''}`)}
            />
            {t('show-inactive')}
          </label>
          <Panel>
            {models.length === 0 ? <ListEmpty icon={Clock} title={t('no-models')} /> : null}
            <ul className="flex flex-col empty:hidden" data-shift-models>
              {models.map((model) => (
                <li
                  key={model.id}
                  className="flex flex-wrap items-center gap-3 border-t border-border py-3 first:border-t-0"
                  data-shift-model={model.label}
                >
                  <span aria-hidden className="size-4 shrink-0 rounded-full" style={{ backgroundColor: SHIFT_COLOUR_HEX[model.colour] }} />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                      {name(model)}
                      <Badge tone={model.local ? 'info' : 'neutral'}>{model.local ? t('hotel-specific') : t('central')}</Badge>
                      {model.active ? null : <Badge tone="neutral">{t('inactive')}</Badge>}
                      {model.hasValues ? null : <Badge tone="warning">{t('no-times')}</Badge>}
                    </p>
                    <p className="text-xs text-fg-muted">
                      {[
                        model.hasValues ? `${model.startTime}–${model.endTime}${model.endsNextDay ? ` (${t('next-day')})` : ''}` : null,
                        department(model.defaultUnitDepartmentId),
                        ...Object.entries(model.parameters).map(([key, value]) => `${key}: ${value}`),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  {list?.may.apply && model.hasValues && model.active ? (
                    <Button variant="ghost" size="small" onClick={() => setApplying(model.id)} data-apply-model={model.label}>
                      {t('apply-to-drafts')}
                    </Button>
                  ) : null}
                  {mayChange(model) ? (
                    <Button variant="outline" size="small" onClick={() => open({ mode: 'edit', model })}>
                      {tCommon('change')}
                    </Button>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs text-fg-muted" title={t('only-central-changes-this-model')}>
                      <Lock className="size-3.5" aria-hidden />
                      {t('locked')}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </Panel>
          {list.may.add ? <p className="text-xs text-fg-muted">{t('names-note')}</p> : null}
        </>
      ) : (
        <Alert tone="info" title={t('choose-hotel')} />
      )}

      {applying && hotel ? (
        <ApplyDialog
          valueId={applying}
          unitId={hotel.id}
          onClose={() => {
            setApplying(null);
            router.refresh();
          }}
        />
      ) : null}
      {form ? (
        <Sheet
          open={sheet !== null}
          onClose={() => setSheet(null)}
          title={editing ? name(editing) : t('new-model')}
          subtitle={local ? t('hotel-specific-subtitle') : t('central-subtitle')}
          closeLabel={tUsers('close')}
          onSubmit={submit}
          footer={readOnly ? null : <SheetFooter onClose={() => setSheet(null)} busy={busy} label={tCommon('save')} />}
        >
          {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
          {sheet?.mode === 'add' ? (
            <>
              <Field label={`${t('name')} *`} htmlFor="sm-label" error={errors.fields.label}>
                <Input
                  id="sm-label"
                  value={form.label}
                  maxLength={80}
                  disabled={created !== null}
                  invalid={Boolean(errors.fields.label)}
                  onChange={(e) => setForm({ ...form, label: e.target.value })}
                />
              </Field>
              <Field label={t('name-en')} htmlFor="sm-label-en">
                <Input
                  id="sm-label-en"
                  value={form.labelEn}
                  maxLength={80}
                  disabled={created !== null}
                  onChange={(e) => setForm({ ...form, labelEn: e.target.value })}
                />
              </Field>
              <Field label={`${t('counts-as')} *`} htmlFor="sm-mapping" error={errors.fields.centralMappingId} hint={t('counts-as-hint')}>
                <select
                  id="sm-mapping"
                  className={selectClass}
                  value={form.centralMappingId}
                  disabled={created !== null}
                  onChange={(e) => setForm({ ...form, centralMappingId: e.target.value })}
                >
                  {central.map((model) => (
                    <option key={model.id} value={model.id}>
                      {name(model)}
                    </option>
                  ))}
                </select>
              </Field>
            </>
          ) : null}
          {editing && !editing.hasValues ? <Alert tone="warning" title={t('no-times-yet')} /> : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={`${t('start')} *`} htmlFor="sm-start" error={errors.fields.startTime}>
              <TimeField
                id="sm-start"
                value={form.startTime}
                disabled={readOnly}
                invalid={Boolean(errors.fields.startTime)}
                onChange={(value) => setForm({ ...form, startTime: value })}
              />
            </Field>
            <Field label={`${t('end')} *`} htmlFor="sm-end" error={errors.fields.endTime}>
              <TimeField
                id="sm-end"
                value={form.endTime}
                disabled={readOnly}
                invalid={Boolean(errors.fields.endTime)}
                onChange={(value) => setForm({ ...form, endTime: value })}
              />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className={checkClass}
              checked={form.endsNextDay}
              disabled={readOnly}
              onChange={(e) => setForm({ ...form, endsNextDay: e.target.checked })}
            />
            {t('ends-next-day')}
          </label>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t('colour')}</legend>
            <div className="flex flex-wrap gap-2">
              {COLOURS.map((colour) => (
                <label key={colour} className="cursor-pointer">
                  <input
                    type="radio"
                    name="sm-colour"
                    value={colour}
                    className="peer sr-only"
                    checked={form.colour === colour}
                    disabled={readOnly}
                    onChange={() => setForm({ ...form, colour })}
                  />
                  <span
                    title={t(`colour-${colour}`)}
                    className="block size-8 rounded-full border-2 border-transparent peer-checked:border-fg peer-focus-visible:ring-2 peer-focus-visible:ring-secondary"
                    style={{ backgroundColor: SHIFT_COLOUR_HEX[colour] }}
                  />
                  <span className="sr-only">{t(`colour-${colour}`)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          {local ? (
            <Field label={t('default-department')} htmlFor="sm-department" hint={t('default-department-hint')}>
              <select
                id="sm-department"
                className={selectClass}
                value={form.defaultUnitDepartmentId}
                disabled={readOnly}
                onChange={(e) => setForm({ ...form, defaultUnitDepartmentId: e.target.value })}
              >
                <option value="">{t('no-default-department')}</option>
                {(list?.departments ?? []).map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t('parameters')}</legend>
            <p className="text-xs text-fg-muted">{t('parameters-hint')}</p>
            {form.parameters.map((row, index) => (
              <div key={index} className="flex items-center gap-2">
                <Input
                  aria-label={t('parameter-name')}
                  placeholder={t('parameter-name')}
                  value={row.name}
                  maxLength={40}
                  disabled={readOnly}
                  onChange={(e) =>
                    setForm({ ...form, parameters: form.parameters.map((p, i) => (i === index ? { ...p, name: e.target.value } : p)) })
                  }
                />
                <Input
                  aria-label={t('parameter-value')}
                  placeholder={t('parameter-value')}
                  value={row.value}
                  maxLength={200}
                  disabled={readOnly}
                  onChange={(e) =>
                    setForm({ ...form, parameters: form.parameters.map((p, i) => (i === index ? { ...p, value: e.target.value } : p)) })
                  }
                />
                {readOnly ? null : (
                  <Button
                    variant="ghost"
                    size="small"
                    aria-label={t('remove-parameter')}
                    onClick={() => setForm({ ...form, parameters: form.parameters.filter((_, i) => i !== index) })}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                )}
              </div>
            ))}
            {errors.fields.parameters ? <p className="text-sm text-status-danger-fg">{errors.fields.parameters}</p> : null}
            {readOnly || form.parameters.length >= 10 ? null : (
              <div>
                <Button
                  variant="outline"
                  size="small"
                  onClick={() => setForm({ ...form, parameters: [...form.parameters, { name: '', value: '' }] })}
                >
                  <Plus aria-hidden />
                  {t('add-parameter')}
                </Button>
              </div>
            )}
          </fieldset>
          <p className="text-xs text-fg-muted">{t('published-shifts-never-change-automatically')}</p>
        </Sheet>
      ) : null}
    </div>
  );
}
