'use client';
// SA-01 Hotels & Central. States: base, first hotel only, Central unit (detail dialog), hotel in
// test/pilot. "Add new hotel" opens a simple sheet until the assistant SA-02 exists (decision D-5).
import type { ModuleRowView, RolloutView, UnitSummary } from '@elisapart/core';
import { Building2, ChevronRight, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations, type Messages } from 'next-intl';
import { useState } from 'react';
import { ClickableRow, RowArrow } from '@/components/admin/clickable-row';
import { ListEmpty } from '@/components/admin/list-empty';
import { stickyHeadClass } from '@/components/admin/list-toolbar';
import { PageHeader } from '@/components/admin/page-header';
import { FieldRow, Panel } from '@/components/admin/panel';
import { SectionTabs } from '@/components/admin/section-tabs';
import { Sheet } from '@/components/admin/sheet';
import { StageBadge } from '@/components/admin/stage-badge';
import { stageKey, useModuleNames } from '@/components/admin/stages';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { adminErrors, type FormErrors, type Say } from '@/lib/admin-errors';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDay } from '@/lib/format';
import { newId } from '@/lib/ids';

type ModuleKey = keyof Messages['modules'];

export function HotelsList({ list, rollout }: { list: { units: UnitSummary[]; mayCreate: boolean }; rollout: RolloutView }) {
  const t = useTranslations('units');
  const tSystem = useTranslations('system');
  const tNav = useTranslations('nav');
  const tModules = useTranslations('modules');
  const tCommon = useTranslations('common');
  const names = useModuleNames();
  const say: Say = (key, values) => t(key as never, values as never);
  const router = useRouter();
  const [central, setCentral] = useState<UnitSummary | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ code: '', name: '', shortName: '' });
  const [errors, setErrors] = useState<FormErrors>({ fields: {} });
  const [busy, setBusy] = useState(false);

  const hotels = list.units.filter((u) => u.type === 'HOTEL');
  const example = hotels[0]?.code ?? 'POT';
  const rowsOf = (unitId: string): ModuleRowView[] => rollout.units.find((u) => u.id === unitId)?.rows ?? [];

  async function create() {
    const fields: Record<string, string> = {};
    if (!/^[A-Z]{3}$/.test(form.code)) fields.code = t('code-format', { example });
    if (!form.name.trim()) fields.name = t('required');
    if (!form.shortName.trim()) fields.shortName = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    setBusy(true);
    const id = newId();
    try {
      await api(`/admin/units/${id}`, { method: 'PUT', body: form });
      router.push(`/settings/hotels/${id}`);
    } catch (error) {
      setErrors(adminErrors(error, say, example));
      setBusy(false);
    }
  }

  const tabs = [
    { href: '/settings/hotels', label: tNav('hotels-central') },
    { href: '/settings/rollout', label: tNav('rollout-golive') },
  ];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={tNav('hotels-central')}
        subtitle={t('units-subtitle', { hotels: hotels.length })}
        actions={
          list.mayCreate ? (
            <Button onClick={() => setCreating(true)}>
              <Plus aria-hidden />
              {tSystem('add-new-hotel')}
            </Button>
          ) : null
        }
      />
      <SectionTabs label={tNav('hotels-central')} tabs={tabs} current="/settings/hotels" />
      <p className="text-sm text-fg-muted">{tSystem('each-hotel-is-its-own')}</p>

      {hotels.length === 1 && list.mayCreate ? (
        <Alert tone="success" title={tSystem('the-first-hotel-is-set')}>
          {t('first-hotel-text')}
        </Alert>
      ) : null}
      {hotels
        .filter((h) => h.status === 'PILOT')
        .map((hotel) => {
          const rows = rowsOf(hotel.id).filter((r) => r.stage === 'PILOT');
          const planned = rows.find((r) => r.pendingGoLive)?.pendingGoLive?.effectiveDate;
          return (
            <Alert key={hotel.id} tone="info" title={t('in-pilot-title', { hotel: hotel.name })}>
              {t('in-pilot-text', { modules: names(rows) })} {planned ? t('production-planned', { date: formatDay(planned) }) : null}
            </Alert>
          );
        })}

      <Panel title={tSystem('units')}>
        {list.units.length === 0 ? <ListEmpty icon={Building2} title={t('no-units')} /> : null}
        <table className={cn('hidden w-full text-sm', list.units.length > 0 && 'md:table')}>
          <thead className={stickyHeadClass}>
            <tr>
              <th className="px-3 py-2 text-start font-medium">{t('col-unit')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-code')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-type')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-modules')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-status')}</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {list.units.map((unit) => (
              <ClickableRow
                key={unit.id}
                {...(unit.type === 'CENTRAL' ? { onOpen: () => setCentral(unit) } : { href: `/settings/hotels/${unit.id}` })}
              >
                <td className="px-3 py-3">
                  {unit.type === 'CENTRAL' ? (
                    <button type="button" onClick={() => setCentral(unit)} className="font-medium text-fg-brand hover:underline">
                      {unit.name}
                    </button>
                  ) : (
                    <Link href={`/settings/hotels/${unit.id}`} className="font-medium text-fg-brand hover:underline">
                      {unit.name}
                    </Link>
                  )}
                </td>
                <td className="px-3 py-3">{unit.code}</td>
                <td className="px-3 py-3">{t(unit.type === 'CENTRAL' ? 'type-central' : 'type-hotel')}</td>
                <td className="px-3 py-3">
                  {['PRODUCTION', 'PILOT', 'TEST'].includes(unit.status)
                    ? t('rows-in-stage', { count: unit.rowsByStage[unit.status as 'PRODUCTION'], stage: unit.status })
                    : '—'}
                </td>
                <td className="px-3 py-3">
                  <StageBadge stage={unit.status} label={t(stageKey(unit.status))} />
                </td>
                <RowArrow />
              </ClickableRow>
            ))}
          </tbody>
        </table>
        <ul className="flex flex-col gap-2 empty:hidden md:hidden">
          {list.units.map((unit) => {
            const body = (
              <>
                <Building2 aria-hidden className="size-5 text-fg-muted" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{unit.name}</p>
                  <p className="text-xs text-fg-muted">
                    {unit.code} · {t(unit.type === 'CENTRAL' ? 'type-central' : 'type-hotel')}
                  </p>
                </div>
                <StageBadge stage={unit.status} label={t(stageKey(unit.status))} />
                <ChevronRight aria-hidden className="size-4 text-fg-muted rtl:rotate-180" />
              </>
            );
            const cls = 'flex w-full items-center gap-3 rounded-md border border-border px-4 py-3 text-start';
            return (
              <li key={unit.id}>
                {unit.type === 'CENTRAL' ? (
                  <button type="button" onClick={() => setCentral(unit)} className={cls}>
                    {body}
                  </button>
                ) : (
                  <Link href={`/settings/hotels/${unit.id}`} className={cls}>
                    {body}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      </Panel>
      <p className="text-xs text-fg-muted">{t('code-note', { example: `${example}-REP-${new Date().getFullYear()}-00001` })}</p>

      <Dialog
        open={central !== null}
        onClose={() => setCentral(null)}
        title={central?.name ?? ''}
        closeLabel={t('close')}
        footer={
          <>
            <Button variant="outline" onClick={() => setCentral(null)}>
              {t('close')}
            </Button>
            {central ? (
              <Link
                href={`/settings/hotels/${central.id}`}
                className="inline-flex h-11 items-center justify-center rounded-sm bg-primary px-4 text-sm font-medium text-fg-on-action hover:bg-primary-hover"
              >
                {tSystem('open-settings')}
              </Link>
            ) : null}
          </>
        }
      >
        {central ? (
          <>
            <p className="text-sm text-fg-muted">{t('central-title', { code: central.code })}</p>
            <dl>
              <FieldRow label={t('col-type')}>{t('central-kind')}</FieldRow>
              <FieldRow label={t('central-modules')}>
                {rowsOf(central.id)
                  .filter((r) => r.stage !== 'OFF')
                  .map((r) => tModules(r.key as ModuleKey))
                  .join(', ') || '—'}
              </FieldRow>
              <FieldRow label={tSystem('crosshotel')}>{t('central-staff')}</FieldRow>
            </dl>
            <p className="text-sm text-fg-muted">{tSystem('central-costs-stay-with-central')}</p>
          </>
        ) : null}
      </Dialog>

      <Sheet
        open={creating}
        onClose={() => {
          setCreating(false);
          setErrors({ fields: {} });
        }}
        title={tSystem('add-new-hotel')}
        closeLabel={t('close')}
        onSubmit={() => void create()}
        footer={
          <>
            <Button variant="outline" onClick={() => setCreating(false)}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {t('create')}
            </Button>
          </>
        }
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        <Field label={`${t('field-name')} *`} htmlFor="hotel-name" error={errors.fields.name}>
          <Input
            id="hotel-name"
            value={form.name}
            invalid={Boolean(errors.fields.name)}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </Field>
        <Field label={`${t('field-short-name')} *`} htmlFor="hotel-short" error={errors.fields.shortName} hint={t('short-name-hint')}>
          <Input
            id="hotel-short"
            value={form.shortName}
            invalid={Boolean(errors.fields.shortName)}
            onChange={(e) => setForm({ ...form, shortName: e.target.value })}
          />
        </Field>
        <Field label={`${t('field-code')} *`} htmlFor="hotel-code" error={errors.fields.code} hint={t('code-hint', { example })}>
          <Input
            id="hotel-code"
            value={form.code}
            maxLength={3}
            autoCapitalize="characters"
            invalid={Boolean(errors.fields.code)}
            onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
          />
        </Field>
        <p className="text-sm text-fg-muted">{t('new-hotel-hint')}</p>
      </Sheet>
    </div>
  );
}
