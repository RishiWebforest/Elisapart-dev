'use client';
// "Approve for production?" (SA-17, also opened from SA-03): hotel, the module rows in test or pilot,
// the date, the release, and an optional parallel run with the existing system (M-18, M-19).
import type { ModuleRowView, UnitDetail } from '@elisapart/core';
import { useTranslations, type Messages } from 'next-intl';
import { useState } from 'react';
import { DateField } from '@/components/ui/date-field';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { adminErrors, type FormErrors, type Say } from '@/lib/admin-errors';
import { api } from '@/lib/api';
import { todayInBerlin } from '@/lib/format';

export interface ApprovableUnit {
  id: string;
  name: string;
  rows: ModuleRowView[];
}

const approvable = (row: ModuleRowView) => (row.stage === 'TEST' || row.stage === 'PILOT') && !row.pendingGoLive;

export function ApproveGoLiveDialog({
  open,
  onClose,
  units,
  initialUnitId,
  releaseVersion,
  onApproved,
}: {
  open: boolean;
  onClose: () => void;
  units: ApprovableUnit[];
  initialUnitId?: string;
  releaseVersion: string;
  onApproved: (unit: UnitDetail, rows: string[]) => void;
}) {
  const t = useTranslations('units');
  const tSystem = useTranslations('system');
  const tModules = useTranslations('modules');
  const tCommon = useTranslations('common');
  const say: Say = (key, values) => t(key as never, values as never);
  const [unitId, setUnitId] = useState(initialUnitId ?? units[0]?.id ?? '');
  const unit = units.find((u) => u.id === unitId);
  const candidates = (unit?.rows ?? []).filter(approvable);
  const [chosen, setChosen] = useState<string[] | null>(null);
  const selected = chosen ?? candidates.filter((r) => r.stage === 'PILOT').map((r) => r.key);
  const [effectiveDate, setEffectiveDate] = useState(todayInBerlin());
  const [parallel, setParallel] = useState(false);
  const [legacySystem, setLegacySystem] = useState('');
  const [plannedEndOn, setPlannedEndOn] = useState('');
  const [errors, setErrors] = useState<FormErrors>({ fields: {} });
  const [busy, setBusy] = useState(false);

  function toggle(key: string) {
    setChosen(selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key]);
  }

  async function approve() {
    const fields: Record<string, string> = {};
    if (selected.length === 0) fields.rows = t('required');
    if (!effectiveDate) fields.effectiveDate = t('required');
    if (parallel && !legacySystem.trim()) fields.legacySystem = t('required');
    if (parallel && !plannedEndOn) fields.plannedEndOn = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    setBusy(true);
    try {
      const result = await api<UnitDetail>(`/admin/units/${unitId}/go-live`, {
        body: {
          rows: selected,
          effectiveDate,
          ...(parallel ? { parallelRun: { legacySystem: legacySystem.trim(), plannedEndOn } } : {}),
        },
      });
      setBusy(false);
      onApproved(result, selected);
    } catch (error) {
      setErrors(adminErrors(error, say));
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tSystem('approve-for-production-2')}
      closeLabel={t('close')}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {tCommon('cancel')}
          </Button>
          <Button onClick={() => void approve()} disabled={busy || candidates.length === 0}>
            {t('approve')}
          </Button>
        </>
      }
    >
      <p className="text-sm text-fg-muted">{tSystem('the-modules-then-run-in')}</p>
      {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
      {units.length > 1 ? (
        <Field label={t('field-hotel')} htmlFor="golive-unit">
          <select
            id="golive-unit"
            value={unitId}
            onChange={(e) => {
              setUnitId(e.target.value);
              setChosen(null);
            }}
            className="h-11 rounded-sm border border-border-control bg-surface px-3 text-sm"
          >
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <p className="text-sm">
          <span className="text-fg-muted">{t('field-hotel')}: </span>
          {unit?.name}
        </p>
      )}
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t('field-modules')}</legend>
        {candidates.length === 0 ? <p className="text-sm text-fg-muted">{t('no-modules-to-approve')}</p> : null}
        {candidates.map((row) => (
          <label key={row.key} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-[var(--color-primary)]"
              checked={selected.includes(row.key)}
              onChange={() => toggle(row.key)}
            />
            {tModules(row.key as keyof Messages['modules'])}
            <span className="text-fg-muted">· {t(row.stage === 'PILOT' ? 'stage-pilot' : 'stage-test')}</span>
          </label>
        ))}
        {errors.fields.rows ? <p className="text-sm text-status-danger-fg">{errors.fields.rows}</p> : null}
      </fieldset>
      <Field label={tSystem('live-from')} htmlFor="golive-date" error={errors.fields.effectiveDate}>
        <DateField
          id="golive-date"
          min={todayInBerlin()}
          value={effectiveDate}
          invalid={Boolean(errors.fields.effectiveDate)}
          onChange={(value) => setEffectiveDate(value)}
        />
      </Field>
      <p className="text-sm">
        <span className="text-fg-muted">{t('field-version')}: </span>
        {releaseVersion}
      </p>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-[var(--color-primary)]"
          checked={parallel}
          onChange={(e) => setParallel(e.target.checked)}
        />
        {tSystem('parallel-run-with-the-existing')}
      </label>
      {parallel ? (
        <>
          <Field label={t('field-system')} htmlFor="golive-system" error={errors.fields.legacySystem}>
            <Input
              id="golive-system"
              value={legacySystem}
              invalid={Boolean(errors.fields.legacySystem)}
              onChange={(e) => setLegacySystem(e.target.value)}
            />
          </Field>
          <Field label={tSystem('parallel-run-until')} htmlFor="golive-until" error={errors.fields.plannedEndOn}>
            <DateField
              id="golive-until"
              min={effectiveDate}
              value={plannedEndOn}
              invalid={Boolean(errors.fields.plannedEndOn)}
              onChange={(value) => setPlannedEndOn(value)}
            />
          </Field>
        </>
      ) : null}
    </Dialog>
  );
}
