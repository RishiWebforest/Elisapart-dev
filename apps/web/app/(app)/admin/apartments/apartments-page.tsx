'use client';
// ADM-59 Apartments & areas (build step 4; rules LC-1 to LC-6). Two tabs: apartments (number, floor,
// category, the status reference from Clock PMS once linked) and areas (name, type). Each row shows who is
// responsible and a pinned note; "Add" and "Change" open a sheet; a place is taken out of use, never deleted.
import type { DepartmentList, LocationList, LocationRow } from '@elisapart/core';
import { Building, MapPin, Plus, StickyNote } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { Badge } from '@/components/admin/badge';
import { noErrors, selectClass, SheetFooter } from '@/components/admin/form';
import { ListEmpty } from '@/components/admin/list-empty';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { SectionTabs } from '@/components/admin/section-tabs';
import { Sheet } from '@/components/admin/sheet';
import { ValuePickerField } from '@/components/masterdata/value-picker';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { PickerField } from '@/components/ui/picker';
import type { FormErrors, Say } from '@/lib/admin-errors';
import { api, apiPage, ApiError } from '@/lib/api';
import { hrErrors } from '@/lib/hr-errors';
import { newId } from '@/lib/ids';

type Kind = 'APARTMENT' | 'AREA';

interface Form {
  number: string;
  name: string;
  floorLabel: string;
  floorOrder: string;
  apartmentCategory: string;
  areaType: { id: string; label: string } | null;
  responsible: { id: string; label: string } | null;
  departmentId: string;
}

const blank: Form = {
  number: '',
  name: '',
  floorLabel: '',
  floorOrder: '',
  apartmentCategory: '',
  areaType: null,
  responsible: null,
  departmentId: '',
};

export function ApartmentsPage({
  hotel,
  kind,
  showInactive,
  list,
}: {
  hotel: { id: string; shortName: string } | null;
  kind: Kind;
  showInactive: boolean;
  list: LocationList | null;
}) {
  const t = useTranslations('locations');
  const tCommon = useTranslations('common');
  const tUsers = useTranslations('users');
  const tEmployees = useTranslations('employees');
  const tPick = useTranslations('pickers');
  const tNav = useTranslations('nav');
  const locale = useLocale();
  const router = useRouter();
  const say: Say = (key, values) => tEmployees(key as never, values as never);
  const shared: Say = (key, values) => tUsers(key as never, values as never);
  const [sheet, setSheet] = useState<null | { mode: 'add' } | { mode: 'edit'; row: LocationRow }>(null);
  const [form, setForm] = useState<Form>(blank);
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [requestId, setRequestId] = useState('');
  const [departments, setDepartments] = useState<Array<{ id: string; name: string }>>([]);

  useEffect(() => {
    if (!hotel) return;
    let alive = true;
    api<DepartmentList>(`/admin/departments?unitId=${hotel.id}`)
      .then((result) => {
        if (alive) setDepartments(result.items.filter((d) => d.inUnit?.active).map((d) => ({ id: d.id, name: d.name })));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [hotel]);

  const explain = (error: unknown): FormErrors => {
    if (error instanceof ApiError && error.code === 'LOCATION_NUMBER_TAKEN') {
      const field = error.details[0]?.field === 'name' ? 'name' : 'number';
      return { fields: { [field]: field === 'name' ? t('name-taken') : t('number-taken') } };
    }
    if (error instanceof ApiError && error.code === 'LOCATION_FROM_PMS') return { form: t('from-pms'), fields: {} };
    return hrErrors(error, say, shared);
  };

  function open(next: { mode: 'add' } | { mode: 'edit'; row: LocationRow }) {
    setErrors(noErrors);
    setBusy(false);
    setRequestId(newId());
    if (next.mode === 'add') setForm(blank);
    else {
      const row = next.row;
      setForm({
        number: row.number ?? '',
        name: row.kind === 'AREA' || row.name !== row.number ? row.name : '',
        floorLabel: row.floorLabel ?? '',
        floorOrder: row.floorOrder === null ? '' : String(row.floorOrder),
        apartmentCategory: row.apartmentCategory ?? '',
        areaType: row.areaType ? { id: row.areaType.id, label: (locale === 'en' && row.areaType.labelEn) || row.areaType.label } : null,
        responsible: row.responsible ? { id: row.responsible.userId, label: row.responsible.name } : null,
        departmentId: row.responsibleDepartment?.id ?? '',
      });
    }
    setSheet(next);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!hotel || !sheet) return;
    const fields: Record<string, string> = {};
    if (kind === 'APARTMENT' && !form.number.trim()) fields.number = tUsers('required');
    if (kind === 'AREA' && !form.name.trim()) fields.name = tUsers('required');
    if (kind === 'AREA' && !form.areaType) fields.areaTypeId = tUsers('required');
    if (form.floorOrder.trim() && !/^-?\d+$/.test(form.floorOrder.trim())) fields.floorOrder = tUsers('not-valid');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    const values = {
      number: kind === 'APARTMENT' ? form.number.trim() : null,
      name: form.name.trim() || null,
      floorLabel: form.floorLabel.trim() || null,
      floorOrder: form.floorOrder.trim() ? Number(form.floorOrder.trim()) : null,
      apartmentCategory: kind === 'APARTMENT' ? form.apartmentCategory.trim() || null : null,
      areaTypeId: kind === 'AREA' ? (form.areaType?.id ?? null) : null,
      responsibleUserId: form.responsible?.id ?? null,
      responsibleDepartmentId: form.departmentId || null,
    };
    setBusy(true);
    try {
      if (sheet.mode === 'add') await api(`/admin/locations/${requestId}`, { method: 'PUT', body: { unitId: hotel.id, kind, ...values } });
      else await api(`/admin/locations/${sheet.row.id}`, { method: 'PATCH', body: { version: sheet.row.version, ...values } });
      setSheet(null);
      router.refresh();
    } catch (error) {
      setErrors(explain(error));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(row: LocationRow) {
    setProblem(null);
    try {
      await api(`/admin/locations/${row.id}/${row.active ? 'deactivate' : 'reactivate'}`, { body: { version: row.version } });
      router.refresh();
    } catch (error) {
      setProblem(explain(error).form ?? Object.values(explain(error).fields)[0] ?? tUsers('error'));
    }
  }

  const base = '/admin/apartments';
  const tabs = [
    { href: base, label: t('apartments') },
    { href: `${base}?tab=areas`, label: t('areas') },
  ];
  const typeName = (row: LocationRow) => (row.areaType ? (locale === 'en' && row.areaType.labelEn) || row.areaType.label : '—');
  const rows = list?.items ?? [];
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={tNav('apartments')}
        subtitle={hotel ? t('subtitle', { hotel: hotel.shortName }) : t('choose-hotel')}
        actions={
          hotel && list?.may.manage ? (
            <Button onClick={() => open({ mode: 'add' })}>
              <Plus aria-hidden />
              {kind === 'APARTMENT' ? t('add-apartment') : t('add-area')}
            </Button>
          ) : null
        }
      />
      <SectionTabs label={tNav('apartments')} tabs={tabs} current={kind === 'AREA' ? `${base}?tab=areas` : base} />
      {problem ? <Alert tone="danger" title={problem} /> : null}
      {hotel ? (
        <>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) =>
                router.push(
                  `${base}?${new URLSearchParams({ ...(kind === 'AREA' ? { tab: 'areas' } : {}), ...(e.target.checked ? { inactive: '1' } : {}) }).toString()}`,
                )
              }
            />
            {t('show-inactive')}
          </label>
          <p className="text-sm text-fg-muted">{kind === 'APARTMENT' ? t('pms-note') : t('areas-note')}</p>
          <Panel>
            {rows.length === 0 ? (
              <ListEmpty
                icon={kind === 'APARTMENT' ? Building : MapPin}
                title={kind === 'APARTMENT' ? t('no-apartments') : t('no-areas')}
              />
            ) : null}
            <ul className="flex flex-col empty:hidden" data-locations>
              {rows.map((row) => (
                <li
                  key={row.id}
                  className="flex flex-wrap items-center gap-3 border-t border-border py-3 first:border-t-0"
                  data-location={row.number ?? row.name}
                >
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                      <Link href={`${base}/${row.id}`} className="text-fg-brand hover:underline">
                        {row.kind === 'APARTMENT' ? row.number : row.name}
                      </Link>
                      {row.kind === 'APARTMENT' && row.name !== row.number ? (
                        <span className="font-normal text-fg-muted">{row.name}</span>
                      ) : null}
                      {row.active ? null : <Badge tone="neutral">{t('inactive')}</Badge>}
                      {row.notes > 0 ? (
                        <span
                          className="inline-flex items-center gap-1 text-xs text-fg-muted"
                          title={t('notes-count', { count: row.notes })}
                        >
                          <StickyNote className="size-3.5" aria-hidden />
                          {row.notes}
                        </span>
                      ) : null}
                    </p>
                    <p className="text-xs text-fg-muted">
                      {[
                        row.kind === 'APARTMENT' ? row.floorLabel : typeName(row),
                        row.kind === 'APARTMENT' ? row.apartmentCategory : row.floorLabel,
                        row.kind === 'APARTMENT' ? t('status', { status: row.pmsStatus ?? '—' }) : null,
                        row.responsible ? t('responsible-is', { name: row.responsible.name }) : null,
                        row.responsibleDepartment?.name ?? null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    {row.pinnedNote ? <p className="mt-1 text-sm">{row.pinnedNote}</p> : null}
                  </div>
                  {list?.may.manage ? (
                    <>
                      <Button variant="outline" size="small" onClick={() => open({ mode: 'edit', row })}>
                        {tCommon('change')}
                      </Button>
                      <Button variant="ghost" size="small" onClick={() => void toggle(row)}>
                        {row.active ? t('take-out') : t('take-back')}
                      </Button>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          </Panel>
        </>
      ) : (
        <Alert tone="info" title={t('choose-hotel')} />
      )}

      <Sheet
        open={sheet !== null}
        onClose={() => setSheet(null)}
        title={sheet?.mode === 'edit' ? t('change') : kind === 'APARTMENT' ? t('add-apartment') : t('add-area')}
        subtitle={kind === 'APARTMENT' ? t('apartment-subtitle') : t('area-subtitle')}
        closeLabel={tUsers('close')}
        onSubmit={submit}
        footer={<SheetFooter onClose={() => setSheet(null)} busy={busy} label={tCommon('save')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        {kind === 'APARTMENT' ? (
          <Field label={`${t('number')} *`} htmlFor="loc-number" error={errors.fields.number}>
            <Input
              id="loc-number"
              value={form.number}
              maxLength={20}
              invalid={Boolean(errors.fields.number)}
              onChange={(e) => setForm({ ...form, number: e.target.value })}
            />
          </Field>
        ) : null}
        <Field label={kind === 'AREA' ? `${t('name')} *` : t('name-optional')} htmlFor="loc-name" error={errors.fields.name}>
          <Input
            id="loc-name"
            value={form.name}
            maxLength={80}
            invalid={Boolean(errors.fields.name)}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </Field>
        {kind === 'AREA' && hotel ? (
          <Field label={`${t('area-type')} *`} htmlFor="loc-type" error={errors.fields.areaTypeId}>
            <ValuePickerField
              id="loc-type"
              listKey="area-type"
              unitId={hotel.id}
              title={t('area-type')}
              value={form.areaType}
              invalid={Boolean(errors.fields.areaTypeId)}
              onChange={(item) => setForm({ ...form, areaType: item ? { id: item.id, label: item.label } : null })}
            />
          </Field>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('floor')} htmlFor="loc-floor" error={errors.fields.floorLabel}>
            <Input
              id="loc-floor"
              value={form.floorLabel}
              maxLength={20}
              onChange={(e) => setForm({ ...form, floorLabel: e.target.value })}
            />
          </Field>
          <Field label={t('floor-order')} htmlFor="loc-floor-order" error={errors.fields.floorOrder} hint={t('floor-order-hint')}>
            <Input
              id="loc-floor-order"
              inputMode="numeric"
              value={form.floorOrder}
              onChange={(e) => setForm({ ...form, floorOrder: e.target.value })}
            />
          </Field>
        </div>
        {kind === 'APARTMENT' ? (
          <Field label={t('category')} htmlFor="loc-category" error={errors.fields.apartmentCategory}>
            <Input
              id="loc-category"
              value={form.apartmentCategory}
              maxLength={60}
              onChange={(e) => setForm({ ...form, apartmentCategory: e.target.value })}
            />
          </Field>
        ) : null}
        {hotel ? (
          <Field label={t('responsible')} htmlFor="loc-responsible" error={errors.fields.responsibleUserId} hint={t('responsible-hint')}>
            <PickerField
              id="loc-responsible"
              value={form.responsible}
              title={tPick('choose-person')}
              searchLabel={tPick('search-name-email')}
              clearable
              load={async (q, cursor) => {
                const params = new URLSearchParams({ unitId: hotel.id });
                if (q) params.set('q', q);
                if (cursor) params.set('cursor', cursor);
                const page = await apiPage<Array<{ userId: string; displayName: string }>>(`/task-assignees?${params.toString()}`);
                return {
                  items: page.data.map((row) => ({ id: row.userId, label: row.displayName })),
                  nextCursor: page.meta.nextCursor ?? null,
                };
              }}
              onChange={(item) => setForm({ ...form, responsible: item ? { id: item.id, label: item.label } : null })}
            />
          </Field>
        ) : null}
        <Field label={t('department')} htmlFor="loc-department" error={errors.fields.responsibleDepartmentId}>
          <select
            id="loc-department"
            className={selectClass}
            value={form.departmentId}
            onChange={(e) => setForm({ ...form, departmentId: e.target.value })}
          >
            <option value="">{t('no-department')}</option>
            {departments.map((department) => (
              <option key={department.id} value={department.id}>
                {department.name}
              </option>
            ))}
          </select>
        </Field>
      </Sheet>
    </div>
  );
}
