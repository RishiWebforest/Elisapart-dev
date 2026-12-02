'use client';
// The values of a working-time model (build step 3, part 1; E-12), in the value's detail on "Master
// data": weekly hours, workdays per week and the default annual leave. A changed value applies to working
// conditions set afterwards; what people already have stays as it was copied.
import type { WorkingTimeModelView } from '@elisapart/core';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';

const decimal = (text: string) => Number(text.replace(',', '.'));
const shown = (value: number) => (value ? String(value).replace('.', ',') : '');

export function WorkingTimeValues({ valueId, editable }: { valueId: string; editable: boolean }) {
  const t = useTranslations('workingtime');
  const tCommon = useTranslations('common');
  const [view, setView] = useState<WorkingTimeModelView | null>(null);
  const [form, setForm] = useState({ hours: '', days: '', leave: '', budget: '' });
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const fill = (next: WorkingTimeModelView) => {
    setView(next);
    setForm({
      hours: shown(next.weeklyMinutes / 60),
      days: shown(next.workdaysPerWeek),
      leave: shown(next.defaultAnnualLeaveDays),
      budget: next.developmentBudgetMinutes === null ? '' : shown(next.developmentBudgetMinutes / 60),
    });
  };

  useEffect(() => {
    let alive = true;
    api<WorkingTimeModelView>(`/admin/working-time-models/${valueId}`).then(
      (next) => {
        if (alive) fill(next);
      },
      () => {
        if (alive) setProblem(t('load-failed'));
      },
    );
    return () => {
      alive = false;
    };
  }, [valueId, t]);

  // Inside the value's sheet, which is a form itself: a part with its own button, not a nested form.
  async function save() {
    if (!view) return;
    setBusy(true);
    setProblem(null);
    setSaved(false);
    try {
      fill(
        await api<WorkingTimeModelView>(`/admin/working-time-models/${valueId}`, {
          method: 'PUT',
          body: {
            weeklyMinutes: Math.round(decimal(form.hours) * 60),
            workdaysPerWeek: decimal(form.days),
            defaultAnnualLeaveDays: decimal(form.leave),
            // Build step 5 (TIME-55): empty means no budget shown on the roster.
            developmentBudgetMinutes: form.budget.trim() ? Math.round(decimal(form.budget) * 60) : null,
            version: view.version,
          },
        }),
      );
      setSaved(true);
    } catch (error) {
      setProblem(error instanceof ApiError && error.code === 'VERSION_CONFLICT' ? t('conflict') : t('save-failed'));
    } finally {
      setBusy(false);
    }
  }

  if (!view) return problem ? <Alert tone="danger" title={problem} /> : null;
  return (
    <div className="flex flex-col gap-3" data-working-time-values>
      <p className="text-sm font-medium">{t('values')}</p>
      {view.version === 0 ? <Alert tone="warning" title={t('no-values')} /> : null}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('weekly-hours')} htmlFor="wtm-hours">
          <Input
            id="wtm-hours"
            inputMode="decimal"
            value={form.hours}
            disabled={!editable}
            onChange={(e) => setForm({ ...form, hours: e.target.value })}
          />
        </Field>
        <Field label={t('workdays')} htmlFor="wtm-days">
          <Input
            id="wtm-days"
            inputMode="decimal"
            value={form.days}
            disabled={!editable}
            onChange={(e) => setForm({ ...form, days: e.target.value })}
          />
        </Field>
        <Field label={t('leave')} htmlFor="wtm-leave">
          <Input
            id="wtm-leave"
            inputMode="decimal"
            value={form.leave}
            disabled={!editable}
            onChange={(e) => setForm({ ...form, leave: e.target.value })}
          />
        </Field>
      </div>
      <Field label={t('development-budget')} htmlFor="wtm-budget" hint={t('development-budget-hint')}>
        <Input
          id="wtm-budget"
          inputMode="decimal"
          value={form.budget}
          disabled={!editable}
          onChange={(e) => setForm({ ...form, budget: e.target.value })}
        />
      </Field>
      <p className="text-xs text-fg-muted">{t('note')}</p>
      {problem ? <Alert tone="danger" title={problem} /> : null}
      {saved ? <Alert tone="success" title={t('saved')} /> : null}
      {editable ? (
        <div>
          <Button type="button" size="small" variant="outline" disabled={busy} onClick={() => void save()}>
            {tCommon('save')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
