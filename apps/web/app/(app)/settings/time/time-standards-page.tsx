'use client';
// SA-20 Time & absence (frames 314:21930, mobile 314:22510, a hotel differs 314:22956, edit 340:42463, hotel
// differences 340:42892; build step 6, part 4, T-48, D-10, review 11 P4-7): the central values of the cards Roster and
// Time tracking, each with what a hotel may do with it: "only stricter" beside a stricter-only setting, "any value
// within the bounds" beside one a hotel may set freely, nothing beside a central-only one. "Bearbeiten" changes the
// values within their bounds, from now (each a setting change, logged); the PIN length is shown but not changed (every
// PIN would have to be given again). "Hotel-Abweichungen" lists every hotel whose own value counts now.
import type { StandardSetting, TimeStandards } from '@elisapart/core';
import { Building2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { selectClass, SheetFooter, textareaClass } from '@/components/admin/form';
import { ListRow } from '@/components/admin/list-row';
import { PageHeader } from '@/components/admin/page-header';
import { FieldRow, Panel } from '@/components/admin/panel';
import { RulesTabs } from '@/components/admin/rules-tabs';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';

type Unit = 'minutes' | 'hours' | 'seconds' | 'times' | 'digits' | 'count' | 'mode';

/** Each standard's text key and how its value reads; a key not listed shows as it is stored. */
const SPEC: Record<string, { label: string; unit: Unit; fixed?: true }> = {
  'roster.ack.deadlineMode': { label: 'deadline-mode', unit: 'mode' },
  'roster.ack.deadlineHours': { label: 'deadline-hours', unit: 'hours' },
  'roster.ack.reminderMinWindowHours': { label: 'reminder-window', unit: 'hours' },
  'auth.kiosk.pinLength': { label: 'pin-length', unit: 'digits', fixed: true },
  'auth.kiosk.maxPinFailures': { label: 'pin-failures', unit: 'times' },
  'auth.kiosk.pinPauseSeconds': { label: 'pin-pause', unit: 'seconds' },
  'auth.kiosk.pinFailWindowMinutes': { label: 'pin-fail-window', unit: 'minutes' },
  'time.lateness.toleranceMinutes': { label: 'lateness-tolerance', unit: 'minutes' },
  'time.clock.matchWindowMinutes': { label: 'match-window', unit: 'minutes' },
  'time.reminders.missingStartMinutes': { label: 'missing-start', unit: 'minutes' },
  'time.reminders.missingEndMinutes': { label: 'missing-end', unit: 'minutes' },
  'time.session.maxOpenHours': { label: 'max-open', unit: 'hours' },
  'time.session.closeGraceMinutes': { label: 'close-grace', unit: 'minutes' },
  'time.corrections.maxThreshold': { label: 'max-threshold', unit: 'count' },
  'time.offline.maxAgeHours': { label: 'offline-max-age', unit: 'hours' },
  'time.offline.maxSkewMinutes': { label: 'offline-max-skew', unit: 'minutes' },
};

export function TimeStandardsPage({ standards, retention }: { standards: TimeStandards; retention: boolean }) {
  const t = useTranslations('standards');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [differences, setDifferences] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{ fields: Record<string, string>; form?: string }>({ fields: {} });
  const [busy, setBusy] = useState(false);

  const all = [...standards.roster, ...standards.timeTracking];
  const differing = all.flatMap((s) => s.hotels.map((hotel) => ({ setting: s, hotel })));
  const hotelCount = new Set(differing.map((d) => d.hotel.unitId)).size;

  const labelOf = (s: StandardSetting) => {
    const spec = SPEC[s.key];
    return spec ? t(`setting-${spec.label}` as never) : s.key;
  };
  function valueText(s: StandardSetting, value: unknown): string {
    const unit = SPEC[s.key]?.unit;
    if (unit === 'mode') return value === 'BEFORE_SHIFT_START' ? t('mode-before-start') : t('mode-hours-before');
    if (typeof value !== 'number' || !unit) return JSON.stringify(value);
    return t(`unit-${unit}` as never, { count: value } as never);
  }
  function policyText(s: StandardSetting): string | null {
    if (s.policy === 'UNIT_STRICTER_ONLY') return t('policy-stricter');
    if (s.policy === 'UNIT_ANY')
      return s.min !== null && s.max !== null
        ? t('policy-any-within', { min: valueText(s, s.min), max: valueText(s, s.max) })
        : t('policy-any');
    return null;
  }

  function edit() {
    setForm(Object.fromEntries(all.map((s) => [s.key, typeof s.value === 'string' ? s.value : String(s.value)])));
    setReason('');
    setErrors({ fields: {} });
    setEditing(true);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const changed = all.filter((s) => !SPEC[s.key]?.fixed && form[s.key] !== (typeof s.value === 'string' ? s.value : String(s.value)));
    const fields: Record<string, string> = {};
    for (const s of changed) {
      if (SPEC[s.key]?.unit === 'mode') continue;
      const n = Number(form[s.key]);
      if (!Number.isInteger(n) || (s.min !== null && n < s.min) || (s.max !== null && n > s.max))
        fields[s.key] = t('range', { min: s.min ?? 0, max: s.max ?? 0 });
    }
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    if (changed.length === 0) return setEditing(false);
    setBusy(true);
    setErrors({ fields: {} });
    // One change per setting, in the cards' order; one refused stops the rest and says which.
    for (const s of changed) {
      const value = SPEC[s.key]?.unit === 'mode' ? form[s.key] : Number(form[s.key]);
      try {
        await api(`/admin/settings/${s.key}`, { method: 'PUT', body: { value, ...(reason.trim() ? { reason: reason.trim() } : {}) } });
      } catch (error) {
        setBusy(false);
        router.refresh();
        if (error instanceof ApiError && error.code === 'VALIDATION_ERROR')
          return setErrors({ fields: { [s.key]: t('range', { min: s.min ?? 0, max: s.max ?? 0 }) } });
        return setErrors({ fields: {}, form: t('save-failed', { setting: labelOf(s) }) });
      }
    }
    setBusy(false);
    setEditing(false);
    router.refresh();
  }

  const card = (title: string, settings: StandardSetting[]) => (
    <Panel title={title}>
      <dl>
        {settings.map((s) => {
          const policy = policyText(s);
          return (
            <FieldRow key={s.key} label={labelOf(s)}>
              <span data-standard={s.key}>{valueText(s, s.value)}</span>
              {policy || s.hotels.length > 0 ? (
                <span className="block text-xs text-fg-muted">
                  {[policy, s.hotels.length > 0 ? t('hotels-differ', { count: s.hotels.length }) : null].filter(Boolean).join(' · ')}
                </span>
              ) : null}
            </FieldRow>
          );
        })}
      </dl>
    </Panel>
  );

  const input = (s: StandardSetting) =>
    SPEC[s.key]?.unit === 'mode' ? (
      <select
        id={`std-${s.key}`}
        className={selectClass}
        value={form[s.key] ?? ''}
        onChange={(e) => setForm({ ...form, [s.key]: e.target.value })}
      >
        {(s.options ?? []).map((option) => (
          <option key={option} value={option}>
            {valueText(s, option)}
          </option>
        ))}
      </select>
    ) : (
      <Input
        id={`std-${s.key}`}
        type="number"
        inputMode="numeric"
        min={s.min ?? undefined}
        max={s.max ?? undefined}
        disabled={SPEC[s.key]?.fixed}
        value={form[s.key] ?? ''}
        invalid={Boolean(errors.fields[s.key])}
        onChange={(e) => setForm({ ...form, [s.key]: e.target.value })}
      />
    );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <RulesTabs current="/settings/time" retention={retention} time />
      {hotelCount > 0 ? (
        <Alert tone="info" title={t('hotels-differ-title', { count: hotelCount })}>
          <Button variant="link" size="inline" onClick={() => setDifferences(true)}>
            {t('show-differences')}
          </Button>
        </Alert>
      ) : null}
      {card(t('card-roster'), standards.roster)}
      {card(t('card-time'), standards.timeTracking)}
      <p className="text-xs text-fg-muted">{t('more-with-steps')}</p>
      <div className="flex flex-wrap gap-2">
        {standards.may.edit ? <Button onClick={edit}>{t('edit')}</Button> : null}
        <Button variant="outline" onClick={() => setDifferences(true)}>
          {t('hotel-differences')}
        </Button>
      </div>

      <Sheet
        open={editing}
        onClose={() => setEditing(false)}
        title={t('edit-title')}
        subtitle={t('subtitle')}
        closeLabel={tCommon('close')}
        onSubmit={(event) => void save(event)}
        footer={<SheetFooter onClose={() => setEditing(false)} busy={busy} label={tCommon('save')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        {all.map((s) => (
          <Field
            key={s.key}
            label={labelOf(s)}
            htmlFor={`std-${s.key}`}
            error={errors.fields[s.key]}
            hint={
              SPEC[s.key]?.fixed
                ? t('pin-length-fixed')
                : s.min !== null && s.max !== null
                  ? t('range', { min: s.min, max: s.max })
                  : undefined
            }
          >
            {input(s)}
          </Field>
        ))}
        <Field label={t('reason')} htmlFor="std-reason">
          <textarea
            id="std-reason"
            className={textareaClass}
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
        <p className="text-xs text-fg-muted">{t('edit-note')}</p>
      </Sheet>

      <Sheet
        open={differences}
        onClose={() => setDifferences(false)}
        title={t('hotel-differences')}
        subtitle={t('hotels-differ-title', { count: hotelCount })}
        closeLabel={tCommon('close')}
        onSubmit={(event) => event.preventDefault()}
        footer={
          <Button variant="outline" onClick={() => setDifferences(false)}>
            {tCommon('close')}
          </Button>
        }
      >
        {differing.length > 0 ? (
          <ul className="flex flex-col gap-3">
            {differing.map(({ setting, hotel }) => (
              <ListRow
                key={`${setting.key}-${hotel.unitId}`}
                data-difference={`${setting.key}:${hotel.unitId}`}
                icon={<Building2 />}
                title={`${hotel.name} · ${labelOf(setting)}`}
                meta={[
                  valueText(setting, hotel.value),
                  hotel.invalid
                    ? t('difference-invalid')
                    : setting.policy === 'UNIT_STRICTER_ONLY'
                      ? t('difference-stricter')
                      : t('difference-own'),
                ].join(' · ')}
              />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-fg-muted">{t('no-differences')}</p>
        )}
        <p className="text-xs text-fg-muted">{t('differences-note')}</p>
      </Sheet>
    </div>
  );
}
