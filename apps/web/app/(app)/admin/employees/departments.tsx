'use client';
// The "Departments" tab of ADM-19: the central list, and for the active hotel which departments it
// has. Adding and renaming needs the central master-data right; a hotel switches its own on and off.
// The designed master-data screen (SA-08, ADM-79) replaces this tab with slice 2a.
import type { DepartmentList, DepartmentRow } from '@elisapart/core';
import { Network, Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { checkClass, noErrors, SheetFooter } from '@/components/admin/form';
import { ListEmpty } from '@/components/admin/list-empty';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { Switch } from '@/components/admin/switch';
import { Badge } from '@/components/admin/badge';
import { Alert } from '@/components/ui/alert';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import type { FormErrors, Say } from '@/lib/admin-errors';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { hrErrors } from '@/lib/hr-errors';
import { newId } from '@/lib/ids';
import { EmployeesTabs } from './employees-list';

export function Departments({ list, hotel }: { list: DepartmentList; hotel: { id: string; shortName: string } | null }) {
  const t = useTranslations('employees');
  const tCommon = useTranslations('common');
  const tUsers = useTranslations('users');
  const router = useRouter();
  const say: Say = (key, values) => t(key as never, values as never);
  const shared: Say = (key, values) => tUsers(key as never, values as never);
  const [sheet, setSheet] = useState<null | 'add' | DepartmentRow>(null);
  const [form, setForm] = useState({ code: '', name: '', here: true });
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [taking, setTaking] = useState<DepartmentRow | null>(null);

  function close() {
    setSheet(null);
    setErrors(noErrors);
    setBusy(false);
  }

  async function toggle(row: DepartmentRow, active: boolean) {
    if (!hotel) return;
    setProblem(null);
    try {
      await api(`/admin/units/${hotel.id}/departments/${row.id}`, { method: 'PUT', body: { active } });
      router.refresh();
    } catch (error) {
      setProblem(hrErrors(error, say, shared).form ?? tUsers('error'));
    }
  }

  /** E-11: out of the central list, or back into it. */
  async function setInList(row: DepartmentRow, active: boolean) {
    setProblem(null);
    setTaking(null);
    try {
      await api(`/admin/departments/${row.id}/${active ? 'reactivate' : 'deactivate'}`, { body: { version: row.version } });
      router.refresh();
    } catch (error) {
      setProblem(hrErrors(error, say, shared).form ?? tUsers('error'));
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    if (sheet === 'add' && !form.code.trim()) fields.code = tUsers('required');
    if (!form.name.trim()) fields.name = tUsers('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    setBusy(true);
    try {
      if (sheet === 'add') {
        await api(`/admin/departments/${newId()}`, {
          method: 'PUT',
          body: {
            code: form.code.trim().toUpperCase(),
            name: form.name.trim(),
            unitId: hotel && form.here && list.may.manageLocal ? hotel.id : null,
          },
        });
      } else if (sheet) {
        await api(`/admin/departments/${sheet.id}`, { method: 'PATCH', body: { version: sheet.version, name: form.name.trim() } });
      }
      close();
      router.refresh();
    } catch (error) {
      setErrors(hrErrors(error, say, shared));
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={tCommon('employees')}
        subtitle={hotel ? t('departments-of', { hotel: hotel.shortName }) : t('departments-choose-hotel')}
        actions={
          list.may.manageCentral ? (
            <Button
              onClick={() => {
                setForm({ code: '', name: '', here: true });
                setSheet('add');
              }}
            >
              <Plus aria-hidden />
              {t('add-department')}
            </Button>
          ) : null
        }
      />
      <EmployeesTabs current="departments" />
      <p className="text-sm text-fg-muted">{t('departments-intro')}</p>
      {problem ? <Alert tone="danger" title={problem} /> : null}

      <Panel>
        {list.items.length === 0 ? <ListEmpty icon={Network} title={t('no-departments')} /> : null}
        <ul className="flex flex-col empty:hidden">
          {list.items.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-3 border-t border-border py-3 first:border-t-0">
              <div className="min-w-0 flex-1">
                <p className={cn('font-medium', !row.active && 'text-fg-muted')}>
                  {row.name} <span className="text-xs font-normal text-fg-muted">· {row.code}</span>
                  {row.active ? null : (
                    <span className="ms-2">
                      <Badge tone="neutral">{t('out-of-list')}</Badge>
                    </span>
                  )}
                </p>
                {hotel && row.inUnit?.active ? (
                  <p className="text-xs text-fg-muted">{t('people-count', { count: row.inUnit.employees })}</p>
                ) : null}
              </div>
              {list.may.manageCentral ? (
                <Button
                  variant="ghost"
                  size="small"
                  onClick={() => {
                    setForm({ code: row.code, name: row.name, here: false });
                    setSheet(row);
                  }}
                >
                  {t('rename')}
                </Button>
              ) : null}
              {/* E-11: Central takes a department out of the list (or back in); hotels then cannot switch it on. */}
              {list.may.manageCentral ? (
                row.active ? (
                  // Offered by the server's own rule (`may.takeOut`): who keeps the list and sees every hotel's employees.
                  list.may.takeOut ? (
                    <Button variant="ghost" size="small" onClick={() => setTaking(row)}>
                      {t('take-out')}
                    </Button>
                  ) : null
                ) : (
                  <Button variant="ghost" size="small" onClick={() => void setInList(row, true)}>
                    {t('take-back')}
                  </Button>
                )
              ) : null}
              {hotel && row.active ? (
                <label className="flex items-center gap-2 text-sm text-fg-muted">
                  <span className="hidden sm:inline">{t('in-this-hotel')}</span>
                  <Switch
                    checked={row.inUnit?.active ?? false}
                    disabled={!list.may.manageLocal}
                    label={t('department-on', { name: row.name })}
                    onChange={(next) => void toggle(row, next)}
                  />
                </label>
              ) : null}
            </li>
          ))}
        </ul>
      </Panel>

      <Sheet
        open={sheet !== null}
        onClose={close}
        title={sheet === 'add' ? t('add-department') : t('rename-department')}
        subtitle={sheet === 'add' ? t('add-department-subtitle') : undefined}
        closeLabel={tUsers('close')}
        onSubmit={save}
        footer={<SheetFooter onClose={close} busy={busy} label={tCommon('save')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        {sheet === 'add' ? (
          <Field label={`${t('code')} *`} htmlFor="dep-code" error={errors.fields.code} hint={t('error-code-format')}>
            <Input
              id="dep-code"
              value={form.code}
              maxLength={10}
              invalid={Boolean(errors.fields.code)}
              onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
            />
          </Field>
        ) : null}
        <Field label={`${t('name')} *`} htmlFor="dep-name" error={errors.fields.name}>
          <Input
            id="dep-name"
            value={form.name}
            invalid={Boolean(errors.fields.name)}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </Field>
        {sheet === 'add' && hotel && list.may.manageLocal ? (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className={checkClass}
              checked={form.here}
              onChange={(e) => setForm({ ...form, here: e.target.checked })}
            />
            {t('switch-on-here', { hotel: hotel.shortName })}
          </label>
        ) : null}
      </Sheet>
      <Dialog
        open={taking !== null}
        onClose={() => setTaking(null)}
        title={t('take-out-title', { name: taking?.name ?? '' })}
        closeLabel={tCommon('close')}
        footer={
          <>
            <Button variant="outline" onClick={() => setTaking(null)}>
              {tCommon('cancel')}
            </Button>
            <Button variant="destructive" onClick={() => (taking ? void setInList(taking, false) : undefined)}>
              {t('take-out')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-muted">{t('take-out-text')}</p>
      </Dialog>
    </div>
  );
}
